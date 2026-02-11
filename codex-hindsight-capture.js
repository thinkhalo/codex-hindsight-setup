#!/usr/bin/env node
/* Codex -> Hindsight smart capture daemon (Claude-style filtering) */

const fs = require('fs');
const path = require('path');
const http = require('http');

const HOME = process.env.USERPROFILE || process.env.HOME;
const CODEX_DIR = path.join(HOME, '.codex');
const SESSIONS_DIR = path.join(CODEX_DIR, 'sessions');
const BASE_DIR = path.join(CODEX_DIR, 'hooks', 'hindsight');
const STATE_PATH = path.join(BASE_DIR, 'codex-capture-state.json');
const RETRY_QUEUE_PATH = path.join(BASE_DIR, '.retry_queue.json');
const LOG_PATH = path.join(BASE_DIR, 'codex-capture.log');
const LOCK_PATH = path.join(BASE_DIR, 'codex-capture.lock');

const HINDSIGHT_HOST = '34.174.13.163';
const HINDSIGHT_PORT = 8888;
const BANK_ID = 'claude-code';

const STORE_TIMEOUT = 120000;
const MIN_LOOP_MS = 1200;
const IDLE_BACKOFF_STEPS = [2500, 5000, 10000, 30000];
const FALLBACK_SWEEP_MS = 3 * 60 * 1000;
const WATCH_RETRY_MS = 30000;
const WATCH_DEBOUNCE_MS = 500;
const MAX_RETRIES = 2;
const MAX_FILES = 20;
const MAX_OUTPUT = 900;
const MAX_ARGS = 900;
const MAX_SEEN = 15000;
const MAX_POSTS_PER_CYCLE = 40;
const STALE_LOCK_MS = 15 * 60 * 1000;
const MAX_CALL_MAP = 3000;

const SKIP_TOOLS = new Set([
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'wait',
  'update_plan',
  'time',
  'weather',
  'sports',
  'finance'
]);

const IMPORTANT_TOOLS = new Set([
  'shell_command',
  'apply_patch',
  'spawn_agent',
  'send_input',
  'mcp__hindsight__retain'
]);

const LOW_VALUE_SHELL_PATTERNS = [
  /^\s*Get-Content\b/i,
  /^\s*Get-ChildItem\b/i,
  /^\s*Select-String\b/i,
  /^\s*rg\b/i,
  /^\s*cat\b/i,
  /^\s*ls\b/i,
  /^\s*dir\b/i,
  /^\s*pwd\b/i,
  /^\s*Get-Date\b/i,
  /^\s*echo\b/i,
  /^\s*Write-Output\b/i,
  /^\s*codex\s+mcp\s+get\b/i,
  /^\s*codex\s+mcp\s+list\b/i
];

const HIGH_VALUE_SHELL_PATTERNS = [
  /\bpytest\b/i,
  /\bnpm\s+(run\s+)?(test|build|lint)\b/i,
  /\byarn\s+(test|build|lint)\b/i,
  /\bpnpm\s+(test|build|lint)\b/i,
  /\bgo\s+test\b/i,
  /\bcargo\s+(test|build|check)\b/i,
  /\bmvn\s+(test|verify|package)\b/i,
  /\bgradle(\.bat)?\s+(test|build)\b/i,
  /\bgit\s+(add|commit|merge|rebase|cherry-pick|push|pull)\b/i,
  /\bapply_patch\b/i,
  /\bSet-Content\b/i,
  /\bAdd-Content\b/i,
  /\bMove-Item\b/i,
  /\bCopy-Item\b/i,
  /\bRemove-Item\b/i,
  /\bNew-Item\b/i,
  /\bdocker\b/i,
  /\bkubectl\b/i,
  /\bterraform\b/i
];

function ensureDir() {
  try { fs.mkdirSync(BASE_DIR, { recursive: true }); } catch {}
}

function log(msg) {
  try {
    ensureDir();
    fs.appendFileSync(LOG_PATH, `${new Date().toISOString()} - ${msg}\n`, 'utf8');
  } catch {}
}

function clip(s, limit) {
  if (!s) return '';
  const oneLine = String(s).replace(/\r/g, ' ').replace(/\n/g, ' ');
  return oneLine.length > limit ? `${oneLine.slice(0, limit)}...` : oneLine;
}

function loadJSON(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function saveJSON(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data), 'utf8'); } catch (e) { log(`saveJSON failed: ${e.message}`); }
}

function loadState() {
  return loadJSON(STATE_PATH, { initialized: false, files: {}, seen: [], callMap: {} });
}

function loadRetryQueue() { return loadJSON(RETRY_QUEUE_PATH, []); }
function saveRetryQueue(queue) { saveJSON(RETRY_QUEUE_PATH, queue.slice(-100)); }

function isLowValueShell(command) {
  const cmd = String(command || '').trim();
  return LOW_VALUE_SHELL_PATTERNS.some((re) => re.test(cmd));
}

function isHighValueShell(command) {
  const cmd = String(command || '').trim();
  if (!cmd) return false;
  if (isLowValueShell(cmd)) return false;
  return HIGH_VALUE_SHELL_PATTERNS.some((re) => re.test(cmd));
}

function storeMemoryAsync(content, retryCount = 0) {
  const data = JSON.stringify({ items: [{ content }] });
  const options = {
    hostname: HINDSIGHT_HOST,
    port: HINDSIGHT_PORT,
    path: `/v1/default/banks/${BANK_ID}/memories`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(data)
    },
    timeout: STORE_TIMEOUT
  };

  const req = http.request(options, (res) => {
    if (res.statusCode && res.statusCode >= 300 && retryCount < MAX_RETRIES) {
      const q = loadRetryQueue();
      q.push({ content, retryCount: retryCount + 1, timestamp: Date.now() });
      saveRetryQueue(q);
    }
    res.resume();
  });

  req.on('error', () => {
    if (retryCount < MAX_RETRIES) {
      const q = loadRetryQueue();
      q.push({ content, retryCount: retryCount + 1, timestamp: Date.now() });
      saveRetryQueue(q);
    }
  });

  req.on('timeout', () => {
    req.destroy();
    if (retryCount < MAX_RETRIES) {
      const q = loadRetryQueue();
      q.push({ content, retryCount: retryCount + 1, timestamp: Date.now() });
      saveRetryQueue(q);
    }
  });

  req.write(data);
  req.end();
}

function processRetryQueue() {
  const q = loadRetryQueue();
  if (!q.length) return;
  const item = q.shift();
  saveRetryQueue(q);
  if (item && Date.now() - item.timestamp < 3600000) storeMemoryAsync(item.content, item.retryCount || 0);
}

function listSessionFiles() {
  const out = [];
  if (!fs.existsSync(SESSIONS_DIR)) return out;

  function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && full.endsWith('.jsonl')) out.push(full);
    }
  }

  walk(SESSIONS_DIR);
  out.sort((a, b) => {
    try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; }
  });
  return out.slice(0, MAX_FILES);
}

function startSessionWatch(onDirty) {
  if (!fs.existsSync(SESSIONS_DIR)) return null;
  try {
    const watcher = fs.watch(SESSIONS_DIR, { recursive: true }, () => onDirty('watch_event'));
    watcher.on('error', (e) => onDirty(`watch_error:${e.message}`));
    log('Session watcher active (recursive)');
    return watcher;
  } catch (e) {
    log(`Session watcher unavailable; falling back to sweep/backoff loop: ${e.message}`);
    return null;
  }
}

function parseToolArgs(raw) {
  if (!raw) return {};
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return { raw: String(raw) }; }
}

function formatToolUse(name, args, output) {
  let content = `[Tool Use: ${name}]\n`;
  if (args && typeof args === 'object') {
    if (args.command) content += `Command: ${clip(args.command, MAX_ARGS)}\n`;
    if (args.path) content += `Path: ${clip(args.path, MAX_ARGS)}\n`;
    if (args.query) content += `Query: ${clip(args.query, MAX_ARGS)}\n`;
    if (args.prompt) content += `Prompt: ${clip(args.prompt, MAX_ARGS)}\n`;
    if (!args.command && !args.path && !args.query && !args.prompt) {
      content += `Args: ${clip(JSON.stringify(args), MAX_ARGS)}\n`;
    }
  }
  if (output) content += `Result: ${clip(output, MAX_OUTPUT)}\n`;
  return content;
}

function buildMemoryFromEvent(event) {
  const t = event?.type;
  const p = event?.payload || {};
  const ts = event?.timestamp || new Date().toISOString();

  if (t === 'event_msg' && p.type === 'user_message' && p.message) {
    return `[User Message]\nMessage: ${p.message}\nTimestamp: ${ts}\n`;
  }

  if (t === 'response_item' && p.type === 'function_call') {
    const toolName = p.name || '';
    if (!toolName || SKIP_TOOLS.has(toolName)) return '';
    if (!IMPORTANT_TOOLS.has(toolName) && !toolName.startsWith('mcp__hindsight__')) return '';

    const args = parseToolArgs(p.arguments);
    if (toolName === 'shell_command' && !isHighValueShell(args.command)) return '';

    return `${formatToolUse(toolName, args, '')}Timestamp: ${ts}\n`;
  }

  if (t === 'response_item' && p.type === 'function_call_output') {
    const callId = p.call_id || '';
    const output = typeof p.output === 'string' ? p.output : JSON.stringify(p.output || {});
    const callMeta = (global.__callMap || {})[callId] || {};
    const toolName = callMeta.name || '';
    const normalizedOutput = String(output || '').toLowerCase();

    // Skip operational noise from denied/rejected calls and permission failures.
    if (
      normalizedOutput.includes('exec command rejected by user') ||
      normalizedOutput.includes('permission denied') ||
      normalizedOutput.includes('access is denied') ||
      normalizedOutput.includes('sandbox restriction') ||
      normalizedOutput.includes('sandbox denied')
    ) return '';

    // If we cannot confidently map output to a known tool, skip it.
    if (!toolName) return '';
    if (toolName && SKIP_TOOLS.has(toolName)) return '';
    if (toolName === 'shell_command' && !isHighValueShell(callMeta.command)) return '';

    if (!IMPORTANT_TOOLS.has(toolName) && output.length < 160) return '';

    const header = toolName ? `[Tool Output: ${toolName}]` : '[Tool Output]';
    return `${header}\nCallId: ${callId}\nResult: ${clip(output, MAX_OUTPUT)}\nTimestamp: ${ts}\n`;
  }

  if (t === 'response_item' && p.type === 'message' && p.role === 'assistant' && p.phase === 'final_answer') {
    const blocks = Array.isArray(p.content) ? p.content : [];
    const text = blocks
      .filter((b) => b && b.type === 'output_text' && b.text)
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!text) return '';
    return `[Assistant Final]\nMessage: ${clip(text, 2200)}\nTimestamp: ${ts}\n`;
  }

  return '';
}

function processFile(file, state, seenSet, newMemories) {
  const stat = fs.statSync(file);
  const prev = state.files[file];
  if (!prev) {
    // First sight of a new session file: start at tail to avoid historical backfill.
    state.files[file] = { offset: stat.size };
    return;
  }
  let offset = prev.offset || 0;
  if (stat.size < offset) offset = 0;
  if (stat.size === offset) return;

  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(stat.size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    const events = [];
    for (const line of lines) {
      let evt;
      try { evt = JSON.parse(line); } catch { continue; }
      events.push(evt);
    }

    // Pass 1: collect call metadata first so outputs in this chunk can be mapped reliably.
    for (const evt of events) {
      if (evt?.type === 'response_item' && evt?.payload?.type === 'function_call') {
        const cid = evt.payload.call_id;
        const name = evt.payload.name;
        if (cid && name) {
          const args = parseToolArgs(evt.payload.arguments);
          const map = global.__callMap || {};
          map[cid] = { name, command: args.command || '' };
          global.__callMap = map;
        }
      }
    }

    // Pass 2: build memories with full context.
    for (const evt of events) {
      const mem = buildMemoryFromEvent(evt);
      if (!mem) continue;

      const key = `${file}:${evt.timestamp || ''}:${evt.type || ''}:${mem.slice(0, 100)}`;
      if (seenSet.has(key)) continue;
      seenSet.add(key);
      newMemories.push(mem);
    }

    state.files[file] = { offset: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function acquireLock() {
  try {
    if (fs.existsSync(LOCK_PATH)) {
      const lockStat = fs.statSync(LOCK_PATH);
      const age = Date.now() - lockStat.mtimeMs;
      const pid = Number(fs.readFileSync(LOCK_PATH, 'utf8').trim());
      if (Number.isFinite(pid)) {
        try {
          process.kill(pid, 0);
          if (age < STALE_LOCK_MS) return false;
        } catch {}
      }
      try { fs.unlinkSync(LOCK_PATH); } catch {}
    }
    fs.writeFileSync(LOCK_PATH, String(process.pid), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try { if (fs.existsSync(LOCK_PATH)) fs.unlinkSync(LOCK_PATH); } catch {}
}

function initializeStateToTail(state) {
  const files = listSessionFiles();
  for (const file of files) {
    try {
      const size = fs.statSync(file).size;
      state.files[file] = { offset: size };
    } catch {}
  }
  state.initialized = true;
  saveJSON(STATE_PATH, state);
  log('Initialized capture state to current tail (no historical backfill)');
}

function processOnce(state) {
  processRetryQueue();
  global.__callMap = state.callMap && typeof state.callMap === 'object' ? state.callMap : {};

  if (!state.initialized) {
    initializeStateToTail(state);
    return { initialized: true, filesScanned: 0, newMemories: 0, posted: 0 };
  }

  const files = listSessionFiles();
  const seenSet = new Set(Array.isArray(state.seen) ? state.seen : []);
  const newMemories = [];

  for (const file of files) {
    try { processFile(file, state, seenSet, newMemories); }
    catch (e) { log(`Failed processing ${file}: ${e.message}`); }
  }

  const toPost = newMemories.slice(0, MAX_POSTS_PER_CYCLE);
  if (toPost.length) {
    for (const mem of toPost) storeMemoryAsync(mem, 0);
    log(`Queued ${toPost.length} smart-captured memories`);
  }

  let seenArr = Array.from(seenSet);
  if (seenArr.length > MAX_SEEN) seenArr = seenArr.slice(seenArr.length - MAX_SEEN);
  state.seen = seenArr;

  const map = global.__callMap && typeof global.__callMap === 'object' ? global.__callMap : {};
  const keys = Object.keys(map);
  if (keys.length > MAX_CALL_MAP) {
    const trimmed = {};
    for (const k of keys.slice(keys.length - MAX_CALL_MAP)) trimmed[k] = map[k];
    state.callMap = trimmed;
  } else {
    state.callMap = map;
  }

  saveJSON(STATE_PATH, state);
  return { initialized: false, filesScanned: files.length, newMemories: newMemories.length, posted: toPost.length };
}

function main() {
  ensureDir();
  const once = process.argv.includes('--once');

  if (!acquireLock()) {
    log('Capture already running; exiting');
    process.exit(0);
  }

  const state = loadState();
  log(`Codex smart capture started${once ? ' (once)' : ''}`);

  if (once) {
    try { processOnce(state); } finally { releaseLock(); }
    return;
  }

  const runtime = {
    dirty: true,
    idleIndex: 0,
    lastDelay: 0,
    lastSweepAt: 0,
    lastWatchAttemptAt: 0,
    lastDirtySignalAt: 0,
    watcher: null,
    timer: null,
    stopped: false
  };

  function computeDelay() {
    if (runtime.dirty) return MIN_LOOP_MS;
    return IDLE_BACKOFF_STEPS[Math.min(runtime.idleIndex, IDLE_BACKOFF_STEPS.length - 1)];
  }

  function scheduleNext() {
    if (runtime.stopped) return;
    const delay = computeDelay();
    if (delay !== runtime.lastDelay) {
      log(`Loop delay now ${delay}ms (dirty=${runtime.dirty}, idleIndex=${runtime.idleIndex})`);
      runtime.lastDelay = delay;
    }
    runtime.timer = setTimeout(loop, delay);
  }

  const markDirty = (source) => {
    const now = Date.now();
    if (now - runtime.lastDirtySignalAt < WATCH_DEBOUNCE_MS && runtime.dirty) return;
    runtime.lastDirtySignalAt = now;
    const wasDirty = runtime.dirty;
    runtime.dirty = true;
    runtime.idleIndex = 0;
    if (source && source.startsWith('watch_error:')) {
      log(`Watcher reported error: ${source.slice('watch_error:'.length)}`);
    }
    // Wake quickly on filesystem events instead of waiting for a long idle backoff timer.
    if (!wasDirty && runtime.timer) {
      clearTimeout(runtime.timer);
      runtime.timer = null;
      scheduleNext();
    }
  };

  const ensureWatcher = () => {
    const now = Date.now();
    if (runtime.watcher || now - runtime.lastWatchAttemptAt < WATCH_RETRY_MS) return;
    runtime.lastWatchAttemptAt = now;
    runtime.watcher = startSessionWatch(markDirty);
  };

  const loop = () => {
    if (runtime.stopped) return;
    try {
      ensureWatcher();
      const now = Date.now();
      const forceSweep = now - runtime.lastSweepAt >= FALLBACK_SWEEP_MS;
      const shouldProcess = runtime.dirty || forceSweep;

      if (shouldProcess) {
        const stats = processOnce(state);
        runtime.lastSweepAt = now;
        runtime.dirty = false;

        if (stats.newMemories > 0) {
          runtime.idleIndex = 0;
        } else if (runtime.idleIndex < IDLE_BACKOFF_STEPS.length - 1) {
          runtime.idleIndex += 1;
        }
      } else if (runtime.idleIndex < IDLE_BACKOFF_STEPS.length - 1) {
        runtime.idleIndex += 1;
      }
    } catch (e) {
      log(`Loop error: ${e.message}`);
      runtime.dirty = true;
    } finally {
      scheduleNext();
    }
  };

  const shutdown = () => {
    runtime.stopped = true;
    if (runtime.timer) clearTimeout(runtime.timer);
    if (runtime.watcher) {
      try { runtime.watcher.close(); } catch {}
    }
    releaseLock();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  loop();
}

main();

