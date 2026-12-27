#include "rewriter.hpp"
#include "clang/AST/ASTContext.h"
#include "clang/AST/ExprCXX.h"
#include "clang/Frontend/ASTUnit.h"
#include "clang/Lex/Lexer.h"
#include "clang/Rewrite/Core/Rewriter.h"
#include "clang/Tooling/Tooling.h"
#include "llvm/Support/MemoryBuffer.h"
#include <algorithm>
#include <iomanip>
#include <sstream>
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
    std::map<SourceLocation, std::string> insertions;
    std::map<const VarDecl *, unsigned> ids;
    std::set<const VarDecl *> initialized;
    bool hasInput = false;
    using Reads = std::vector<std::string>;
    std::set<const VarDecl *> sequences;
    std::set<const VarDecl *> pendingSequences;
    std::set<const FunctionDecl *> helpers;
    unsigned indices = 0;
    unsigned checks = 0;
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

    std::string checkedOp(SourceLocation loc, const std::string &op,
                          const std::string &left, const std::string &right) {
        return "bugnaryLog.arithmetic<'" + op + "'>(" + std::to_string(line(loc)) +
               ", " + left + ", " + right + ")";
    }

    std::string scalar(const VarDecl *v, SourceLocation loc) {
        if (sequences.count(v)) reject(loc, "array without subscript");
        if (initialized.count(v)) return v->getNameAsString();
        return "bugnaryLog.checked(" + v->getNameAsString() + ", " + ref(v) +
               ", " + std::to_string(line(loc)) + ")";
    }

    // Generate the entire expression once. Replacing nested operators separately
    // would overlap edits and could evaluate a checked array read twice.
    std::string expression(const Expr *expr, Reads &reads) {
        auto *e = expr->IgnoreParenImpCasts();
        auto loc = e->getExprLoc();
        if (loc.isMacroID()) reject(loc, "macro");
        if (subscript(e)) {
            if (inIndex) reject(loc, "nested subscript");
            return access(e, reads, false, false);
        }
        if (isa<IntegerLiteral, CharacterLiteral>(e)) return source(e);
        if (isa<DeclRefExpr>(e)) {
            auto *v = variable(e);
            reads.push_back(ref(v));
            return scalar(v, loc);
        }
        if (auto *u = dyn_cast<UnaryOperator>(e)) {
            if (u->getOpcode() != UO_Plus && u->getOpcode() != UO_Minus)
                reject(loc, "unary " + u->getOpcodeStr(u->getOpcode()).str());
            auto arg = expression(u->getSubExpr(), reads);
            return u->getOpcode() == UO_Minus ? checkedOp(loc, "-", "0", arg) : "(+(" + arg + "))";
        }
        if (auto *op = dyn_cast<BinaryOperator>(e)) {
            if (!op->isAdditiveOp() && !op->isMultiplicativeOp())
                reject(loc, "operator " + op->getOpcodeStr().str());
            auto left = expression(op->getLHS(), reads);
            auto right = expression(op->getRHS(), reads);
            return checkedOp(loc, op->getOpcodeStr().str(), left, right);
        }
        reject(loc, e->getStmtClassName());
    }

    void collect(const Expr *expr, Reads &reads) {
        auto *e = expr->IgnoreParenImpCasts();
        if (auto *list = dyn_cast<InitListExpr>(e)) {
            for (auto *item : list->inits()) collect(item, reads);
            return;
        }
        auto code = expression(e, reads);
        if (code != source(e) && editor.ReplaceText(e->getSourceRange(), code))
            reject(e->getExprLoc(), "expression rewrite");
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
    std::string access(const Expr *e, Reads &reads, bool store, bool update,
                       bool condition = false) {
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
        std::string index;
        if (auto *call = dyn_cast<CallExpr>(idx)) {
            if (!helpers.count(call->getDirectCallee()) || call->getNumArgs())
                reject(idx->getExprLoc(), "index call");
            index = source(idx);
        } else {
            inIndex = true;
            index = expression(idx, reads);
            inIndex = false;
        }

        std::string saved = "bugnaryIndex" + std::to_string(++indices);

        std::string code = std::string("bugnaryLog.") + (update ? "update(" : store ? "slot(" : "read(") +
            v->getNameAsString() + ", (" + saved + " = (" + index + ")), " +
            ref(v) + ", " + std::to_string(line(e->getExprLoc())) +
            (store && !update ? ", false" : "") + ")";
        if (store && editor.ReplaceText(e->getSourceRange(), code))
            reject(e->getExprLoc(), "subscript rewrite");
        if (!store || update) reads.push_back(ref(v, saved));
        if (condition) {
            // Access first, then use the saved index. A skipped operand does neither.
            return "([&]{ int bugnaryValue = " + code +
                   "; return bugnaryLog.observe(bugnaryValue, " + arguments(reads) + "); }())";
        }
        return store ? log(v, e->getExprLoc(), reads, saved) : code;
    }

    bool vectorInt(QualType type) {
        auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(type->getAsCXXRecordDecl());
        return record && record->isInStdNamespace() && record->getName() == "vector" &&
               ctx.hasSameType(record->getTemplateArgs()[0].getAsType(), ctx.IntTy);
    }

    std::string sequence(const VarDecl *v) {
        const auto loc = v->getLocation();
        const Expr *init = v->getInit();
        auto begin = [&](SourceLocation where, const Reads &reads) {
            return "\n    bugnaryLog.beginSequence(" + std::to_string(line(where)) + ", " +
                   ref(v) + ", " + v->getNameAsString() + (init ? ", true, " : ", false, ") +
                   arguments(reads) + ");";
        };
        if (!init) {
            sequences.insert(v);
            return begin(loc, {});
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
                text += first == 0 ? begin(item->getBeginLoc(), reads)
                                   : log(v, item->getBeginLoc(), reads, std::to_string(first));
                ++first;
            }
        }
        sequences.insert(v);
        // Includes implicit zero-fill and vector size/fill constructors.
        if (!first) {
            text += begin(loc, fill);
            first = 1;
        }
        return text + "\n    bugnaryLog.initialize(" + std::to_string(line(loc)) + ", " +
               ref(v) + ", " + v->getNameAsString() + ", " + std::to_string(first) +
               ", " + arguments(fill) + ");";
    }

    void append(const Stmt *stmt, const std::string &text) {
        if (!text.empty()) after(endToken(stmt), text);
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


    std::string source(const Expr *expr) {
        auto range = CharSourceRange::getTokenRange(expr->getSourceRange());
        auto text = Lexer::getSourceText(range, sm, ctx.getLangOpts());
        if (text.empty()) reject(expr->getExprLoc(), "expression range");
        return text.str();
    }

    // Keep the original operator tree, especially the native short-circuit
    // operators. Only evaluated leaves contribute dependencies to this check.
    std::string predicate(const Expr *expr) {
        auto *e = expr->IgnoreParenImpCasts();
        auto loc = e->getExprLoc();
        if (loc.isMacroID()) reject(loc, "macro condition");
        if (auto *op = dyn_cast<BinaryOperator>(e)) {
            if (!op->isLogicalOp() && !op->isComparisonOp() &&
                !op->isAdditiveOp() && !op->isMultiplicativeOp())
                reject(loc, "condition operator " + op->getOpcodeStr().str());
            if (op->isAdditiveOp() || op->isMultiplicativeOp())
                return checkedOp(loc, op->getOpcodeStr().str(), predicate(op->getLHS()), predicate(op->getRHS()));
            return "(" + predicate(op->getLHS()) + " " + op->getOpcodeStr().str() +
                   " " + predicate(op->getRHS()) + ")";
        }
        if (auto *op = dyn_cast<UnaryOperator>(e)) {
            if (op->isIncrementDecrementOp()) {
                auto *v = variable(op->getSubExpr());
                return "bugnaryLog.change(" + std::to_string(line(loc)) + ", " + ref(v) +
                       ", " + v->getNameAsString() + (op->isIncrementOp() ? ", 1" : ", -1") +
                       (op->isPostfix() ? ", true)" : ", false)");
            }
            if (op->getOpcode() != UO_LNot && op->getOpcode() != UO_Plus &&
                op->getOpcode() != UO_Minus)
                reject(loc, "condition unary " + op->getOpcodeStr(op->getOpcode()).str());
            if (op->getOpcode() == UO_Minus)
                return checkedOp(loc, "-", "0", predicate(op->getSubExpr()));
            return "(" + op->getOpcodeStr(op->getOpcode()).str() + "(" +
                   predicate(op->getSubExpr()) + "))";
        }
        if (isa<IntegerLiteral, CharacterLiteral, CXXBoolLiteralExpr>(e)) return source(e);
        Reads reads;
        if (subscript(e)) return access(e, reads, false, false, true);
        if (isa<DeclRefExpr>(e)) {
            auto code = expression(e, reads);
            return "bugnaryLog.observe(" + code + ", " + arguments(reads) + ")";
        }
        if (auto *call = dyn_cast<CallExpr>(e))
            if (helpers.count(call->getDirectCallee()) && !call->getNumArgs())
                return source(e);
        reject(loc, "condition " + std::string(e->getStmtClassName()));
    }

    std::string check(const Expr *expr, SourceLocation keyword) {
        if (!expr) reject(keyword, "missing loop condition");
        auto id = "bugnaryStep" + std::to_string(++checks);
        auto label = source(expr);
        std::replace(label.begin(), label.end(), '\n', ' ');
        std::replace(label.begin(), label.end(), '\r', ' ');
        std::ostringstream code;
        code << "bugnaryLog.check(" << line(keyword) << ", " << std::quoted(label)
             << ", " << id << ", (" << predicate(expr) << "))";
        if (editor.ReplaceText(expr->getSourceRange(), code.str()))
            reject(keyword, "condition rewrite");
        return id;
    }

    SourceLocation endToken(const Stmt *s) {
        // A nested unbraced body ends at its last statement's terminator.
        if (auto *i = dyn_cast<IfStmt>(s)) return endToken(i->getElse() ? i->getElse() : i->getThen());
        if (auto *f = dyn_cast<ForStmt>(s)) return endToken(f->getBody());
        if (auto *w = dyn_cast<WhileStmt>(s)) return endToken(w->getBody());
        auto end = s->getEndLoc();
        if (isa<CompoundStmt, DeclStmt, NullStmt>(s)) return end;
        auto token = Lexer::findNextToken(end, sm, ctx.getLangOpts());
        if (!token || !token->is(tok::semi)) reject(end, "missing statement boundary");
        return token->getLocation();
    }

    void after(SourceLocation token, const std::string &code) {
        // In compact code the next replacement can start exactly here.
        // Finish all replacements first and combine insertions in source order.
        insertions[token] += code;
    }

    void controlled(const Stmt *body, SourceLocation start, const std::string &id) {
        statement(body);
        after(start, " { ::trace::Runtime::Scope bugnaryScope(bugnaryLog, " + id + "); ");
        after(endToken(body), "\n    }");
    }

    void selection(const IfStmt *s) {
        if (s->getInit() || s->getConditionVariable() || s->isConstexpr())
            reject(s->getIfLoc(), "if initializer or constexpr");
        auto id = check(s->getCond(), s->getIfLoc());
        auto before = initialized;
        controlled(s->getThen(), s->getRParenLoc(), id);
        auto yes = initialized;
        initialized = before;
        if (s->getElse()) controlled(s->getElse(), s->getElseLoc(), id);
        // Only variables initialized along both paths are safe after the if.
        for (auto it = initialized.begin(); it != initialized.end();)
            if (!yes.count(*it)) it = initialized.erase(it);
            else ++it;
    }

    void increment(const UnaryOperator *op, const std::string &id = "") {
        if (!op->isIncrementDecrementOp()) reject(op->getExprLoc(), "unary statement");
        auto *v = variable(op->getSubExpr());
        auto loc = op->getExprLoc();
        auto change = v->getNameAsString() + " = " +
            checkedOp(loc, op->isIncrementOp() ? "+" : "-", scalar(v, loc), "1");
        if (id.empty()) {
            if (editor.ReplaceText(op->getSourceRange(), change)) reject(loc, "increment");
            append(op, log(v, loc, {ref(v)}));
        } else {
            std::string text = "(" + change + ", bugnaryLog.write(" +
                std::to_string(line(op->getExprLoc())) + ", " + ref(v) + ", " +
                v->getNameAsString() + ", {" + ref(v) + "}, " + id + "))";
            if (editor.ReplaceText(op->getSourceRange(), text))
                reject(op->getExprLoc(), "loop increment");
        }
    }

    void forLoop(const ForStmt *s) {
        if (s->getConditionVariable()) reject(s->getForLoc(), "loop condition declaration");
        if (auto *init = s->getInit()) {
            // Hoist the initializer into a block with exactly the loop's scope.
            // Keep the native for increment so continue still runs it.
            if (editor.ReplaceText(SourceRange(s->getForLoc(), s->getLParenLoc()), "{ "))
                reject(s->getForLoc(), "loop initializer");
            statement(init);
            after(endToken(init), "\n    for (;");
        }
        auto id = check(s->getCond(), s->getForLoc());
        if (auto *inc = s->getInc()) {
            auto *op = dyn_cast<UnaryOperator>(inc->IgnoreParenImpCasts());
            if (!op) reject(inc->getExprLoc(), "for increment");
            increment(op, id);
        }
        auto before = initialized;
        controlled(s->getBody(), s->getRParenLoc(), id);
        initialized = before;
        if (s->getInit()) after(endToken(s), "\n    }");
    }

    void statement(const Stmt *stmt) {
        auto loc = stmt->getBeginLoc();
        if (loc.isMacroID() || stmt->getEndLoc().isMacroID()) reject(loc, "macro");
        if (auto *block = dyn_cast<CompoundStmt>(stmt)) {
            for (auto *child : block->body()) statement(child);
        } else if (auto *s = dyn_cast<IfStmt>(stmt)) {
            selection(s);
        } else if (auto *s = dyn_cast<ForStmt>(stmt)) {
            forLoop(s);
        } else if (auto *s = dyn_cast<WhileStmt>(stmt)) {
            if (s->getConditionVariable()) reject(loc, "loop condition declaration");
            auto id = check(s->getCond(), loc);
            auto before = initialized;
            controlled(s->getBody(), s->getRParenLoc(), id);
            initialized = before;
        } else if (auto *op = dyn_cast<UnaryOperator>(stmt)) {
            increment(op);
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
                } else {
                    text += "\n    bugnaryLog.declare(" + std::to_string(line(v->getLocation())) +
                            ", " + ref(v) + ");";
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
            if (op->getOpcode() != BO_Assign && op->getOpcode() != BO_AddAssign &&
                op->getOpcode() != BO_SubAssign) reject(op->getExprLoc(), "operator " + op->getOpcodeStr().str());
            auto *v = variable(op->getLHS());
            Reads reads;
            collect(op->getRHS(), reads);
            if (op->getOpcode() != BO_Assign) {
                reads.push_back(ref(v));
                auto update = "bugnaryLog.update(" + v->getNameAsString() + ", " + ref(v) +
                              ", " + std::to_string(line(op->getExprLoc())) + ")";
                if (editor.ReplaceText(lhs->getSourceRange(), update)) reject(loc, "scalar update");
            }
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
        } else if (!isa<NullStmt, BreakStmt, ContinueStmt>(stmt)) {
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
            for (unsigned i = 1; i <= checks; ++i)
                setup += "\n    ::trace::Step bugnaryStep" + std::to_string(i) + " = 0;";
            // A failed extraction must never cause a logging read of an unset int.
            if (hasInput)
                setup += "\n    ::std::cin.exceptions(::std::ios::failbit | ::std::ios::badbit);";
            after(body->getLBracLoc(), setup);
        }
        if (!found) reject(sm.getLocForStartOfFile(file), "missing main");
        for (const auto &[token, text] : insertions)
            if (editor.InsertTextAfterToken(token, text)) reject(token, "statement boundary");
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
