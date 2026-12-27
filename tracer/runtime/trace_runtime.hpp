#pragma once

#include <cstdint>
#include <fstream>
#include <initializer_list>
#include <map>
#include <optional>
#include <string>
#include <tuple>
#include <variant>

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

private:
    Step emit(unsigned line, unsigned frame, const std::string &target,
              const Value &value, std::initializer_list<Ref> reads,
              Step controlledBy, const Ref *written);

    std::ofstream file;
    std::map<decltype(Ref{}.key()), Step> lastWrite;
    Step count = 0;
    bool overflow = false;
};
} // namespace trace
