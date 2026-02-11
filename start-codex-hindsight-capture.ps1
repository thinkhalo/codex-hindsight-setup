$ErrorActionPreference = 'Stop'
$base = Join-Path $env:USERPROFILE '.codex\hooks\hindsight'
$script = Join-Path $base 'codex-hindsight-capture.js'
if (!(Test-Path $script)) { throw "Missing script: $script" }
$node = (Get-Command node -ErrorAction Stop).Source
Start-Process -FilePath $node -ArgumentList "`"$script`"" -WindowStyle Hidden

