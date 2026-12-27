#include "trace_runtime.hpp"
#include <llvm/Support/JSON.h>
#include <iostream>
#include <stdexcept>

namespace json = llvm::json;

void check(bool ok, const char *message) {
    if (!ok) throw std::runtime_error(message);
}

json::Value next(std::ifstream &file) {
    std::string line;
    check(bool(std::getline(file, line)), "missing line");
    auto event = json::parse(line);
    if (!event) throw std::runtime_error(llvm::toString(event.takeError()));
    check(event->getAsObject() != nullptr, "expected object");
    return std::move(*event);
}

void identity() {
    const trace::Ref a{1, 1, "x"}, shadow{1, 2, "x"}, other{2, 1, "x"};
    const trace::Ref missing{1, 3, "x"};
    const std::string text = "quotes \" and \\ and\nnew line\t";
    {
        trace::Runtime log("identity.jsonl");
        log.write(1, a, 10);
        log.write(2, shadow, 20);
        log.write(3, other, 30);
        log.write(4, a, 11, {a});
        auto outer = log.branch(5, 1, "x > 0", true, {a});
        auto inner = log.branch(6, 1, "x == 11", true, {a}, outer);
        log.write(7, {1, 4, "s"}, text, {a, shadow, other, missing}, inner);
    }
    std::ifstream file("identity.jsonl");
    for (int i = 0; i < 5; ++i) next(file);
    check(next(file).getAsObject()->getInteger("controlledBy") == 5, "nested branch");
    auto event = next(file);
    auto &obj = *event.getAsObject();
    check(obj.getString("value") == llvm::StringRef(text), "escaped string");
    check(obj.getInteger("controlledBy") == 6, "inner control");
    auto *reads = obj.getArray("reads");
    check(reads && reads->size() == 4, "dependencies");
    for (int i = 0; i < 3; ++i) {
        auto *read = (*reads)[i].getAsObject();
        check(read && read->getInteger("fromStep") == (i == 0 ? 4 : i + 1),
              "frame, declaration or overwrite mismatch");
    }
    check((*reads)[3].getAsObject()->getNull("fromStep").has_value(), "unknown read");
}

void limit(bool exceed) {
    const char *path = exceed ? "overflow.jsonl" : "exact.jsonl";
    {
        trace::Runtime log(path);
        for (int i = 1; i <= 20000; ++i)
            check(log.write(1, {1, 1, "x"}, i) == unsigned(i), "step order");
        check(!log.truncated(), "premature truncation");
        if (exceed) {
            check(!log.branch(2, 1, "true", true), "extra branch");
            check(!log.write(3, {1, 1, "x"}, 0), "extra write");
            check(log.truncated(), "missing overflow flag");
        }
    }
    std::ifstream file(path);
    for (int i = 1; i <= 20000; ++i) {
        auto event = next(file);
        auto &obj = *event.getAsObject();
        check(obj.getInteger("step") == i && obj.getInteger("value") == i, "lost event");
        if (exceed && i == 20000)
            check(obj.getBoolean("truncated") == true, "missing marker");
        else
            check(!obj.get("truncated"), "unexpected marker");
    }
    check(file.peek() == EOF, "extra output");
}

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    try {
        const std::string mode = argv[1];
        if (mode == "identity") identity();
        else if (mode == "exact" || mode == "overflow") limit(mode == "overflow");
        else return 1;
    } catch (const std::exception &e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
