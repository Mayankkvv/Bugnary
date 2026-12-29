# Run from Windows PowerShell. Only the test process requests system availability.
# No power plan changes, display lock override, retries or timeout adjustments.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not ('BugnaryTestPower' -as [type])) {
    Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class BugnaryTestPower {
    [DllImport("kernel32.dll")]
    public static extern uint SetThreadExecutionState(uint flags);
}
"@
}
Push-Location (Split-Path $PSScriptRoot -Parent)
$previous = [BugnaryTestPower]::SetThreadExecutionState(2147483649) # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
try {
    if (-not $previous) { throw 'Could not request system availability' }
    $folder = New-Item -ItemType Directory -Path ("build/regressions-" + [guid]::NewGuid())
    Write-Output $folder.FullName
    $summary = Join-Path $folder.FullName 'results.txt'
    $failed = 0
    foreach ($suite in 'tracer','worker','browser') {
        foreach ($pass in 1..5) {
            $log = Join-Path $folder.FullName "$suite-$pass.log"
            $start = Get-Date
            "Starting $suite $pass at $($start.ToString('o'))" | Tee-Object -FilePath $summary -Append
            switch ($suite) {
                'tracer' {
                    docker run --rm --network none --user 65534:65534 --read-only --tmpfs /tmp:exec,size=512m `
                        --cap-drop ALL --security-opt no-new-privileges `
                        -v "${PWD}/tracer:/workspace/tracer:ro" -v "${PWD}/tests:/workspace/tests:ro" `
                        bugnary-dev sh -ec 'cmake -S tracer -B /tmp/build -DCMAKE_CXX_COMPILER=clang++ && cmake --build /tmp/build -j1 && ctest --test-dir /tmp/build -j1 --output-on-failure' *> $log
                }
                'worker' { npm.cmd test -w @bugnary/worker -- --reporter=verbose *> $log }
                'browser' { npm.cmd run test:e2e -- --output="$($folder.FullName)/browser-$pass" *> $log }
            }
            $code = $LASTEXITCODE
            if ($code -ne 0) { $failed++ }
            $seconds = [math]::Round(((Get-Date) - $start).TotalSeconds, 1)
            "$suite $pass exit=$code seconds=$seconds" | Tee-Object -FilePath $summary -Append
        }
    }
    if ($failed) { throw "$failed suite runs failed. See $summary" }
} finally {
    if ($previous) { [void][BugnaryTestPower]::SetThreadExecutionState($previous) }
    Pop-Location
}
