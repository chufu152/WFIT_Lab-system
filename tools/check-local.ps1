$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$classes = Join-Path ([IO.Path]::GetTempPath()) ("wfit-check-" + [guid]::NewGuid())
[IO.Directory]::CreateDirectory($classes) | Out-Null
$javac = if ($env:JAVA_HOME) {Join-Path $env:JAVA_HOME 'bin\javac.exe'} else {'javac'}
$java = if ($env:JAVA_HOME) {Join-Path $env:JAVA_HOME 'bin\java.exe'} else {'java'}
Push-Location $root
try {
    & $javac -encoding UTF-8 -d $classes backend/src/main/java/cn/wfit/lab/Rules.java backend/src/main/java/cn/wfit/lab/FileBox.java backend/src/test/java/cn/wfit/lab/RulesCheck.java
    if ($LASTEXITCODE) {throw 'Java compilation failed'}
    & $java -cp $classes cn.wfit.lab.RulesCheck
    if ($LASTEXITCODE) {throw 'Java checks failed'}
    node --test frontend/tests/model.test.mjs frontend/tests/import.test.mjs frontend/tests/client.test.mjs
    if ($LASTEXITCODE) {throw 'Frontend model checks failed'}
} finally {
    Pop-Location
}
