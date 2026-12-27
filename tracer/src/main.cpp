#include "clang/ASTMatchers/ASTMatchFinder.h"
#include "clang/Basic/SourceManager.h"
#include "clang/Tooling/CompilationDatabase.h"
#include "clang/Tooling/Tooling.h"
#include "llvm/Support/raw_ostream.h"

using namespace clang;
using namespace clang::ast_matchers;

class FunctionPrinter : public MatchFinder::MatchCallback {
public:
    void run(const MatchFinder::MatchResult &result) override {
        const auto *function = result.Nodes.getNodeAs<FunctionDecl>("function");
        const auto &sources = *result.SourceManager;
        const auto location = sources.getExpansionLoc(function->getLocation());
        if (sources.isWrittenInMainFile(location)) {
            llvm::outs() << function->getQualifiedNameAsString() << ":"
                         << sources.getSpellingLineNumber(location) << "\n";
        }
    }
};

int main(int argc, const char **argv) {
    if (argc != 2) {
        llvm::errs() << "Usage: list-functions <file.cpp>\n";
        return 1;
    }

    tooling::FixedCompilationDatabase database(
        ".", {"-std=c++17", "-resource-dir=" CLANG_RESOURCE_DIR});
    tooling::ClangTool tool(database, {argv[1]});
    FunctionPrinter printer;
    MatchFinder finder;
    finder.addMatcher(
        traverse(TK_IgnoreUnlessSpelledInSource,
                 functionDecl(isDefinition()).bind("function")),
        &printer);
    return tool.run(tooling::newFrontendActionFactory(&finder).get());
}
