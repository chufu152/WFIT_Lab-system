$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot)
try {
    node tools/preview/server.mjs
    if ($LASTEXITCODE) {throw 'Preview failed'}
} finally {Pop-Location}
