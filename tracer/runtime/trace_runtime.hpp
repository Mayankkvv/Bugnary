#pragma once

#include <cstdint>
#include <fstream>
#include <initializer_list>
#include <iterator>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace trace {
using Step = unsigned;
using Value = std::variant<std::int64_t, bool, std::string, std::nullptr_t>;

// Frame IDs identify invocations. Declaration IDs identify source declarations.
// Names are display labels only.
struct Dependency;
struct Ref {
    unsigned frame;
    unsigned declaration;
    std::string name;
    std::optional<int> index = std::nullopt;
    std::optional<int> column = std::nullopt;
    // Only the first event of a sequence carries its shape.
    std::optional<std::size_t> size = std::nullopt;
    bool vector = false;
    std::optional<std::size_t> columns = std::nullopt;
    bool rowOnly = false;

    Step sourceStep = 0;
    std::shared_ptr<const std::vector<Dependency>> rowSources;
    // A structural write updates the shape without redeclaring the sequence.
    std::optional<std::size_t> newSize = std::nullopt;
    // A vector reference may already denote one row of its owning matrix.
    Ref element(int i, std::optional<int> col = std::nullopt) const {
        Ref result = *this;
        if (index) result.column = i;
        else {
            result.index = i;
            result.column = col;
        }
        return result;
    }
    auto key() const { return std::make_tuple(frame, declaration, index, column); }
    std::string label() const;
};

struct Dependency {
    Ref ref;
    Step from;
};

class Runtime {
public:
    unsigned frame() const { return current; }
    static constexpr unsigned depthLimit = 64;

    // Arguments stay in their native call positions. Capture each operand's
    // provenance before entering the callee, including results of nested calls.
    struct Call {
        Runtime &log;
        unsigned line;
        std::string name;
        std::vector<std::vector<Dependency>> inputs;
        std::map<unsigned, Ref> aliases;
        Ref result{};
        Call(Runtime &log, unsigned line, const char *name, unsigned count);
        template<class T>
        T &bind(unsigned index, T &items, Ref owner, std::initializer_list<Ref> selectors = {}) {
            if (selectors.size())
                owner.rowSources = std::make_shared<std::vector<Dependency>>(log.dependencies(selectors));
            aliases.emplace(index, std::move(owner));
            return items;
        }
        const Ref &alias(unsigned index) const { return aliases.at(index); }
        template<class T>
        T argument(unsigned index, T value, std::initializer_list<Ref> refs) {
            inputs[index] = log.dependencies(refs);
            return value;
        }
    };

    struct Argument {
        const char *name;
        unsigned declaration, line;
        Value value;
    };

    class Frame {
        Call &call;
        Runtime &log;
        unsigned endLine;
        unsigned parent;
        Step control;
        std::vector<Dependency> saved;
        bool returned = false;
        bool isVoid;
        void record(unsigned line, Value value, std::initializer_list<Ref> refs);
    public:
        Frame(Call &call, unsigned endLine, bool isVoid, std::initializer_list<Argument> args);
        Frame(const Frame &) = delete;
        ~Frame();
        [[noreturn]] void missing();
        template<class T>
        T finish(unsigned line, T value, std::initializer_list<Ref> refs) {
            record(line, value, refs);
            return value;
        }
        void finish(unsigned line) { record(line, nullptr, {}); }
    };

    struct Lifetime {
        Runtime &log;
        unsigned line;
        Ref variable;
        ~Lifetime();
    };

    static constexpr Step limit = 20000;
    explicit Runtime(const std::string &path);

    // Zero denotes a missing link or an event dropped after the limit.
    Step write(unsigned line, const Ref &target, Value value,
               std::initializer_list<Ref> reads = {}, Step controlledBy = 0);
    Step branch(unsigned line, unsigned frame, const std::string &condition,
                bool value, std::initializer_list<Ref> reads = {}, Step controlledBy = 0);
    bool truncated() const { return overflow; }

    // The generated block owns its guard. All exits, including break and
    // continue, restore the enclosing condition through the destructor.
    class Scope {
        Runtime &log;
        Step previous;
    public:
        Scope(Runtime &log, Step step) : log(log), previous(log.active) { log.active = step; }
        Scope(const Scope &) = delete;
        ~Scope() { log.active = previous; }
    };

    template<class T>
    T observe(T value, std::initializer_list<Ref> refs) {
        appendReads(operands, refs);
        return value;
    }
    int change(unsigned line, Ref ref, int &value, int delta, bool postfix, Ref *capture = nullptr);
    bool check(unsigned line, const std::string &condition, Step &step, bool result);
    void resetSequence(const Ref &ref);
    void declare(unsigned line, const Ref &ref, std::initializer_list<Ref> reads = {});
    std::size_t length(const std::vector<int> &items, Ref ref, unsigned line, Ref &saved);
    int lastIndex(const std::vector<int> &items, Ref ref, unsigned line, Ref &saved);
    void push(std::vector<int> &items, Ref ref, unsigned line, int value, std::initializer_list<Ref> reads);
    void pop(std::vector<int> &items, Ref ref, unsigned line);
    // Do not let a large size_t expression wrap back to a valid int index.
    static int narrowIndex(std::size_t value) {
        return value > std::numeric_limits<int>::max() ? -1 : static_cast<int>(value);
    }
    template<class T> T checked(const T &value, const Ref &ref, unsigned line) {
        if (!lastWrite.count(ref.key())) stop(line, ref, "uninitialized_read");
        return value;
    }

    // Deduce the usual arithmetic conversion type. Never execute an invalid
    // operation, and retain the defined wraparound of unsigned expressions.
    template<char Op, class A, class B>
    auto arithmetic(unsigned line, A left, B right) {
        using T = decltype(left + right);
        T a = left, b = right, result{};
        auto fail = [&](const char *reason) {
            stop(line, {current, 0, std::to_string(a) + " " + Op + " " + std::to_string(b)}, reason);
        };
        if constexpr (Op == '/' || Op == '%') {
            if (!b) fail("division_by_zero");
            if (std::is_signed_v<T> && a == std::numeric_limits<T>::min() && b == T(-1))
                fail("signed_overflow");
            if constexpr (Op == '/') return a / b;
            else return a % b;
        } else {
            static_assert(Op == '+' || Op == '-' || Op == '*');
            bool overflow;
            if constexpr (Op == '+') overflow = __builtin_add_overflow(a, b, &result);
            if constexpr (Op == '-') overflow = __builtin_sub_overflow(a, b, &result);
            if constexpr (Op == '*') overflow = __builtin_mul_overflow(a, b, &result);
            if (std::is_signed_v<T> && overflow) fail("signed_overflow");
            return result;
        }
    }

    // Record the shape alongside the first element write. Never inspect
    // storage for an uninitialized array or an empty vector.
    template<class Sequence>
    void beginSequence(unsigned line, Ref ref, const Sequence &items, bool initialized,
                       std::initializer_list<Ref> reads = {}) {
        resetSequence(ref);
        ref.size = std::size(items);
        ref.vector = !std::is_array_v<Sequence>;
        if (!initialized || !*ref.size) {
            declare(line, ref, reads);
            return;
        }
        ref.index = 0;
        auto step = write(line, ref, items[0], reads);
        if (ref.vector) {
            ref.index.reset();
            lastWrite[ref.key()] = step;
        }
    }

    template<class Sequence>
    void initialize(unsigned line, Ref target, const Sequence &items,
                    std::size_t first, std::initializer_list<Ref> reads = {}) {
        initializedSequences.emplace(target.frame, target.declaration);
        for (auto i = first; i < std::size(items) && !overflow; ++i) {
            target.index = static_cast<int>(i);
            write(line, target, items[i], reads);
        }
    }

    struct CellInit {
        unsigned row, column, line;
        std::initializer_list<Ref> reads;
    };

    template<class Matrix>
    void matrix(unsigned line, Ref ref, const Matrix &items, bool initialized,
                std::size_t emptyWidth, std::initializer_list<Ref> fill,
                std::initializer_list<CellInit> cells) {
        resetSequence(ref);
        Ref shape = ref;
        shape.vector = !std::is_array_v<Matrix>;
        shape.size = std::size(items);
        shape.columns = *shape.size ? std::size(items[0]) : emptyWidth;
        declare(line, shape);
        if (!initialized) return;
        initializedSequences.emplace(ref.frame, ref.declaration);
        // Clang supplies explicit initializers in row-major order. Remaining
        // entries are the actual C++ zero-fill or vector constructor values.
        auto cell = cells.begin();
        for (std::size_t r = 0; r < std::size(items) && !overflow; ++r) {
            ref.index = static_cast<int>(r);
            for (std::size_t c = 0; c < std::size(items[r]) && !overflow; ++c) {
                ref.column = static_cast<int>(c);
                if (cell != cells.end() && cell->row == r && cell->column == c) {
                    write(cell->line, ref, items[r][c], cell->reads);
                    ++cell;
                } else {
                    write(line, ref, items[r][c], fill);
                }
            }
        }
    }

    template<class Matrix>
    auto &row(Matrix &items, int index, Ref ref, unsigned line) {
        ref.index = index;
        ref.rowOnly = true;
        if (index < 0 || static_cast<std::size_t>(index) >= std::size(items))
            stop(line, ref, "out_of_bounds");
        return items[index];
    }

    template<class Sequence>
    auto &slot(Sequence &items, int index, Ref ref, unsigned line, bool needsValue) {
        if (!ref.column) ref = ref.element(index);
        if (index < 0 || static_cast<std::size_t>(index) >= std::size(items))
            stop(line, ref, "out_of_bounds");
        if (needsValue && !lastWrite.count(ref.key()) &&
            !initializedSequences.count({ref.frame, ref.declaration}))
            stop(line, ref, "uninitialized_read");
        return items[index];
    }

    int recordRead(int value, int index, Ref ref, unsigned line, Ref &saved) {
        if (!ref.column) ref = ref.element(index);
        // Another operand can call a function that overwrites this same cell.
        auto source = dependency(ref);
        saved = ref;
        saved.sourceStep = source.from;
        emit(line, ref.frame, ref.label(), value, dependencies({saved}), 0, "read", &ref);
        return value;
    }

    template<class Sequence>
    int read(Sequence &items, int index, Ref ref, unsigned line, Ref &saved) {
        return recordRead(slot(items, index, ref, line, true), index, ref, line, saved);
    }

    // C++17 sequences the RHS before the LHS even for overloaded +=.
    // Keep the captured old value so the update never reloads it.
    struct Update {
        Runtime &log;
        unsigned line;
        int &destination;
        int previous;
        template<class T> void operator+=(T rhs) {
            destination = log.arithmetic<'+'>(line, previous, rhs);
        }
        template<class T> void operator-=(T rhs) {
            destination = log.arithmetic<'-'>(line, previous, rhs);
        }
        template<class T> void operator*=(T rhs) {
            destination = log.arithmetic<'*'>(line, previous, rhs);
        }
        template<class T> void operator/=(T rhs) {
            destination = log.arithmetic<'/'>(line, previous, rhs);
        }
        template<class T> void operator%=(T rhs) {
            destination = log.arithmetic<'%'>(line, previous, rhs);
        }
        template<class T> void operator&=(T rhs) { destination = previous & rhs; }
        template<class T> void operator|=(T rhs) { destination = previous | rhs; }
        template<class T> void operator^=(T rhs) { destination = previous ^ rhs; }
        template<class T> void shift(T rhs, bool left) {
            if (rhs < 0 || rhs >= std::numeric_limits<unsigned>::digits ||
                (left && (previous < 0 || static_cast<unsigned>(previous) >
                    (std::numeric_limits<unsigned>::max() >> rhs))))
                log.stop(line, {log.frame(), 0, "shift"}, "invalid_shift");
            destination = left ? previous << rhs : previous >> rhs;
        }
        template<class T> void operator<<=(T rhs) { shift(rhs, true); }
        template<class T> void operator>>=(T rhs) { shift(rhs, false); }
    };

    Update update(int &item, Ref ref, unsigned line) {
        return {*this, line, item, checked(item, ref, line)};
    }

    template<class Sequence>
    Update update(Sequence &items, int index, Ref ref, unsigned line, Ref &saved) {
        int &item = slot(items, index, ref, line, true);
        return {*this, line, item, recordRead(item, index, ref, line, saved)};
    }

private:
    unsigned current = 1, nextFrame = 2;
    std::vector<unsigned> parents;
    Dependency dependency(const Ref &ref) const;
    void appendReads(std::vector<Dependency> &result, std::initializer_list<Ref> refs,
                     const Ref *destination = nullptr) const;
    std::vector<Dependency> dependencies(std::initializer_list<Ref> refs) const;
    Step emit(unsigned line, unsigned frame, const std::string &target,
              const Value &value, const std::vector<Dependency> &reads,
              Step controlledBy, const char *type, const Ref *identity = nullptr,
              std::initializer_list<Argument> args = {});
    [[noreturn]] void stop(unsigned line, const Ref &ref, const char *warning);

    std::ofstream file;
    std::map<decltype(Ref{}.key()), Step> lastWrite;
    std::set<std::pair<unsigned, unsigned>> initializedSequences;
    Step count = 0;
    Step eventLimit = limit;
    Step active = 0;
    std::vector<Dependency> operands;
    bool overflow = false;
};
} // namespace trace
