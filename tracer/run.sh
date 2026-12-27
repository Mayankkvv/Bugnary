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
timeout 15 "$build/rewrite" "$source" > rewritten.cpp
timeout 15 clang++ -std=c++17 -I"$runtime" rewritten.cpp "$build/libtrace-runtime.a" -lLLVM-18 -o program
status=0
# A loop can fill the 20,000-event trace before stdout reaches 1 MiB.
# Limit stdout separately and preserve the program's exit code through the pipe.
bash -o pipefail -c 'ulimit -f 16384; timeout 2 ./program | head -c 1048577 > stdout.txt' < "$input" || status=$?
if [ "$(wc -c < stdout.txt)" -gt 1048576 ]; then
    echo "Output limit exceeded" >&2
    exit 4
fi
cat stdout.txt
cp rewritten.cpp trace.jsonl "$out/"
exit "$status"
