#!/bin/sh
# Run in a fresh sandbox. The submission and input are read-only mounts.
set -eu
build=$1
runtime=$2
source=$3
input=$4
out=$5
work=$(mktemp -d)
cd "$work"
# Preserve the failing stage and exit code even when no trace was created.
failed() {
    echo "$1 failed for $source (exit $2)" >&2
    exit "$2"
}
timeout 15 "$build/rewrite" "$source" > rewritten.cpp || failed rewrite "$?"
timeout 15 clang++ -std=c++17 -I"$runtime" rewritten.cpp "$build/libtrace-runtime.a" -lLLVM-18 -o program || failed compile "$?"
status=0
# A loop can fill the 20,000-event trace before stdout reaches 1 MiB.
# Limit stdout separately and preserve the program's exit code through the pipe.
bash -o pipefail -c 'ulimit -f 16384; timeout 2 ./program | head -c 1048577 > stdout.txt' < "$input" || status=$?
if [ "$(wc -c < stdout.txt)" -gt 1048576 ]; then
    echo "Output limit exceeded" >&2
    exit 4
fi
cat stdout.txt
if [ ! -f trace.jsonl ]; then
    echo "No trace for $source (program exit $status)" >&2
fi
cp rewritten.cpp trace.jsonl "$out/"
exit "$status"
