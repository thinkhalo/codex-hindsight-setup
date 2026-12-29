# Codex + Hindsight for Windows

I retired this installer because it could send parts of a conversation to a fixed server over unencrypted HTTP. The installer and capture scripts in this revision exit without reading sessions, making a network request or setting up a scheduled task.

## If you installed an older version

Updating this repository does not change the copy on your computer.

1. Open Task Scheduler and look for `Codex-Hindsight-Capture`. Check that its action points to the older Hindsight scripts in your Codex hooks folder. Disable that task and end any running instance.
2. In Task Manager, check the command line for a leftover Node process running that copy of `codex-hindsight-capture.js`. Stop only the matching process.
3. Run `codex mcp list` locally. If the entry named `hindsight` still points to the old HTTP service, remove that entry with `codex mcp remove hindsight`. Leave independently configured services alone.
4. After your next sign-in, check that the old task and capture process have stayed off.

Older commits and downloaded copies still contain the original code. Avoid running them. If you used the old installer, review which sessions it could access and whether any sensitive information needs follow-up.
