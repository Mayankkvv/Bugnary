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
