#include "clang/ASTMatchers/ASTMatchFinder.h"
#include "clang/Basic/SourceManager.h"
#include "clang/Tooling/CompilationDatabase.h"
#include "clang/Tooling/Tooling.h"
#include "llvm/ADT/StringSwitch.h"
#include "llvm/Support/raw_ostream.h"
#include <map>
#include <set>
#include <string>
#include <vector>

using namespace clang;
using namespace clang::ast_matchers;

static llvm::StringRef unsupportedType(QualType type) {
    if (type.isNull())
        return {};
    if (type->isPointerType() || type->isMemberPointerType())
        return "pointer";

    const auto *record = type->getAsCXXRecordDecl();
    if (!record || !record->getIdentifier() || !record->isInStdNamespace())
        return {};
    return llvm::StringSwitch<llvm::StringRef>(record->getName())
        .Case("thread", "thread")
        .Cases("basic_ifstream", "basic_ofstream", "basic_fstream",
               "basic_filebuf", "file access")
        .Cases("map", "multimap", "unordered_map", "unordered_multimap", "map")
        .Cases("set", "multiset", "unordered_set", "unordered_multiset", "set")
        .Default("");
}

// Only classify library declarations. A user's own open() is not a file API.
static llvm::StringRef unsupportedAPI(const FunctionDecl &fn) {
    if (!fn.getIdentifier())
        return {};
    const auto name = fn.getName();
    const auto qualified = fn.getQualifiedNameAsString();
    if (llvm::StringRef(qualified).starts_with("std::filesystem::"))
        return "file access";
    if (llvm::StringRef(qualified).starts_with("std::this_thread::"))
        return "thread";
    if (fn.isInStdNamespace())
        return name == "async" ? "thread" : "";
    if (!fn.getDeclContext()->getRedeclContext()->isTranslationUnit())
        return {};
    return llvm::StringSwitch<llvm::StringRef>(name)
        .Cases("pthread_create", "thrd_create", "thread")
        .Cases("fopen", "freopen", "fdopen", "tmpfile", "file access")
        .Cases("open", "openat", "creat", "unlink", "file access")
        .Cases("rename", "remove", "mkdir", "rmdir", "file access")
        .Cases("socket", "socketpair", "connect", "listen", "network access")
        .Cases("bind", "accept", "accept4", "shutdown", "network access")
        .Cases("send", "sendto", "sendmsg", "recv", "recvfrom", "network access")
        .Cases("recvmsg", "getaddrinfo", "gethostbyname", "network access")
        .Default("");
}

class Inspection : public MatchFinder::MatchCallback {
    std::map<unsigned, std::set<std::string>> errors;
    std::vector<std::pair<std::string, unsigned>> functions;

public:
    void run(const MatchFinder::MatchResult &result) override {
        const auto &sources = *result.SourceManager;
        auto lineOf = [&](SourceLocation loc) {
            return sources.getExpansionLineNumber(loc);
        };
        auto reject = [&](SourceLocation loc, llvm::StringRef kind) {
            if (!kind.empty())
                errors[lineOf(loc)].insert(kind.str());
        };

        if (const auto *type = result.Nodes.getNodeAs<TypeLoc>("type")) {
            reject(type->getBeginLoc(), unsupportedType(type->getType()));
        } else if (const auto *expr = result.Nodes.getNodeAs<Expr>("pointer")) {
            reject(expr->getExprLoc(), "pointer");
        } else if (const auto *ref = result.Nodes.getNodeAs<DeclRefExpr>("ref")) {
            const auto *fn = dyn_cast<FunctionDecl>(ref->getDecl());
            if (fn && sources.isInSystemHeader(fn->getLocation()))
                reject(ref->getLocation(), unsupportedAPI(*fn));
        } else if (const auto *decl = result.Nodes.getNodeAs<NamedDecl>("decl")) {
            const auto loc = decl->getLocation();
            if (isa<TemplateDecl>(decl)) {
                reject(decl->getBeginLoc(), "template");
            } else if (const auto *record = dyn_cast<CXXRecordDecl>(decl)) {
                if (!record->isLambda() && !record->getDescribedClassTemplate() &&
                    record->getName() != "Solution")
                    reject(loc, record->isStruct() ? "struct" : "class");
            } else if (const auto *fn = dyn_cast<FunctionDecl>(decl)) {
                if (fn->isThisDeclarationADefinition())
                    functions.emplace_back(fn->getQualifiedNameAsString(), lineOf(loc));
            } else if (const auto *var = dyn_cast<VarDecl>(decl)) {
                // Array parameters decay to pointers, so inspect the written type.
                if (var->getType()->getContainedAutoType())
                    reject(loc, unsupportedType(var->getType()));
            }
        }
    }

    int print() const {
        for (const auto &[line, kinds] : errors)
            for (const auto &kind : kinds)
                llvm::errs() << "unsupported: " << kind << " at line " << line << "\n";
        if (!errors.empty())
            return 1;
        for (const auto &[name, line] : functions)
            llvm::outs() << name << ":" << line << "\n";
        return 0;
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
    Inspection inspection;
    MatchFinder finder;
    finder.addMatcher(traverse(TK_IgnoreUnlessSpelledInSource,
                               namedDecl(isExpansionInMainFile()).bind("decl")), &inspection);
    finder.addMatcher(traverse(TK_IgnoreUnlessSpelledInSource,
                               typeLoc(isExpansionInMainFile()).bind("type")), &inspection);
    finder.addMatcher(traverse(TK_IgnoreUnlessSpelledInSource,
                               declRefExpr(isExpansionInMainFile()).bind("ref")), &inspection);
    finder.addMatcher(traverse(TK_IgnoreUnlessSpelledInSource,
                               expr(isExpansionInMainFile(),
                                    anyOf(cxxNewExpr(), cxxDeleteExpr(),
                                          unaryOperator(hasOperatorName("&")),
                                          unaryOperator(hasOperatorName("*"))))
                                   .bind("pointer")), &inspection);
    int result = tool.run(tooling::newFrontendActionFactory(&finder).get());
    return inspection.print() || result;
}
