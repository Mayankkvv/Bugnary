#include "rewriter.hpp"
#include "clang/AST/ASTContext.h"
#include "clang/AST/ExprCXX.h"
#include "clang/Frontend/ASTUnit.h"
#include "clang/Lex/Lexer.h"
#include "clang/Rewrite/Core/Rewriter.h"
#include "clang/Tooling/Tooling.h"
#include "llvm/Support/MemoryBuffer.h"
#include <algorithm>
#include <map>
#include <set>
#include <stdexcept>
#include <vector>

using namespace clang;

namespace {
class Instrumenter {
    ASTContext &ctx;
    SourceManager &sm;
    Rewriter editor;
    std::map<const VarDecl *, unsigned> ids;
    std::set<const VarDecl *> initialized;
    bool hasInput = false;
    using Reads = std::vector<std::string>;
    std::set<const VarDecl *> sequences;
    std::set<const VarDecl *> pendingSequences;
    std::set<const FunctionDecl *> helpers;
    unsigned indices = 0;
    bool inIndex = false;

    unsigned line(SourceLocation loc) const { return sm.getExpansionLineNumber(loc); }

    [[noreturn]] void reject(SourceLocation loc, std::string kind) const {
        throw std::runtime_error("unsupported: " + kind + " at line " + std::to_string(line(loc)));
    }

    const VarDecl *variable(const Expr *e) {
        auto *ref = dyn_cast<DeclRefExpr>(e->IgnoreParenImpCasts());
        auto *v = ref ? dyn_cast<VarDecl>(ref->getDecl()) : nullptr;
        if (!v || !ids.count(v))
            reject(e->getExprLoc(), "non-local or non-int target");
        return v;
    }

    // Accept only eager, side-effect-free scalar expressions. Collect identities,
    // never source text to re-evaluate in the logging call.
    void collect(const Expr *expr, Reads &reads) {
        const Expr *e = expr->IgnoreParenImpCasts();
        if (e->getExprLoc().isMacroID()) reject(e->getExprLoc(), "macro");
        if (subscript(e)) {
            if (inIndex) reject(e->getExprLoc(), "nested subscript");
            access(e, reads, false, false);
            return;
        }
        if (isa<IntegerLiteral, CharacterLiteral>(e)) return;
        if (auto *list = dyn_cast<InitListExpr>(e)) {
            if (list->getNumInits() == 0) return;
            if (list->getNumInits() == 1) return collect(list->getInit(0), reads);
        }
        if (isa<DeclRefExpr>(e)) {
            auto *v = variable(e);
            if (sequences.count(v) || !initialized.count(v)) reject(e->getExprLoc(), "uninitialized read");
            reads.push_back(ref(v));
            return;
        }
        if (auto *u = dyn_cast<UnaryOperator>(e)) {
            if (u->getOpcode() != UO_Plus && u->getOpcode() != UO_Minus)
                reject(u->getExprLoc(), "unary " + u->getOpcodeStr(u->getOpcode()).str());
            return collect(u->getSubExpr(), reads);
        }
        if (auto *op = dyn_cast<BinaryOperator>(e)) {
            if (!op->isAdditiveOp() && !op->isMultiplicativeOp())
                reject(op->getExprLoc(), "operator " + op->getOpcodeStr().str());
            collect(op->getLHS(), reads);
            return collect(op->getRHS(), reads);
        }
        reject(e->getExprLoc(), e->getStmtClassName());
    }

    std::string ref(const VarDecl *v, std::string index = "") {
        return "{1, " + std::to_string(ids.at(v)) + ", \"" + v->getNameAsString() + "\"" +
               (index.empty() ? "" : ", " + index) + "}";
    }

    static std::string arguments(const Reads &reads) {
        std::string args;
        for (const auto &r : reads) {
            if (!args.empty()) args += ", ";
            args += r;
        }
        return "{" + args + "}";
    }

    std::string log(const VarDecl *v, SourceLocation loc, const Reads &reads,
                    const std::string &index = "") {
        initialized.insert(v);
        return "\n    bugnaryLog.write(" + std::to_string(line(loc)) + ", " + ref(v, index) +
               ", " + v->getNameAsString() + (index.empty() ? "" : "[" + index + "]") +
               ", " + arguments(reads) + ");";
    }

    static bool subscript(const Expr *e) {
        auto *op = dyn_cast<CXXOperatorCallExpr>(e);
        return isa<ArraySubscriptExpr>(e) || (op && op->getOperator() == OO_Subscript);
    }

    // Capture the index inside its original operand, not before the statement.
    // In particular the RHS remains sequenced before the LHS of an assignment.
    std::string access(const Expr *e, Reads &reads, bool store, bool update) {
        auto *array = dyn_cast<ArraySubscriptExpr>(e);
        auto *op = dyn_cast<CXXOperatorCallExpr>(e);
        auto *base = array ? array->getBase() : op->getArg(0);
        auto *v = variable(base);
        if (!sequences.count(v)) reject(e->getExprLoc(), "subscript");
        if (pendingSequences.count(v)) reject(e->getExprLoc(), "same-declaration array access");
        auto *idx = (array ? array->getIdx() : op->getArg(1))->IgnoreParenImpCasts();
        if (!ctx.hasSameUnqualifiedType(idx->getType(), ctx.IntTy) ||
            idx->getBeginLoc().isMacroID() || idx->getEndLoc().isMacroID())
            reject(idx->getExprLoc(), "non-int or macro index");
        if (auto *call = dyn_cast<CallExpr>(idx)) {
            if (!helpers.count(call->getDirectCallee()) || call->getNumArgs())
                reject(idx->getExprLoc(), "index call");
        } else {
            inIndex = true;
            collect(idx, reads);
            inIndex = false;
        }

        std::string saved = "bugnaryIndex" + std::to_string(++indices);
        auto expr = Lexer::getSourceText(CharSourceRange::getTokenRange(idx->getSourceRange()),
                                         sm, ctx.getLangOpts());
        std::string code = std::string("bugnaryLog.") + (update ? "update(" : store ? "slot(" : "read(") +
            v->getNameAsString() + ", (" + saved + " = (" + expr.str() + ")), " +
            ref(v) + ", " + std::to_string(line(e->getExprLoc())) +
            (store && !update ? ", false" : "") + ")";
        if (expr.empty() || editor.ReplaceText(e->getSourceRange(), code))
            reject(e->getExprLoc(), "subscript rewrite");
        if (!store || update) reads.push_back(ref(v, saved));
        return store ? log(v, e->getExprLoc(), reads, saved) : "";
    }

    bool vectorInt(QualType type) {
        auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(type->getAsCXXRecordDecl());
        return record && record->isInStdNamespace() && record->getName() == "vector" &&
               ctx.hasSameType(record->getTemplateArgs()[0].getAsType(), ctx.IntTy);
    }

    std::string sequence(const VarDecl *v) {
        const auto loc = v->getLocation();
        const Expr *init = v->getInit();
        if (!init) {
            sequences.insert(v);
            return ""; // No synthetic read of uninitialized storage.
        }
        Reads fill;
        if (auto *clean = dyn_cast<ExprWithCleanups>(init)) init = clean->getSubExpr();
        auto *list = dyn_cast<InitListExpr>(init);
        if (auto *ctor = dyn_cast<CXXConstructExpr>(init)) {
            for (auto *arg : ctor->arguments()) {
                if (isa<CXXDefaultArgExpr>(arg)) continue;
                if (auto *il = dyn_cast<CXXStdInitializerListExpr>(arg)) {
                    auto *tmp = dyn_cast<MaterializeTemporaryExpr>(il->getSubExpr());
                    list = tmp ? dyn_cast<InitListExpr>(tmp->getSubExpr()) : nullptr;
                    if (!list) reject(loc, "vector initializer");
                } else {
                    auto *tmp = dyn_cast<MaterializeTemporaryExpr>(arg);
                    collect(tmp ? tmp->getSubExpr() : arg, fill);
                }
            }
        } else if (!list) {
            reject(loc, "array initializer");
        }
        unsigned first = 0;
        std::string text;
        if (list) {
            for (auto *item : list->inits()) {
                Reads reads;
                collect(item, reads);
                text += log(v, item->getBeginLoc(), reads, std::to_string(first++));
            }
        }
        sequences.insert(v);
        // Includes implicit zero-fill and vector size/fill constructors.
        return text + "\n    bugnaryLog.initialize(" + std::to_string(line(loc)) + ", " +
               ref(v) + ", " + v->getNameAsString() + ", " + std::to_string(first) +
               ", " + arguments(fill) + ");";
    }

    void append(const Stmt *stmt, const std::string &text) {
        if (text.empty()) return;
        auto end = stmt->getEndLoc();
        if (!isa<DeclStmt>(stmt)) {
            auto token = Lexer::findNextToken(end, sm, ctx.getLangOpts());
            if (!token || !token->is(tok::semi)) reject(end, "missing statement boundary");
            end = token->getLocation();
        }
        if (editor.InsertTextAfterToken(end, text)) reject(end, "statement boundary");
    }

    // Handle only chains rooted at standard cin/cout. No arbitrary overloads.
    void stream(const Expr *expr, bool input, Reads &targets, std::string &text) {
        auto *e = expr->IgnoreParenImpCasts();
        if (auto *call = dyn_cast<CXXOperatorCallExpr>(e)) {
            if (call->getOperator() != (input ? OO_GreaterGreater : OO_LessLess) ||
                call->getNumArgs() != 2)
                reject(e->getExprLoc(), "stream operator");
            stream(call->getArg(0), input, targets, text);
            auto *arg = call->getArg(1)->IgnoreParenImpCasts();
            if (input) {
                if (subscript(arg)) {
                    if (!targets.empty()) reject(arg->getExprLoc(), "chained array input");
                    Reads reads;
                    text += access(arg, reads, true, false);
                    targets.push_back("array");
                    return;
                }
                auto *v = variable(arg);
                if (std::find(targets.begin(), targets.end(), ref(v)) != targets.end())
                    reject(arg->getExprLoc(), "repeated input target");
                targets.push_back(ref(v));
                text += log(v, arg->getExprLoc(), {});
            } else if (!isa<StringLiteral>(arg)) {
                auto *ref = dyn_cast<DeclRefExpr>(arg);
                if (!ref || ref->getDecl()->getQualifiedNameAsString() != "std::endl")
                    collect(arg, targets);
            }
            return;
        }
        auto *root = dyn_cast<DeclRefExpr>(e);
        if (!root || root->getDecl()->getQualifiedNameAsString() != (input ? "std::cin" : "std::cout"))
            reject(e->getExprLoc(), "stream");
    }

    void statement(const Stmt *stmt) {
        auto loc = stmt->getBeginLoc();
        if (loc.isMacroID() || stmt->getEndLoc().isMacroID()) reject(loc, "macro");
        if (auto *block = dyn_cast<CompoundStmt>(stmt)) {
            for (auto *child : block->body()) statement(child);
        } else if (auto *ds = dyn_cast<DeclStmt>(stmt)) {
            std::string text;
            for (auto *decl : ds->decls()) {
                auto *v = dyn_cast<VarDecl>(decl);

                if (v && v->getType()->isPointerType()) reject(v->getLocation(), "pointer");
                if (!v || !v->hasLocalStorage() || v->hasAttrs() || !v->getIdentifier() ||
                    v->getType().hasQualifiers() || v->getName().starts_with("bugnary"))
                    reject(decl->getLocation(), "declaration");
                ids.emplace(v, ids.size() + 1);
                if (auto *arr = ctx.getAsConstantArrayType(v->getType())) {
                    if (!ctx.hasSameType(arr->getElementType(), ctx.IntTy))
                        reject(v->getLocation(), "non-1D int array");
                    text += sequence(v);
                } else if (vectorInt(v->getType())) {
                    text += sequence(v);
                } else if (!ctx.hasSameType(v->getType(), ctx.IntTy)) {
                    reject(v->getLocation(), "declaration");
                } else if (v->hasInit()) {
                    Reads reads;
                    collect(v->getInit(), reads);
                    text += log(v, v->getLocation(), reads);
                }
                if (sequences.count(v)) pendingSequences.insert(v);
            }
            append(stmt, text);
            pendingSequences.clear();
        } else if (auto *op = dyn_cast<BinaryOperator>(stmt)) {
            auto *lhs = op->getLHS()->IgnoreParenImpCasts();
            if (subscript(lhs) && (op->getOpcode() == BO_Assign || op->getOpcode() == BO_AddAssign)) {
                Reads reads;
                collect(op->getRHS(), reads);
                append(stmt, access(lhs, reads, true, op->getOpcode() == BO_AddAssign));
                return;
            }
            if (op->getOpcode() != BO_Assign) reject(op->getExprLoc(), "operator " + op->getOpcodeStr().str());
            auto *v = variable(op->getLHS());
            Reads reads;
            collect(op->getRHS(), reads);
            append(stmt, log(v, op->getExprLoc(), reads));
        } else if (auto *call = dyn_cast<CXXOperatorCallExpr>(stmt)) {
            bool input = call->getOperator() == OO_GreaterGreater;
            Reads args;
            std::string text;
            stream(call, input, args, text);
            if (input) {
                hasInput = true;
                append(stmt, text);
            }
        } else if (auto *ret = dyn_cast<ReturnStmt>(stmt)) {
            Reads reads;
            if (ret->getRetValue()) collect(ret->getRetValue(), reads);
        } else if (!isa<NullStmt>(stmt)) {
            reject(loc, stmt->getStmtClassName());
        }
    }

public:
    explicit Instrumenter(ASTContext &context)
        : ctx(context), sm(ctx.getSourceManager()), editor(sm, ctx.getLangOpts()) {}

    std::string run() {
        auto file = sm.getMainFileID();
        bool found = false;
        for (auto *decl : ctx.getTranslationUnitDecl()->decls()) {
            if (decl->isImplicit() || !sm.isWrittenInMainFile(sm.getExpansionLoc(decl->getLocation()))) continue;
            if (auto *use = dyn_cast<UsingDirectiveDecl>(decl))
                if (use->getNominatedNamespace()->isStdNamespace()) continue;
            auto *fn = dyn_cast<FunctionDecl>(decl);
            // Index-only helpers may print a marker and return a literal int.
            if (fn && !fn->isMain() && !fn->getNumParams() && fn->hasBody() &&
                !fn->hasAttrs() && ctx.hasSameType(fn->getReturnType(), ctx.IntTy)) {
                auto *block = dyn_cast<CompoundStmt>(fn->getBody());
                if (!block || block->body_empty()) reject(fn->getLocation(), "index helper");
                for (auto *child : block->body()) {
                    if (auto *ret = dyn_cast<ReturnStmt>(child)) {
                        if (ret != block->body_back() || !ret->getRetValue() ||
                            !isa<IntegerLiteral>(ret->getRetValue()->IgnoreParenImpCasts()))
                            reject(child->getBeginLoc(), "index helper return");
                    } else if (auto *out = dyn_cast<CXXOperatorCallExpr>(child)) {
                        Reads unused;
                        std::string text;
                        stream(out, false, unused, text);
                    } else reject(child->getBeginLoc(), "index helper");
                }
                if (!isa<ReturnStmt>(block->body_back())) reject(fn->getLocation(), "index helper");
                helpers.insert(fn);
                continue;
            }
            if (!fn || !fn->isMain() || fn->getNumParams() || !fn->hasBody() || fn->hasAttrs())
                reject(decl->getLocation(), decl->getDeclKindName());
            auto *body = dyn_cast<CompoundStmt>(fn->getBody());
            if (!body || found) reject(fn->getLocation(), "function body");
            found = true;
            statement(body);
            std::string setup = "\n    ::trace::Runtime bugnaryLog(\"trace.jsonl\");";
            for (unsigned i = 1; i <= indices; ++i)
                setup += "\n    int bugnaryIndex" + std::to_string(i) + ";";
            // A failed extraction must never cause a logging read of an unset int.
            if (hasInput)
                setup += "\n    ::std::cin.exceptions(::std::ios::failbit | ::std::ios::badbit);";
            if (editor.InsertTextAfterToken(body->getLBracLoc(), setup))
                reject(body->getLBracLoc(), "main");
        }
        if (!found) reject(sm.getLocForStartOfFile(file), "missing main");
        std::string result = "#include \"trace_runtime.hpp\"\n";
        llvm::raw_string_ostream out(result);
        editor.getEditBuffer(file).write(out);
        return result;
    }
};
} // namespace

std::string rewriteMain(ASTContext &context) {
    return Instrumenter(context).run();
}

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    auto file = llvm::MemoryBuffer::getFile(argv[1]);
    if (!file) { llvm::errs() << file.getError().message() << "\n"; return 1; }
    auto source = (*file)->getBuffer();
    // Restrict preprocessing before parsing so the second compilation cannot
    // substitute macros into generated statements or load user headers.
    unsigned number = 0;
    for (auto remaining = source; !remaining.empty();) {
        auto [row, rest] = remaining.split('\n');
        remaining = rest;
        ++number;
        row = row.trim();
        if (row.consume_front("#include")) {
            row = row.trim();
            if (row == "<vector>" || row == "<iostream>" || row == "<bits/stdc++.h>") continue;
            llvm::errs() << "unsupported: include at line " << number << "\n";
            return 1;
        }
        if (row.contains('#') || row.contains("%:") || row.ends_with("\\")) {
            llvm::errs() << "unsupported: preprocessing at line " << number << "\n";
            return 1;
        }
    }
    auto ast = tooling::buildASTFromCodeWithArgs(source,
        {"-std=c++17", "-resource-dir=" CLANG_RESOURCE_DIR}, "source.cpp");
    if (!ast || ast->getDiagnostics().hasErrorOccurred()) return 1;
    try {
        llvm::outs() << rewriteMain(ast->getASTContext());
    } catch (const std::exception &error) {
        llvm::errs() << error.what() << "\n";
        return 1;
    }
}
