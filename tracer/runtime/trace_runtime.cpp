#include "trace_runtime.hpp"
#include <cstdlib>
#include <llvm/Support/JSON.h>
#include <llvm/Support/raw_ostream.h>

namespace trace {
namespace json = llvm::json;

std::string Ref::label() const {
    return index ? name + "[" + std::to_string(*index) + "]" : name;
}

Runtime::Runtime(const std::string &path) {
    file.exceptions(std::ios::failbit | std::ios::badbit);
    file.open(path, std::ios::binary | std::ios::trunc);
}

Step Runtime::write(unsigned line, const Ref &target, Value value,
                    std::initializer_list<Ref> reads, Step controlledBy) {
    auto step = emit(line, target.frame, target.label(), value, reads, controlledBy, "write");
    // Keep initialization checks working even after the trace limit.
    lastWrite[target.key()] = step;
    return step;
}

Step Runtime::branch(unsigned line, unsigned frame, const std::string &condition,
                     bool value, std::initializer_list<Ref> reads, Step controlledBy) {
    return emit(line, frame, condition, value, reads, controlledBy, "branch");
}

void Runtime::stop(unsigned line, const Ref &ref, const char *warning) {
    emit(line, ref.frame, ref.label(), std::string(warning), {}, 0, "warning");
    file.flush();
    std::exit(3);
}

Step Runtime::emit(unsigned line, unsigned frame, const std::string &target,
                   const Value &value, std::initializer_list<Ref> reads,
                   Step controlledBy, const char *type) {
    if (count == limit) {
        if (!overflow) {
            // Replace the final "}\n" only when a real event is dropped.
            file.seekp(-2, std::ios::end);
            file << ",\"truncated\":true}\n";
            file.flush();
            overflow = true;
        }
        return 0;
    }

    json::Array dependencies;
    for (const auto &ref : reads) {
        auto it = lastWrite.find(ref.key());
        dependencies.emplace_back(json::Object{
            {"ref", ref.label()},
            {"fromStep", it == lastWrite.end() ? json::Value(nullptr) : json::Value(it->second)}
        });
    }

    const Step step = count + 1;
    json::Object event{
        {"step", step}, {"type", type},
        {"line", line}, {"frame", frame}, {"target", target},
        {"value", std::visit([](const auto &v) { return json::Value(v); }, value)},
        {"reads", std::move(dependencies)},
        {"controlledBy", controlledBy ? json::Value(controlledBy) : json::Value(nullptr)}
    };
    std::string encoded;
    llvm::raw_string_ostream(encoded) << json::Value(std::move(event));
    file << encoded << '\n';
    count = step;
    return step;
}
} // namespace trace
