$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 with ErrorActionPreference=Stop treats ordinary stderr notices
# from native tools as terminating errors. Run external commands through this helper:
# merge stderr into display output and judge success only by exit code.
function Invoke-External {
    param([Parameter(Mandatory)][string]$Name, [string[]]$Arguments = @())
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Name @Arguments 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host $_.ToString() } else { Write-Host $_ }
        }
        return $LASTEXITCODE
    } finally { $ErrorActionPreference = $previous }
}

Push-Location (Split-Path $PSScriptRoot)
try {
    & "$PSScriptRoot\check-local.ps1"
    Push-Location frontend
    try {
        if (Get-Command npm.cmd -ErrorAction SilentlyContinue) {
            $code = if (Test-Path package-lock.json) { Invoke-External npm.cmd @('ci') } else { Invoke-External npm.cmd @('install') }
            if ($code) { throw 'npm install failed' }
            $code = Invoke-External npm.cmd @('run', 'build')
        } elseif (Get-Command pnpm.cmd -ErrorAction SilentlyContinue) {
            $code = Invoke-External pnpm.cmd @('install')
            if ($code) { throw 'pnpm install failed' }
            $code = Invoke-External pnpm.cmd @('run', 'build')
        } else { throw 'Install npm or pnpm first' }
        if ($code) { throw 'Vue build failed' }
    } finally { Pop-Location }
    $code = Invoke-External mvn.cmd @('-f', 'backend/pom.xml', 'clean', 'package')
    if ($code) { throw 'Maven build failed' }
    Write-Output 'Built backend/target/lab-1.0.0.jar'
} finally { Pop-Location }