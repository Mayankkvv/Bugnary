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

Runtime::Call::Call(Runtime &log, unsigned line, const char *name, unsigned count)
    : log(log), line(line), name(name), inputs(count) {
    // Check before allocating another user function's native stack frame.
    if (log.parents.size() >= depthLimit)
        log.stop(line, {log.current, 0, name}, "recursion_depth");
}

Runtime::Frame::Frame(Call &call, unsigned endLine, bool isVoid, std::initializer_list<Argument> args)
    : call(call), log(call.log), endLine(endLine), parent(log.current),
      control(log.active), saved(std::move(log.operands)), isVoid(isVoid) {
    log.operands.clear();
    log.parents.push_back(parent);
    log.current = log.nextFrame++;
    log.emit(call.line, log.current, call.name, nullptr, {}, control, "call", nullptr, args);
    unsigned index = 0;
    for (const auto &arg : args) {
        // References already have storage in the caller.
        if (arg.declaration) {
            Ref ref{log.current, arg.declaration, arg.name};
            auto step = log.emit(arg.line, log.current, ref.name, arg.value,
                                 call.inputs[index], 0, "write", &ref);
            log.lastWrite[ref.key()] = step;
        }
        ++index;
    }
}

void Runtime::Frame::record(unsigned line, Value value, std::initializer_list<Ref> refs) {
    returned = true;
    call.result = {log.current, 0, call.name + "()"};
    call.result.sourceStep = log.emit(line, log.current, call.name, value,
                                      log.dependencies(refs), 0, "return");
}

void Runtime::Frame::missing() {
    log.stop(endLine, {log.current, 0, call.name}, "missing_return");
}

Runtime::Frame::~Frame() {
    if (!returned && isVoid) finish(endLine);
    if (!returned) missing();
    log.emit(endLine, log.current, call.name, nullptr, {}, control, "frame_exit");
    auto first = log.lastWrite.lower_bound(Ref{log.current, 0, ""}.key());
    log.lastWrite.erase(first, log.lastWrite.end());
    auto start = log.initializedSequences.lower_bound({log.current, 0});
    log.initializedSequences.erase(start, log.initializedSequences.end());
    log.current = parent;
    log.parents.pop_back();
    log.active = control;
    log.operands = std::move(saved);
}

Runtime::Lifetime::~Lifetime() {
    log.resetSequence(variable);
    log.emit(line, variable.frame, variable.name, nullptr, {}, 0, "scope_exit", &variable);
}

Dependency Runtime::dependency(const Ref &ref) const {
    if (ref.sourceStep) return {ref, ref.sourceStep};
    auto it = lastWrite.find(ref.key());
    return {ref, it == lastWrite.end() ? 0 : it->second};
}

void Runtime::appendReads(std::vector<Dependency> &result, std::initializer_list<Ref> refs,
                          const Ref *destination) const {
    // A bound row depends on the expression that selected it. Include that
    // expression on pure stores too, and only once on compound updates.
    auto selectors = destination ? destination->rowSources : nullptr;
    for (const auto &ref : refs) {
        if (!ref.frame) continue;
        result.push_back(dependency(ref));
        if (ref.rowSources && ref.rowSources != selectors)
            result.insert(result.end(), ref.rowSources->begin(), ref.rowSources->end());
    }
    if (selectors) result.insert(result.end(), selectors->begin(), selectors->end());
}

std::vector<Dependency> Runtime::dependencies(std::initializer_list<Ref> refs) const {
    std::vector<Dependency> result;
    appendReads(result, refs);
    return result;
}

Step Runtime::write(unsigned line, const Ref &target, Value value,
                    std::initializer_list<Ref> reads, Step controlledBy) {
    std::vector<Dependency> sources;
    appendReads(sources, reads, &target);
    auto step = emit(line, target.frame, target.label(), value, sources, controlledBy, "write", &target);
    // Keep initialization checks working even after the trace limit.
    lastWrite[target.key()] = step;
    return step;
}

Step Runtime::branch(unsigned line, unsigned frame, const std::string &condition,
                     bool value, std::initializer_list<Ref> reads, Step controlledBy) {
    return emit(line, frame, condition, value, dependencies(reads), controlledBy, "branch");
}

int Runtime::change(unsigned line, Ref ref, int &value, int delta, bool postfix, Ref *capture) {
    // Snapshot the dependency when the operand is consumed. A later write
    // in the same condition must not change the meaning of a postfix read.
    int old = checked(value, ref, line);
    auto record = [&] {
        if (capture) {
            *capture = ref;
            capture->sourceStep = dependency(ref).from;
        } else appendReads(operands, {ref});
    };
    if (postfix) record();
    value = arithmetic<'+'>(line, old, delta);
    write(line, ref, value, {ref});
    if (!postfix) record();
    return postfix ? old : value;
}

bool Runtime::check(unsigned line, const std::string &condition, Step &step, bool result) {
    step = emit(line, current, condition, result, operands, active, "branch");
    operands.clear();
    return result;
}

void Runtime::declare(unsigned line, const Ref &ref, std::initializer_list<Ref> reads) {
    lastWrite.erase(ref.key());
    auto step = emit(line, ref.frame, ref.label(), std::string{}, dependencies(reads), 0, "declare", &ref);
    if (ref.vector) lastWrite[ref.key()] = step;
}

// The unindexed key owns the size history. A fixed matrix row gets its
// width from the matrix declaration, even when forwarded through helpers.
static Ref sizeRef(Ref ref) {
    ref.name = ref.label() + ".size()";
    ref.index.reset();
    return ref;
}

std::size_t Runtime::length(const std::vector<int> &items, Ref ref, unsigned line, Ref &saved) {
    saved = sizeRef(ref);
    saved.sourceStep = dependency(saved).from;
    emit(line, ref.frame, saved.label(), static_cast<std::int64_t>(items.size()),
         dependencies({saved}), 0, "read", &saved);
    return items.size();
}

int Runtime::lastIndex(const std::vector<int> &items, Ref ref, unsigned line, Ref &saved) {
    if (items.empty()) stop(line, ref, "empty_vector");
    saved = sizeRef(ref);
    saved.sourceStep = dependency(saved).from;
    return static_cast<int>(items.size() - 1);
}

void Runtime::push(std::vector<int> &items, Ref ref, unsigned line, int value,
                   std::initializer_list<Ref> reads) {
    // The argument is already copied, so reallocation cannot invalidate it.
    auto cell = ref.element(static_cast<int>(items.size()));
    auto sources = dependencies(reads);
    sources.push_back(dependency(sizeRef(ref)));
    items.push_back(value);
    cell.newSize = items.size();
    auto step = emit(line, cell.frame, cell.label(), value, sources, 0, "write", &cell);
    lastWrite[cell.key()] = lastWrite[ref.key()] = step;
}

void Runtime::pop(std::vector<int> &items, Ref ref, unsigned line) {
    if (items.empty()) stop(line, ref, "empty_vector");
    items.pop_back();
    lastWrite.erase(ref.element(static_cast<int>(items.size())).key());
    auto size = sizeRef(ref);
    size.newSize = items.size();
    write(line, size, static_cast<std::int64_t>(items.size()), {size});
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
                   Step controlledBy, const char *type, const Ref *identity,
                   std::initializer_list<Argument> args) {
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
    if (!parents.empty()) event["parentFrame"] = parents.back();
    if (std::string_view(type) == "call") {
        json::Array arguments;
        for (const auto &arg : args) {
            json::Object item{{"name", arg.name},
                {"value", std::visit([](const auto &v) { return json::Value(v); }, arg.value)}};
            if (arg.declaration) item["declaration"] = arg.declaration;
            arguments.emplace_back(std::move(item));
        }
        event["args"] = std::move(arguments);
    }
    // Execution belongs to this invocation. The declaration and all read
    // identities still refer to the original vector, even through aliases.
    if (!parents.empty() && identity && frame != current) {
        event["ownerFrame"] = frame;
        event["frame"] = current;
    }
    if (identity && identity->declaration) {
        event["declaration"] = identity->declaration;
        if (identity->index) event[identity->column || identity->rowOnly ? "row" : "index"] = *identity->index;
        if (std::string_view(type) == "warning" && (identity->rowOnly || identity->column))
            event["axis"] = identity->rowOnly ? "row" : "column";
        if (identity->column) event["column"] = *identity->column;
        if (identity->newSize) {
            event["newSize"] = *identity->newSize;
            event["operation"] = identity->index ? "push_back" : "pop_back";
        }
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
