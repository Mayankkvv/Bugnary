param(
    [Parameter(Mandatory)][string]$Source,
    [AllowEmptyString()][string]$Stdin = ''
)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Source
if ($file.PSIsContainer -or $file.Extension -ne '.cpp') { throw 'Expected one .cpp file' }

docker build --quiet --network none -t bugnary-scalar -f "$PSScriptRoot/Dockerfile.run" $PSScriptRoot | Out-Null
if ($LASTEXITCODE) { throw 'Cannot build runner from bugtrail-dev' }

$job = Join-Path $PSScriptRoot "../build/$([guid]::NewGuid())"
$out = (New-Item -ItemType Directory -Path "$job/out" -Force).FullName
$stdinPath = Join-Path $job 'input.txt'
[IO.File]::WriteAllText($stdinPath, $Stdin)
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges `
    --memory 256m --cpus 1 --pids-limit 64 --tmpfs /tmp:rw,exec,nosuid,size=64m `
    --mount "type=bind,src=$($file.FullName),dst=/submission.cpp,readonly" `
    --mount "type=bind,src=$stdinPath,dst=/input.txt,readonly" `
    --mount "type=bind,src=$out,dst=/out" bugnary-scalar
if ($LASTEXITCODE) { throw "Trace command failed ($LASTEXITCODE). Check $out for trace.jsonl" }
Write-Host "Rewritten copy and trace: $out"
