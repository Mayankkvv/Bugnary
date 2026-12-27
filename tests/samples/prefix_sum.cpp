#include "trace_runtime.hpp"
#include <iostream>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    trace::Runtime log(argv[1]);
    auto inputRef = [](int i) { return trace::Ref{1, 1, "input", i}; };
    auto prefixRef = [](int i) { return trace::Ref{1, 2, "prefix", i}; };
    const trace::Ref index{1, 3, "i"};

    int input[] = {2, 7, 1};
    for (int j = 0; j < 3; ++j)
        log.write(11, inputRef(j), input[j]);
    int prefix[4] = {0};
    log.write(14, prefixRef(0), prefix[0]);
    int i = 0;
    log.write(16, index, i);
    while (true) {
        const bool more = i < 3;
        auto condition = log.branch(19, 1, "i < 3", more, {index});
        if (!more) break;
        prefix[i + 1] = prefix[i] + input[i];
        log.write(22, prefixRef(i + 1), prefix[i + 1],
                  {index, prefixRef(i), inputRef(i)}, condition);
        ++i;
        log.write(25, index, i, {index}, condition);
    }
    std::cout << prefix[1] << ' ' << prefix[2] << ' ' << prefix[3] << '\n';
}
