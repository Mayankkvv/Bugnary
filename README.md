# Bugnary

A debugger that shows why a C++ submission gives a wrong answer.

## Tracer development environment

With Docker running, build the image from the repository root.

```sh
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
```

Check the installed tools or open a shell in the container.

```sh
docker run --rm bugnary-dev clang --version
docker run --rm bugnary-dev cmake --version
docker run --rm -it bugnary-dev bash
```

## List C++17 function definitions

From the repository root in PowerShell, give the development image a second
local tag and start a shell with the project mounted read-only.

```powershell
docker tag bugnary-dev bugtrail-dev
docker run --rm -it -v "${PWD}:/workspace:ro" bugtrail-dev bash
```

Inside the container, build the tool, run CTest and inspect the sample.

```sh
cmake -S tracer -B /tmp/build -DCMAKE_CXX_COMPILER=clang++
cmake --build /tmp/build
ctest --test-dir /tmp/build --output-on-failure
/tmp/build/list-functions tests/samples/basic.cpp
```

Replace the sample path with one C++17 file. Each output line shows the
qualified function name and the line where its name appears, such as
`square:5`. The tool skips header definitions and declarations without a
definition. It does not run or rewrite the input. Exit the shell to discard
the container and its build files.

## Unsupported C++17 constructs

The reader checks the input file and ignores system header internals.
It rejects user pointers, classes and structs other than `Solution`, user
templates, threads, and known file and network APIs. It temporarily rejects
map and set containers, including unordered and multi variants, because
visualisation is unavailable.

Inside the development container, try the following after building.

```sh
/tmp/build/list-functions tests/samples/valid.cpp
/tmp/build/list-functions tests/samples/mixed.cpp
```

The first command lists functions. The second exits with status 1 and
writes these diagnostics to standard error instead of listing functions.

```text
unsupported: file access at line 4
unsupported: network access at line 5
unsupported: pointer at line 7
```

Each construct is reported once per line. Checks use Clang types and known
library declarations, including file streams, `fopen` and `socket`. Indirect
calls and unrecognised APIs can escape detection. Sandbox isolation is still
required before executing submissions.

## Trace local integers

With Docker running and the local `bugtrail-dev` tag from above, run this
from the repository root in PowerShell.

```powershell
./tracer/run.ps1 -Source tests/samples/scalars.cpp -Stdin '2 7'
```

The command builds a runner from the local image, mounts the source and input
read-only, and rewrites, compiles and runs a copy in a fresh offline container.
The sample prints `9`. The command displays the directory containing
`rewritten.cpp` and `trace.jsonl` under `build/<job>/out/`. The input is saved
locally in the same job folder. Omit `-Stdin` for programs without input.

The rewriter accepts a single parameterless `main`, nested blocks, ordinary
local `int` declarations, simple assignments and side-effect-free integer
arithmetic. It supports basic `std::cin` and `std::cout` chains. Use valid
integer input. Failed extraction stops the run to avoid logging an unset
value. A declaration without an initializer gets a write event only when
it receives a value. Each event refers to the original source line.

Use plain includes for `<iostream>`, `<vector>` or `<bits/stdc++.h>`.
Preprocessing is restricted. Local names beginning with `bugnary` are reserved.
Nested assignments are unsupported.
Arithmetic must be defined for the supplied input. This command does not
diagnose overflow or division by zero.

## Trace one-dimensional arrays and vectors

```powershell
./tracer/run.ps1 -Source tests/samples/arrays.cpp
```

The sample prints `12`. It copies `b[i] + 1` into `a[i]` and then adds `x`
with `+=`. Read events link to the last write of that element. The update
records both the old value and the new write. Each subscript evaluates its
index once, so the two uses of `i` in the copy produce two dependencies.

Use local fixed-size `int` arrays or `std::vector<int>` with integer indices.
The rewriter supports initializer lists and vector size/fill constructors.
An index may call a parameterless helper defined before main that optionally
prints a marker and returns an integer literal. General function calls,
nested subscripts and `a[i++]` are rejected with a source line.

Before an invalid access, the runtime saves a warning with the original line
and element name. Its value is `out_of_bounds` or `uninitialized_read`.
Both stop execution with status 3. The runner reports the output directory
so you can inspect the partial trace.

## Trace conditions and loops

```powershell
./tracer/run.ps1 -Source tests/samples/nested.cpp
./tracer/run.ps1 -Source tests/samples/off_by_one.cpp
```

Each `if`, `for` or `while` check emits one `branch` event with a Boolean
result and the original keyword line. Only operands actually evaluated
appear in its reads. A skipped right operand of `&&` or `||` produces no read.
Body events link to the innermost check through `controlledBy`. An `else`
links to the false check. A loop update links to that iteration's true check.

Braced and unbraced bodies, nested blocks, `break` and `continue` are supported.
Use an explicit condition and a scalar `++` or `--` update in a `for` header,
or omit the update. Prefix and postfix changes also work as statements and
in conditions. Condition declarations and assignments are rejected.

The second sample deliberately uses `i <= 1` with a one-element array.
Expect output `7` and status 3. The last warning points to the second true
check, which allowed the invalid index.
