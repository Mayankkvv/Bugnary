#include "trace_runtime.hpp"
#include <charconv>
#include <cstdlib>
#include <string_view>
#include <llvm/Support/JSON.h>
#include <llvm/Support/raw_ostream.h>

namespace trace {
namespace json = llvm::json;

std::string Ref::label() const {
    auto result = index ? name + "[" + std::to_string(*index) + "]" : name;
    if (column) result += "[" + std::to_string(*column) + "]";
    return result;
}

Runtime::Runtime(const std::string &path) {
    if (const char *raw = std::getenv("BUGNARY_TRACE_LIMIT")) {
        std::string_view text(raw);
        auto parsed = std::from_chars(text.begin(), text.end(), eventLimit);
        if (parsed.ec != std::errc{} || parsed.ptr != text.end() ||
            eventLimit == 0 || eventLimit > limit)
            throw std::invalid_argument("Invalid trace event limit");
    }
    file.exceptions(std::ios::failbit | std::ios::badbit);
    file.open(path, std::ios::binary | std::ios::trunc);
}

Runtime::Dependency Runtime::dependency(const Ref &ref) const {
    auto it = lastWrite.find(ref.key());
    return {ref, it == lastWrite.end() ? 0 : it->second};
}

std::vector<Runtime::Dependency> Runtime::dependencies(std::initializer_list<Ref> refs) const {
    std::vector<Dependency> result;
    for (const auto &ref : refs) result.push_back(dependency(ref));
    return result;
}

Step Runtime::write(unsigned line, const Ref &target, Value value,
                    std::initializer_list<Ref> reads, Step controlledBy) {
    auto step = emit(line, target.frame, target.label(), value, dependencies(reads), controlledBy, "write", &target);
    // Keep initialization checks working even after the trace limit.
    lastWrite[target.key()] = step;
    return step;
}

Step Runtime::branch(unsigned line, unsigned frame, const std::string &condition,
                     bool value, std::initializer_list<Ref> reads, Step controlledBy) {
    return emit(line, frame, condition, value, dependencies(reads), controlledBy, "branch");
}

int Runtime::change(unsigned line, Ref ref, int &value, int delta, bool postfix) {
    // Snapshot the dependency when the operand is consumed. A later write
    // in the same condition must not change the meaning of a postfix read.
    int old = checked(value, ref, line);
    if (postfix) observe(old, {ref});
    value = arithmetic<'+'>(line, old, delta);
    write(line, ref, value, {ref});
    return postfix ? old : observe(value, {ref});
}

bool Runtime::check(unsigned line, const std::string &condition, Step &step, bool result) {
    step = emit(line, 1, condition, result, operands, active, "branch");
    operands.clear();
    return result;
}

void Runtime::declare(unsigned line, const Ref &ref) {
    lastWrite.erase(ref.key());
    emit(line, ref.frame, ref.label(), std::string{}, {}, 0, "declare", &ref);
}

void Runtime::resetSequence(const Ref &ref) {
    initializedSequences.erase({ref.frame, ref.declaration});
    auto it = lastWrite.lower_bound(ref.key());
    while (it != lastWrite.end() && std::get<0>(it->first) == ref.frame &&
           std::get<1>(it->first) == ref.declaration)
        it = lastWrite.erase(it);
}

void Runtime::stop(unsigned line, const Ref &ref, const char *warning) {
    emit(line, ref.frame, ref.label(), std::string(warning), {}, 0, "warning", &ref);
    file.flush();
    std::exit(3);
}

Step Runtime::emit(unsigned line, unsigned frame, const std::string &target,
                   const Value &value, const std::vector<Dependency> &reads,
                   Step controlledBy, const char *type, const Ref *identity) {
    if (count == eventLimit) {
        if (!overflow) {
            // Replace the final "}\n" only when a real event is dropped.
            file.seekp(-2, std::ios::end);
            file << ",\"truncated\":true}\n";
            file.flush();
            overflow = true;
        }
        return 0;
    }

    if (!controlledBy) controlledBy = active;
    json::Array dependencies;
    for (const auto &read : reads) {
        json::Object operand{
            {"ref", read.ref.label()}, {"frame", read.ref.frame}, {"declaration", read.ref.declaration},
            {"fromStep", read.from ? json::Value(read.from) : json::Value(nullptr)}
        };
        if (read.ref.index) operand[read.ref.column ? "row" : "index"] = *read.ref.index;
        if (read.ref.column) operand["column"] = *read.ref.column;
        dependencies.emplace_back(std::move(operand));
    }

    const Step step = count + 1;
    json::Object event{
        {"step", step}, {"type", type},
        {"line", line}, {"frame", frame}, {"target", target},
        {"value", std::visit([](const auto &v) { return json::Value(v); }, value)},
        {"reads", std::move(dependencies)},
        {"controlledBy", controlledBy ? json::Value(controlledBy) : json::Value(nullptr)}
    };
    if (identity && identity->declaration) {
        event["declaration"] = identity->declaration;
        if (identity->index) event[identity->column || identity->rowOnly ? "row" : "index"] = *identity->index;
        if (std::string_view(type) == "warning" && (identity->rowOnly || identity->column))
            event["axis"] = identity->rowOnly ? "row" : "column";
        if (identity->column) event["column"] = *identity->column;
        if (identity->size) {
            event[identity->columns ? "rows" : "size"] = *identity->size;
            if (identity->columns) event["columns"] = *identity->columns;
            event["kind"] = identity->vector ? "vector" : "array";
        }
    }
    if (std::string_view(type) == "declare") event["value"] = nullptr;
    std::string encoded;
    llvm::raw_string_ostream(encoded) << json::Value(std::move(event));
    file << encoded << '\n';
    count = step;
    return step;
}
} // namespace trace
