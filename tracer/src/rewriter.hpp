#pragma once

#include <string>

namespace clang { class ASTContext; }

// Returns a rewritten copy or throws a diagnostic. Never writes to the source.
std::string rewriteMain(clang::ASTContext &context, bool required = false);
