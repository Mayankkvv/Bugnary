#pragma once

#include <cstdint>
#include <fstream>
#include <initializer_list>
#include <iterator>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <variant>
#include <vector>

namespace trace {
using Step = unsigned;
using Value = std::variant<std::int64_t, bool, std::string>;

// Frame IDs identify invocations. Declaration IDs identify source declarations.
// Names are display labels only.
struct Ref {
    unsigned frame;
    unsigned declaration;
    std::string name;
    std::optional<int> index = std::nullopt;

    auto key() const { return std::make_tuple(frame, declaration, index); }
    std::string label() const;
};

class Runtime {
public:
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

    int observe(int value, std::initializer_list<Ref> refs) {
        for (const auto &ref : refs) operands.push_back(dependency(ref));
        return value;
    }
    int change(unsigned line, Ref ref, int &value, int delta, bool postfix);
    bool check(unsigned line, const std::string &condition, Step &step, bool result);
    void resetSequence(const Ref &ref);

    template<class Sequence>
    void initialize(unsigned line, Ref target, const Sequence &items,
                    std::size_t first = 0, std::initializer_list<Ref> reads = {}) {
        initializedSequences.emplace(target.frame, target.declaration);
        for (auto i = first; i < std::size(items) && !overflow; ++i) {
            target.index = static_cast<int>(i);
            write(line, target, items[i], reads);
        }
    }

    template<class Sequence>
    int &slot(Sequence &items, int index, Ref ref, unsigned line, bool needsValue) {
        ref.index = index;
        if (index < 0 || static_cast<std::size_t>(index) >= std::size(items))
            stop(line, ref, "out_of_bounds");
        if (needsValue && !lastWrite.count(ref.key()) &&
            !initializedSequences.count({ref.frame, ref.declaration}))
            stop(line, ref, "uninitialized_read");
        return items[index];
    }

    int recordRead(int value, int index, Ref ref, unsigned line) {
        ref.index = index;
        emit(line, ref.frame, ref.label(), value, {dependency(ref)}, 0, "read");
        return value;
    }

    template<class Sequence>
    int read(Sequence &items, int index, Ref ref, unsigned line) {
        return recordRead(slot(items, index, ref, line, true), index, ref, line);
    }

    // C++17 sequences the RHS before the LHS even for overloaded +=.
    // Keep the captured old value so the update never reloads it.
    struct Update {
        int &destination;
        int previous;
        template<class T> void operator+=(T rhs) {
            destination = previous + rhs;
        }
    };

    template<class Sequence>
    Update update(Sequence &items, int index, Ref ref, unsigned line) {
        int &item = slot(items, index, ref, line, true);
        return {item, recordRead(item, index, ref, line)};
    }

private:
    struct Dependency {
        std::string label;
        Step from;
    };
    Dependency dependency(const Ref &ref) const;
    std::vector<Dependency> dependencies(std::initializer_list<Ref> refs) const;
    Step emit(unsigned line, unsigned frame, const std::string &target,
              const Value &value, const std::vector<Dependency> &reads,
              Step controlledBy, const char *type);
    [[noreturn]] void stop(unsigned line, const Ref &ref, const char *warning);

    std::ofstream file;
    std::map<decltype(Ref{}.key()), Step> lastWrite;
    std::set<std::pair<unsigned, unsigned>> initializedSequences;
    Step count = 0;
    Step active = 0;
    std::vector<Dependency> operands;
    bool overflow = false;
};
} // namespace trace
