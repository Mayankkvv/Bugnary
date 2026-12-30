#include "trace_runtime.hpp"
#include <charconv>
#include <cstdlib>
#include <iostream>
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
            if (auto *items = std::get_if<Integers>(&arg.value)) {
                auto copy = call.copies.find(index);
                if (copy == call.copies.end()) {
                    log.beginSequence(arg.line, ref, *items, true);
                    log.initialize(arg.line, ref, *items, 1);
                } else {
                    auto shape = ref;
                    shape.vector = true;
                    shape.size = items->size();
                    log.declare(arg.line, shape, {sizeRef(copy->second)});
                    for (int i = 0; i < static_cast<int>(items->size()) && !log.overflow; ++i)
                        log.write(arg.line, ref.element(i), (*items)[i], {copy->second.element(i)});
                }
            } else if (auto *rows = std::get_if<MatrixInts>(&arg.value)) {
                auto copy = call.copies.find(index);
                if (copy == call.copies.end()) log.matrix(arg.line, ref, *rows, true, 0, {}, {});
                else {
                    auto shape = ref;
                    shape.vector = true;
                    shape.size = rows->size();
                    shape.columns = rows->empty() ? 0 : rows->front().size();
                    log.declare(arg.line, shape, {sizeRef(copy->second)});
                    for (int i = 0; i < static_cast<int>(rows->size()) && !log.overflow; ++i)
                        for (int j = 0; j < static_cast<int>((*rows)[i].size()) && !log.overflow; ++j)
                            log.write(arg.line, ref.element(i, j), (*rows)[i][j], {copy->second.element(i, j)});
                }
            } else if (std::holds_alternative<std::string>(arg.value)) {
                if (!call.texts.count(index)) call.texts[index] = log.piece(std::get<std::string>(arg.value));
                auto &text = call.texts.at(index);
                text.value = std::get<std::string>(arg.value);
                log.publishText(arg.line, ref, text, 0, false);
            } else {
                auto step = log.emit(arg.line, log.current, ref.name, arg.value,
                                     call.inputs[index], 0, "write", &ref);
                log.lastWrite[ref.key()] = step;
            }
            call.aliases.emplace(index, ref);
        }
        ++index;
    }
}

void Runtime::Frame::record(unsigned line, Value value, std::initializer_list<Ref> refs) {
    returned = true;
    call.returnLine = line;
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
        if (ref.frame) result.push_back(dependency(ref));
        if (ref.rowSources && ref.rowSources != selectors)
            result.insert(result.end(), ref.rowSources->begin(), ref.rowSources->end());
    }
    if (selectors) result.insert(result.end(), selectors->begin(), selectors->end());
}

Runtime::Text Runtime::Text::operator+(Text right) && {
    value += right.value;
    for (auto &cell : right.cells) cell.insert(cell.end(), length.begin(), length.end());
    length.insert(length.end(), right.length.begin(), right.length.end());
    cells.insert(cells.end(), std::make_move_iterator(right.cells.begin()),
                 std::make_move_iterator(right.cells.end()));
    return std::move(*this);
}

Runtime::Text Runtime::snapshot(const std::string &value, Ref ref) const {
    Text text{value, {dependency(sizeRef(ref))}, {}};
    if (!overflow) {
        for (std::size_t i = 0; i < value.size() && i < eventLimit; ++i)
            text.cells.push_back({dependency(ref.element(static_cast<int>(i)))});
    }
    return text;
}

Runtime::Text Runtime::piece(std::string value, std::initializer_list<Ref> refs) const {
    auto sources = dependencies(refs);
    Text text{std::move(value), sources, {}};
    if (!overflow)
        text.cells.resize(std::min<std::size_t>(text.value.size(), eventLimit), sources);
    return text;
}

Runtime::Text Runtime::character(char value, std::initializer_list<Ref> refs) const {
    return {std::string(1, value), {}, {dependencies(refs)}};
}

std::string Runtime::materialize(Text text, Ref &sources) const {
    auto reads = std::make_shared<std::vector<Dependency>>(std::move(text.length));
    for (const auto &cell : text.cells)
        reads->insert(reads->end(), cell.begin(), cell.end());
    sources = {};
    sources.rowSources = std::move(reads);
    return std::move(text.value);
}

void Runtime::publishText(unsigned line, Ref ref, const Text &text, std::size_t offset, bool append) {
    auto sizes = text.length;
    Ref shape = ref;
    shape.text = true;
    if (append) {
        sizes.push_back(dependency(sizeRef(ref)));
        shape.newSize = offset + text.value.size();
        lastWrite[ref.key()] = emit(line, ref.frame, sizeRef(ref).label(),
            static_cast<int>(*shape.newSize), sizes, 0, "write", &shape);
    } else {
        resetSequence(ref);
        shape.size = text.value.size();
        lastWrite[ref.key()] = emit(line, ref.frame, ref.label(), nullptr, sizes, 0, "declare", &shape);
        initializedSequences.emplace(ref.frame, ref.declaration);
    }
    for (std::size_t i = 0; i < text.value.size() && !overflow; ++i) {
        auto cell = ref.element(static_cast<int>(offset + i));
        auto sources = text.cells.at(i);
        if (append) sources.push_back(sizes.back());
        lastWrite[cell.key()] = emit(line, cell.frame, cell.label(), text.value[i], sources, 0, "write", &cell);
    }
}

std::string Runtime::makeText(unsigned line, Ref ref, Text text) {
    publishText(line, ref, text, 0, false);
    return std::move(text.value);
}

void Runtime::checkMutation(unsigned line, Ref ref, const std::string &dest) {
    if (activeRanges.count(&dest)) stop(line, ref, "range_invalidated");
}

void Runtime::replaceText(unsigned line, Ref ref, std::string &dest, Text text, bool append) {
    checkMutation(line, ref, dest);
    auto offset = append ? dest.size() : 0;
    if (append) dest += text.value;
    else dest = text.value;
    publishText(line, ref, text, offset, append);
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

// Preserve the C++ type at the JSON boundary, including call arguments.
static json::Array jsonRow(const Integers &items) {
    json::Array row;
    for (int item : items) row.emplace_back(item);
    return row;
}

static json::Value jsonValue(const Value &value) {
    return std::visit([](const auto &v) -> json::Value {
        if constexpr (std::is_same_v<std::decay_t<decltype(v)>, long long>)
            return std::to_string(v);
        else if constexpr (std::is_same_v<std::decay_t<decltype(v)>, char>) {
            unsigned byte = static_cast<unsigned char>(v);
            if (byte < 128) return std::string(1, v);
            const char *hex = "0123456789ABCDEF";
            return std::string("\\x") + hex[byte >> 4] + hex[byte & 15];
        } else if constexpr (std::is_same_v<std::decay_t<decltype(v)>, MatrixInts>) {
            json::Array rows;
            for (const auto &row : v) rows.emplace_back(jsonRow(row));
            return rows;
        } else if constexpr (std::is_same_v<std::decay_t<decltype(v)>, Integers>) {
            return jsonRow(v);
        } else if constexpr (std::is_same_v<std::decay_t<decltype(v)>, std::string>)
            return json::fixUTF8(v);
        else return json::Value(v);
    }, value);
}

namespace {
struct ArgumentReader {
    unsigned number;
    llvm::StringRef rest;

    [[noreturn]] void fail(const char *expected) const {
        std::cerr << "input error: argument " << number << " expected " << expected << '\n';
        std::exit(4);
    }
    bool take(llvm::StringRef token) {
        rest = rest.ltrim(" \t\r");
        return rest.consume_front(token);
    }
    template<class T> T integer(const char *expected) {
        take("");
        T value;
        auto parsed = std::from_chars(rest.begin(), rest.end(), value);
        auto digits = rest.drop_front(rest.starts_with("-") ? 1 : 0);
        if (parsed.ec != std::errc{} || (digits.starts_with("0") && parsed.ptr > digits.begin() + 1))
            fail(expected);
        rest = rest.drop_front(parsed.ptr - rest.begin());
        return value;
    }
    Integers row() {
        if (!take("[")) fail("an int array");
        Integers items;
        if (!take("]")) {
            do items.push_back(integer<int>("an int array")); while (take(","));
            if (!take("]")) fail("an int array");
        }
        return items;
    }
    Value parse(const Value &type) {
        if (std::holds_alternative<int>(type)) return integer<int>("int");
        if (std::holds_alternative<long long>(type)) return integer<long long>("long long");
        if (std::holds_alternative<bool>(type)) {
            if (take("true")) return true;
            if (take("false")) return false;
            fail("true or false");
        }
        if (std::holds_alternative<Integers>(type)) return row();
        if (std::holds_alternative<MatrixInts>(type)) {
            if (!take("[")) fail("a matrix");
            MatrixInts rows;
            if (!take("]")) {
                do {
                    rows.push_back(row());
                    if (rows.front().size() != rows.back().size()) fail("a rectangular matrix");
                } while (take(","));
                if (!take("]")) fail("a matrix");
            }
            return rows;
        }
        if (!rest.starts_with("\"")) fail("a quoted string");
        auto parsed = json::parse(rest);
        if (!parsed) {
            llvm::consumeError(parsed.takeError());
            fail("a JSON string");
        }
        rest = {};
        auto text = parsed->getAsString();
        if (!text) fail("a JSON string");
        if (std::holds_alternative<char>(type)) {
            if (text->size() != 1) fail("one byte for char");
            return text->front();
        }
        return text->str();
    }
};
}

Value readArgument(unsigned number, Value type) {
    std::string line;
    if (!std::getline(std::cin, line)) ArgumentReader{number, {}}.fail("one value on its own line");
    ArgumentReader reader{number, llvm::StringRef(line).trim(" \t\r")};
    auto value = reader.parse(type);
    if (!reader.rest.trim().empty()) reader.fail("one value without trailing characters");
    return value;
}

void endArguments() {
    std::string line;
    while (std::getline(std::cin, line))
        if (!llvm::StringRef(line).trim().empty()) {
            std::cerr << "input error: unexpected extra argument\n";
            std::exit(4);
        }
}

void printAnswer(const Value &value) {
    if (auto *wide = std::get_if<long long>(&value)) std::cout << *wide << '\n';
    else {
        std::string answer;
        llvm::raw_string_ostream(answer) << jsonValue(value);
        std::cout << answer << '\n';
    }
}

void Runtime::truncateTrace() {
    if (overflow) return;
    file.seekp(-2, std::ios::end);
    file << ",\"truncated\":true}\n";
    file.flush();
    overflow = true;
}

Step Runtime::emit(unsigned line, unsigned frame, const std::string &target,
                   const Value &value, const std::vector<Dependency> &reads,
                   Step controlledBy, const char *type, const Ref *identity,
                   std::initializer_list<Argument> args, const SortSnapshot *sort) {
    if (overflow || count == eventLimit) {
        truncateTrace();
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
        {"value", jsonValue(value)},
        {"reads", std::move(dependencies)},
        {"controlledBy", controlledBy ? json::Value(controlledBy) : json::Value(nullptr)}
    };
    if (sort) {
        json::Array before, after, sources;
        for (const auto &v : sort->before) before.emplace_back(jsonValue(v));
        for (const auto &v : sort->after) after.emplace_back(jsonValue(v));
        for (auto step : sort->sources) sources.emplace_back(step ? json::Value(step) : json::Value(nullptr));
        event["oldValues"] = std::move(before);
        event["value"] = std::move(after);
        event["fromSteps"] = std::move(sources);
        event["direction"] = sort->descending ? "descending" : "ascending";
    }
    if (!parents.empty()) event["parentFrame"] = parents.back();
    if (std::holds_alternative<char>(value)) event["kind"] = "char";
    if (std::string_view(type) == "return" && std::holds_alternative<std::string>(value))
        event["kind"] = "string";
    if (std::string_view(type) == "call") {
        json::Array arguments;
        for (const auto &arg : args) {
            json::Object item{{"name", arg.name},
                {"value", jsonValue(arg.value)}};
            if (arg.declaration) item["declaration"] = arg.declaration;
            if (std::holds_alternative<char>(arg.value)) item["kind"] = "char";
            if (arg.declaration && std::holds_alternative<std::string>(arg.value)) item["kind"] = "string";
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
            event["operation"] = identity->text ? "append" : identity->index ? "push_back" : "pop_back";
        }
        if (identity->size) {
            event[identity->columns ? "rows" : "size"] = *identity->size;
            if (identity->columns) event["columns"] = *identity->columns;
            event["kind"] = identity->text ? "string" : identity->vector ? "vector" : "array";
        }
    }
    if (std::string_view(type) == "declare") event["value"] = nullptr;
    std::string encoded;
    llvm::raw_string_ostream(encoded) << json::Value(std::move(event));
    // Repeated large snapshots must not exhaust the trace file or BSON chunk.
    if (sort && (sortBytes += encoded.size()) > 4 * 1024 * 1024) {
        truncateTrace();
        return 0;
    }
    file << encoded << '\n';
    count = step;
    return step;
}
} // namespace trace
