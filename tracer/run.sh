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
(ulimit -f 1024; timeout 2 ./program < "$input" > stdout.txt) || status=$?
cat stdout.txt
cp rewritten.cpp trace.jsonl "$out/"
exit "$status"
