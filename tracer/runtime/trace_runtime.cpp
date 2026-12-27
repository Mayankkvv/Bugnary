#include "trace_runtime.hpp"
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
    return emit(line, target.frame, target.label(), value, reads, controlledBy, &target);
}

Step Runtime::branch(unsigned line, unsigned frame, const std::string &condition,
                     bool value, std::initializer_list<Ref> reads, Step controlledBy) {
    return emit(line, frame, condition, value, reads, controlledBy, nullptr);
}

Step Runtime::emit(unsigned line, unsigned frame, const std::string &target,
                   const Value &value, std::initializer_list<Ref> reads,
                   Step controlledBy, const Ref *written) {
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
        {"step", step}, {"type", written ? "write" : "branch"},
        {"line", line}, {"frame", frame}, {"target", target},
        {"value", std::visit([](const auto &v) { return json::Value(v); }, value)},
        {"reads", std::move(dependencies)},
        {"controlledBy", controlledBy ? json::Value(controlledBy) : json::Value(nullptr)}
    };
    std::string encoded;
    llvm::raw_string_ostream(encoded) << json::Value(std::move(event));
    file << encoded << '\n';
    // Resolve reads before updating the target, including for x = x + 1.
    if (written)
        lastWrite[written->key()] = step;
    count = step;
    return step;
}
} // namespace trace
