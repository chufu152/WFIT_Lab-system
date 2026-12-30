$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot)
try {
    & "$PSScriptRoot\check-local.ps1"
    Push-Location frontend
    try {
        if (Get-Command npm.cmd -ErrorAction SilentlyContinue) {
            if (Test-Path package-lock.json) { npm.cmd ci } else { npm.cmd install }
            if ($LASTEXITCODE) {throw 'npm install failed'}
            npm.cmd run build
        } elseif (Get-Command pnpm.cmd -ErrorAction SilentlyContinue) {
            pnpm.cmd install
            if ($LASTEXITCODE) {throw 'pnpm install failed'}
            pnpm.cmd run build
        } else {throw 'Install npm or pnpm first'}
        if ($LASTEXITCODE) {throw 'Vue build failed'}
    } finally {Pop-Location}
    mvn.cmd -f backend/pom.xml clean package
    if ($LASTEXITCODE) {throw 'Maven build failed'}
    Write-Output 'Built backend/target/lab-1.0.0.jar'
} finally {Pop-Location}
