#include "rewriter.hpp"
#include "clang/AST/ASTContext.h"
#include "clang/AST/TypeLoc.h"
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
enum class Mode { Trace, Compare, Generator };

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
    const FunctionDecl *function = nullptr;
    unsigned calls = 0;
    unsigned logical = 0;
    uint64_t stackBytes = 0;
    bool integer(QualType type) const {
        return ctx.hasSameUnqualifiedType(type, ctx.IntTy) ||
               ctx.hasSameUnqualifiedType(type, ctx.LongLongTy);
    }
    bool character(QualType type) const { return ctx.hasSameUnqualifiedType(type, ctx.CharTy); }
    bool stringType(QualType type) const {
        auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(
            type.getNonReferenceType()->getAsCXXRecordDecl());
        return record && record->isInStdNamespace() && record->getName() == "basic_string" &&
               character(record->getTemplateArgs()[0].getAsType());
    }
    bool scalarType(QualType type) const { return integer(type) || type->isBooleanType() || character(type); }
    std::string scalarName(QualType type) const {
        if (type->isBooleanType()) return "bool";
        if (character(type)) return "char";
        if (stringType(type)) return "::std::string";
        return ctx.hasSameUnqualifiedType(type, ctx.LongLongTy) ? "long long" : "int";
    }
    std::map<const VarDecl *, std::string> rangeRefs;
    unsigned indices = 0;
    unsigned snapshots = 0;
    unsigned checks = 0;
    std::set<const VarDecl *> matrices;
    std::set<const VarDecl *> rowAliases;
    std::vector<std::pair<const VarDecl *, const VarDecl *>> forwarded;
    std::map<const VarDecl *, SourceLocation> resized;
    std::map<const VarDecl *, SourceLocation> sorted;

    unsigned line(SourceLocation loc) const { return sm.getPresumedLoc(sm.getExpansionLoc(loc)).getLine(); }

    std::string typeName(QualType type) const {
        return type.getAsString(ctx.getPrintingPolicy());
    }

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
        if (v->isFileVarDecl()) return "::" + v->getNameAsString();
        if (initialized.count(v) && !character(v->getType().getNonReferenceType())) return v->getNameAsString();
        return "bugnaryLog.checked(" + v->getNameAsString() + ", " + ref(v) +
               ", " + std::to_string(line(loc)) + ")";
    }

    std::string bindVector(const Expr *arg, const std::string &object, unsigned position) {
        auto *e = arg->IgnoreParenImpCasts();
        bool row = subscript(e);
        auto *base = row ? part(e, 0) : e;
        auto *decl = dyn_cast<DeclRefExpr>(base);
        auto *v = decl ? dyn_cast<VarDecl>(decl->getDecl()) : nullptr;
        if (!v || !sequences.count(v) || pendingSequences.count(v) ||
            (row && !matrices.count(v)))
            reject(arg->getExprLoc(), "vector reference argument");
        auto bind = object + ".bind(" + std::to_string(position) + ", ";
        if (!row) return bind + v->getNameAsString() + ", " + ref(v) + ")";

        // A row is itself a vector. Check the subscript once and retain its
        // coordinate when a helper indexes or forwards this reference.
        Reads inputs;
        auto index = indexCode(part(e, 1), inputs);
        return "([&]() -> auto& { int bugnaryRowId = (" + index +
               "); auto &bugnaryItems = bugnaryLog.row(" + v->getNameAsString() +
               ", bugnaryRowId, " + ref(v) + ", " + std::to_string(line(e->getExprLoc())) +
               "); return " + bind + "bugnaryItems, " + ref(v, "bugnaryRowId") + ", " +
               arguments(inputs) + "); }())";
    }

    static bool isBack(const Expr *e) {
        auto *call = dyn_cast<CXXMemberCallExpr>(e);
        return call && call->getMethodDecl()->getNameAsString() == "back";
    }

    const VarDecl *vectorObject(const CXXMemberCallExpr *call) {
        auto *base = call->getImplicitObjectArgument()->IgnoreParenImpCasts();
        auto name = call->getMethodDecl()->getNameAsString();
        bool matrixSize = (name == "size" || name == "empty") && vectorMatrix(base->getType());
        if (!isa<DeclRefExpr>(base) || (!vectorInt(base->getType()) && !stringType(base->getType()) && !matrixSize))
            reject(call->getExprLoc(), "method " + call->getMethodDecl()->getNameAsString() + "()");
        auto *v = variable(base);
        if (!sequences.count(v) || pendingSequences.count(v))
            reject(call->getExprLoc(), "vector before initialization");
        return v;
    }

    std::string vectorMethod(const CXXMemberCallExpr *call, Reads &reads) {
        auto loc = call->getExprLoc();
        auto name = call->getMethodDecl()->getNameAsString();
        if (name == "back") return access(call, reads, false, false);
        auto *v = vectorObject(call);
        auto args = v->getNameAsString() + ", " + ref(v) + ", " + std::to_string(line(loc));
        if (name == "size" || name == "length" || name == "empty") {
            auto saved = "bugnaryRead" + std::to_string(++snapshots);
            reads.push_back(saved);
            auto length = "bugnaryLog.length(" + args + ", " + saved + ")";
            return name == "empty" ? "(" + length + " == 0)" : length;
        }
        if (name == "push_back" || name == "pop_back") {
            resized.emplace(v, loc);
            if (name == "pop_back") return "bugnaryLog.pop(" + args + ")";
            Reads inputs;
            std::string arg;
            auto *op = dyn_cast<UnaryOperator>(unwrap(call->getArg(0)));
            if (op && op->isIncrementDecrementOp()) {
                auto *counter = variable(op->getSubExpr());
                auto saved = "bugnaryRead" + std::to_string(++snapshots);
                inputs.push_back(saved);
                arg = "bugnaryLog.change(" + std::to_string(line(op->getExprLoc())) + ", " +
                      ref(counter) + ", " + counter->getNameAsString() +
                      (op->isIncrementOp() ? ", 1" : ", -1") +
                      (op->isPostfix() ? ", true" : ", false") + ", &" + saved + ")";
            } else arg = expression(call->getArg(0), inputs);
            // Capture dependencies after evaluation, before vector reallocation.
            auto element = scalarName(call->getMethodDecl()->getParamDecl(0)->getType().getNonReferenceType());
            return "([&]{ " + element + " bugnaryItem = (" + arg + "); bugnaryLog.push(" +
                   args + ", bugnaryItem, " + arguments(inputs) + "); }())";
        }
        reject(loc, "method " + name + "()");
    }

    std::string bindChar(const Expr *arg, const std::string &object, const std::string &position) {
        Reads selectors;
        std::string slot, identity, hold;
        if (subscript(arg) || isBack(arg)) {
            access(arg, selectors, true, false, false, &slot, &identity);
            auto *owner = isBack(arg) ? vectorObject(cast<CXXMemberCallExpr>(arg)) : variable(part(arg, 0));
            hold = object + ".hold(&" + owner->getNameAsString() + "); ";
        } else {
            auto *v = variable(arg);
            slot = v->getNameAsString();
            identity = ref(v);
        }
        return "([&]() -> auto& { auto &bugnaryChar = " + slot + "; " + hold + "return " + object +
               ".bind(" + position + ", bugnaryChar, " + identity + ", " + arguments(selectors) + "); }())";
    }

    // Build the text and its per-byte provenance together. In particular, a
    // self-append must snapshot the old cells before any storage is moved.
    std::string textExpression(const Expr *expr) {
        auto *e = unwrap(expr);
        auto loc = e->getExprLoc();
        if (auto *ctor = dyn_cast<CXXConstructExpr>(e)) {
            unsigned n = 0;
            for (auto *arg : ctor->arguments()) if (!isa<CXXDefaultArgExpr>(arg)) ++n;
            if (!n) return "::trace::Runtime::Text{}";
            if (n == 1) return textExpression(ctor->getArg(0));
            if (n == 2 && ctor->getArg(0)->IgnoreParenImpCasts()->getType()->isIntegerType()) {
                Reads countReads, charReads;
                auto count = expression(ctor->getArg(0), countReads);
                auto value = expression(ctor->getArg(1), charReads);
                return "([&]{ ::std::string bugnaryFill(" + count + ", " + value +
                       "); return bugnaryLog.fillText(::std::move(bugnaryFill), " +
                       arguments(countReads) + ", " + arguments(charReads) + "); }())";
            }
            reject(loc, "string constructor");
        }
        if (isa<StringLiteral>(e)) return "bugnaryLog.piece(" + source(e) + ")";
        if (auto *op = dyn_cast<CXXOperatorCallExpr>(e); op && op->getOperator() == OO_Plus) {
            auto left = textExpression(op->getArg(0));
            auto right = textExpression(op->getArg(1));
            return "(" + left + " + " + right + ")";
        }
        if (isa<DeclRefExpr>(e) && stringType(e->getType())) {
            auto *v = variable(e);
            if (!sequences.count(v)) reject(loc, "string before initialization");
            return "bugnaryLog.snapshot(" + v->getNameAsString() + ", " + ref(v) + ")";
        }
        Reads inputs;
        if (stringType(e->getType())) {
            auto *call = dyn_cast<CallExpr>(e);
            if (!call || isa<CXXOperatorCallExpr>(call)) reject(loc, "string expression");
            auto code = invoke(call, inputs);
            return "([&]{ auto bugnaryText = " + code + "; return bugnaryLog.piece("
                   "::std::move(bugnaryText), " + arguments(inputs) + "); }())";
        }
        auto code = expression(e, inputs);
        return "([&]{ char bugnaryByte = (" + code + "); return bugnaryLog.character(bugnaryByte, " +
               arguments(inputs) + "); }())";
    }

    std::string invoke(const CallExpr *call, Reads &reads) {
        auto loc = call->getExprLoc();
        auto *fn = call->getDirectCallee();
        if (auto *member = dyn_cast<CXXMemberCallExpr>(call)) {
            if (!fn || !sm.isWrittenInMainFile(fn->getLocation())) return vectorMethod(member, reads);
            if (!isa<CXXThisExpr>(member->getImplicitObjectArgument()->IgnoreParenImpCasts()))
                reject(loc, "method receiver");
        }
        if (!fn || fn->isMain() || !fn->hasBody() || !fn->getIdentifier() ||
            !sm.isWrittenInMainFile(fn->getLocation()) || fn->getNumParams() != call->getNumArgs())
            reject(loc, fn ? "function " + fn->getQualifiedNameAsString() + "()" : "indirect call");
        const auto id = std::to_string(++calls);
        const auto name = fn->getNameAsString();
        const auto object = "bugnaryCall" + id;
        const auto result = "bugnaryResult" + id;
        std::string code = "([&]{ ::trace::Runtime::Call " + object + "(bugnaryLog, " +
            std::to_string(line(loc)) + ", \"" + name + "\", " +
            std::to_string(call->getNumArgs()) + "); ";
        bool returns = !fn->getReturnType()->isVoidType();
        if (returns) code += "auto bugnaryAnswer = ";
        auto *method = dyn_cast<CXXMethodDecl>(fn);
        const char *receiver = !method ? "::" : method->isStatic() ? "Solution::" : "this->";
        code += receiver + name + "(" + object;
        for (unsigned i = 0; i < call->getNumArgs(); ++i) {
            auto type = fn->getParamDecl(i)->getType();
            auto *actual = call->getArg(i)->IgnoreParenImpCasts();
            auto position = std::to_string(i);
            if (!type->isReferenceType() && (vectorInt(type) || vectorMatrix(type))) {
                auto *source = unwrap(actual);
                if (auto *ctor = dyn_cast<CXXConstructExpr>(source); ctor && ctor->getNumArgs())
                    source = unwrap(ctor->getArg(0));
                auto *v = variable(source);
                code += ", " + object + ".copyVector(" + position + ", " + v->getNameAsString() +
                        ", " + ref(v) + ")";
                continue;
            }
            if (type->isReferenceType() && scalarType(type.getNonReferenceType()) &&
                (isa<DeclRefExpr>(actual) || subscript(actual) || isBack(actual))) {
                code += ", " + bindChar(actual, object, position);
                continue;
            }
            if (stringType(type) && (!type->isReferenceType() || !isa<DeclRefExpr>(actual))) {
                code += ", " + object + ".stringArgument(" + position + ", " + textExpression(actual) + ")";
                continue;
            }
            if (type->isReferenceType() && !scalarType(type.getNonReferenceType())) {
                code += ", " + bindVector(call->getArg(i), object, i);
                auto *arg = call->getArg(i)->IgnoreParenImpCasts();
                auto *param = fn->getDefinition()->getParamDecl(i);
                if (subscript(arg)) rowAliases.insert(param);
                else forwarded.emplace_back(variable(arg), param);
                continue;
            }
            Reads inputs;
            auto arg = expression(call->getArg(i), inputs);
            code += ", ([&]{ auto bugnaryArg = (" + arg + "); return " + object +
                    ".argument(" + std::to_string(i) + ", bugnaryArg, " + arguments(inputs) + "); }())";
        }
        code += "); ";
        if (returns) {
            reads.push_back(result);
            code += result + " = " + object + ".result; return bugnaryAnswer; ";
        }
        return code + "}())";
    }

    std::string solutionType(QualType type) {
        if (scalarType(type) || stringType(type)) return scalarName(type);
        if (!vectorInt(type) && !vectorMatrix(type)) return {};
        auto *record = cast<ClassTemplateSpecializationDecl>(type->getAsCXXRecordDecl());
        auto element = record->getTemplateArgs()[0].getAsType();
        if (ctx.hasSameUnqualifiedType(element, ctx.IntTy)) return "::trace::Integers";
        if (vectorMatrix(type) && solutionType(element) == "::trace::Integers") return "::trace::MatrixInts";
        return {};
    }

    std::string vectorReturn(const Expr *expr, Reads &reads) {
        auto *e = unwrap(expr);
        if (auto *ctor = dyn_cast<CXXConstructExpr>(e)) {
            if (!ctor->getNumArgs() || isa<CXXDefaultArgExpr>(ctor->getArg(0))) return "{}";
            if (ctor->getNumArgs() > 1 && !isa<CXXDefaultArgExpr>(ctor->getArg(1)))
                reject(e->getExprLoc(), "vector return constructor");
            return vectorReturn(ctor->getArg(0), reads);
        }
        if (auto *list = dyn_cast<InitListExpr>(e)) {
            std::string code = "{";
            for (auto *item : list->inits()) code += vectorReturn(item, reads) + ",";
            return code + "}";
        }
        if (isa<DeclRefExpr>(e) && (vectorInt(e->getType()) || vectorMatrix(e->getType()))) {
            auto *v = variable(e);
            auto saved = "bugnaryRead" + std::to_string(++snapshots);
            reads.push_back(saved);
            return "bugnaryLog.vectorResult(" + v->getNameAsString() + ", " + ref(v) + ", " + saved + ")";
        }
        return expression(e, reads);
    }

    void returnStatement(const ReturnStmt *ret) {
        auto *value = ret->getRetValue();
        Reads reads;
        if (function->isMain()) {
            if (value) collect(value, reads);
            return;
        }
        auto loc = ret->getBeginLoc();
        auto number = std::to_string(line(loc));
        std::string code;
        if (function->getReturnType()->isVoidType()) {
            if (value) code = expression(value, reads) + "; ";
            code = "{ " + code + "return bugnaryFrame.finish(" + number + "); }";
        } else {
            if (!value) reject(loc, "missing return value");
            auto result = function->getReturnType();
            bool vector = vectorInt(result) || vectorMatrix(result);
            auto arg = vector ? vectorReturn(value, reads) : "(" + expression(value, reads) + ")";
            code = "return ([&]{ " + solutionType(result) + " bugnaryValue = " + arg +
                   "; return bugnaryFrame.finish(" + number + ", bugnaryValue, " +
                   arguments(reads) + "); }())";
        }
        if (editor.ReplaceText(ret->getSourceRange(), code)) reject(loc, "return");
    }

    std::string choice(const ConditionalOperator *op, Reads &reads) {
        if (!scalarType(op->getType())) reject(op->getQuestionLoc(), "conditional result type");
        auto type = scalarName(op->getType());
        auto number = std::to_string(line(op->getQuestionLoc()));
        auto result = "bugnaryRead" + std::to_string(++snapshots);
        reads.push_back(result);
        Reads test;
        auto condition = expression(op->getCond(), test);
        auto label = source(op->getCond());
        std::replace(label.begin(), label.end(), '\n', ' ');
        std::replace(label.begin(), label.end(), '\r', ' ');
        std::ostringstream code;
        code << "([&]{ bool bugnaryTest = (" << condition << "); "
             << "::trace::Runtime::Scope bugnaryChoice(bugnaryLog, bugnaryLog.branch("
             << number << ", bugnaryLog.frame(), " << std::quoted(label)
             << ", bugnaryTest, " << arguments(test) << ")); if (bugnaryTest) ";
        // Keep both evaluation and dependency capture inside the chosen arm.
        for (auto *arm : {op->getTrueExpr(), op->getFalseExpr()}) {
            Reads inputs;
            auto value = expression(arm, inputs);
            code << "{ " << type << " bugnarySelected = (" << value
                 << "); return bugnaryLog.choice(" << number << ", bugnarySelected, "
                 << arguments(inputs) << ", " << result << "); } ";
        }
        return code.str() + "}())";
    }

    std::string sortCode(const CallExpr *call) {
        auto loc = call->getExprLoc();
        auto invalid = [&] { reject(loc, "std::sort() requires a whole int or long long vector and default or greater comparator"); };
        if (call->getNumArgs() < 2 || call->getNumArgs() > 3 ||
            !sm.isInSystemHeader(call->getDirectCallee()->getLocation())) invalid();
        auto endpoint = [&](unsigned i, std::string &method) -> const VarDecl * {
            auto *arg = dyn_cast<CallExpr>(unwrap(call->getArg(i)));
            auto *fn = arg ? arg->getDirectCallee() : nullptr;
            if (!fn || !sm.isInSystemHeader(fn->getLocation())) invalid();
            method = fn->getNameAsString();
            const Expr *base = nullptr;
            if (auto *member = dyn_cast<CXXMemberCallExpr>(arg); member && !arg->getNumArgs())
                base = member->getImplicitObjectArgument();
            else if (fn->isInStdNamespace() && arg->getNumArgs() == 1)
                base = arg->getArg(0);
            if (!base || !vectorInt(base->getType())) invalid();
            return variable(base);
        };
        std::string start, end;
        auto *v = endpoint(0, start);
        bool reverse = start == "rbegin";
        if (endpoint(1, end) != v || !sequences.count(v) ||
            !(reverse ? end == "rend" : start == "begin" && end == "end")) invalid();
        if (call->getNumArgs() == 3) {
            auto *cmp = call->getArg(2)->IgnoreParenImpCasts();
            auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(cmp->getType()->getAsCXXRecordDecl());
            if (reverse || !record || !record->isInStdNamespace() || record->getName() != "greater" ||
                !isa<CXXTemporaryObjectExpr, CXXFunctionalCastExpr, InitListExpr>(cmp) ||
                cmp->HasSideEffects(ctx)) invalid();
            auto type = record->getTemplateArgs()[0].getAsType();
            auto *vec = cast<ClassTemplateSpecializationDecl>(v->getType().getNonReferenceType()->getAsCXXRecordDecl());
            if (!type->isVoidType() && !ctx.hasSameType(type, vec->getTemplateArgs()[0].getAsType())) invalid();
        }
        sorted.emplace(v, loc);
        return "bugnaryLog.sortVector(" + std::to_string(line(loc)) + ", " + ref(v) + ", " +
               v->getNameAsString() + (reverse || call->getNumArgs() == 3 ? ", true" : ", false") +
               ", [&]{ " + source(call) + "; })";
    }

    std::string swapCode(const CallExpr *call) {
        auto loc = call->getExprLoc();
        std::string pins;
        auto place = [&](const Expr *arg, std::string suffix) {
            auto *e = arg->IgnoreParenImpCasts();
            if (!integer(e->getType())) reject(loc, "swap operand");
            std::string slot, identity;
            Reads inputs;
            if (subscript(e) || isBack(e)) {
                auto *base = e;
                while (subscript(base)) base = part(base, 0);
                auto *v = isBack(e) ? vectorObject(cast<CXXMemberCallExpr>(e)) : variable(base);
                pins += "::trace::Runtime::Pin bugnaryPin" + suffix + "(bugnaryLog, &" +
                        v->getNameAsString() + "); ";
                access(e, inputs, true, false, false, &slot, &identity);
            } else {
                auto *v = variable(e);
                slot = v->getNameAsString();
                identity = ref(v);
            }
            return "([&]{ auto &bugnaryItem = " + slot +
                   "; return bugnaryLog.place(bugnaryItem, " + identity + ", " +
                   arguments(inputs) + "); }())";
        };
        auto left = place(call->getArg(0), "A");
        auto right = place(call->getArg(1), "B");
        return "([&]{ " + pins + "bugnaryLog.exchange(" + std::to_string(line(loc)) +
               ", " + left + ", " + right + "); }())";
    }

    // Generate the entire expression once. Replacing nested operators separately
    // would overlap edits and could evaluate a checked array read twice.
    std::string expression(const Expr *expr, Reads &reads) {
        auto *e = expr->IgnoreParenImpCasts();
        if (auto *clean = dyn_cast<ExprWithCleanups>(e)) return expression(clean->getSubExpr(), reads);
        if (auto *tmp = dyn_cast<MaterializeTemporaryExpr>(e)) return expression(tmp->getSubExpr(), reads);
        if (auto *tmp = dyn_cast<CXXBindTemporaryExpr>(e)) return expression(tmp->getSubExpr(), reads);
        auto loc = e->getExprLoc();
        if (loc.isMacroID()) {
            auto start = sm.getExpansionLoc(loc);
            auto token = CharSourceRange::getTokenRange(start, start);
            auto name = Lexer::getSourceText(token, sm, ctx.getLangOpts());
            if (name == "LLONG_MIN" || name == "LLONG_MAX" ||
                name == "INT_MIN" || name == "INT_MAX") return name.str();
            reject(loc, "macro");
        }
        if (subscript(e)) return access(e, reads, false, false);
        if (stringType(e->getType())) {
            auto saved = "bugnaryRead" + std::to_string(++snapshots);
            reads.push_back(saved);
            return "bugnaryLog.materialize(" + textExpression(e) + ", " + saved + ")";
        }
        if (auto *op = dyn_cast<CXXOperatorCallExpr>(e); op && op->getNumArgs() == 2 &&
            (stringType(op->getArg(0)->getType()) || stringType(op->getArg(1)->getType()))) {
            auto kind = op->getOperator();
            if (kind != OO_EqualEqual && kind != OO_ExclaimEqual && kind != OO_Less && kind != OO_Greater)
                reject(loc, "string operator");
            auto left = expression(op->getArg(0), reads);
            auto right = expression(op->getArg(1), reads);
            return "(" + left + " " + getOperatorSpelling(kind) + " " + right + ")";
        }
        if (isa<StringLiteral>(e)) return source(e);
        if (auto *cast = dyn_cast<ExplicitCastExpr>(e); cast &&
            (character(e->getType()) || integer(e->getType())) && cast->getSubExpr()->getType()->isIntegerType())
            return "static_cast<" + scalarName(e->getType()) + ">(" + expression(cast->getSubExpr(), reads) + ")";
        if (auto *call = dyn_cast<CallExpr>(e)) {
            auto *fn = call->getDirectCallee();
            auto name = fn ? fn->getNameAsString() : "";
            if (fn && fn->isInStdNamespace() && (name == "min" || name == "max") &&
                call->getNumArgs() == 2 && integer(e->getType())) {
                auto left = expression(call->getArg(0), reads);
                auto right = expression(call->getArg(1), reads);
                return "::std::" + name + "<" + scalarName(e->getType()) + ">(" + left + ", " + right + ")";
            }
            if (fn && name == "abs" && (fn->isInStdNamespace() || sm.isInSystemHeader(fn->getLocation())) &&
                call->getNumArgs() == 1 && integer(e->getType())) {
                return "bugnaryLog.absolute<" + scalarName(e->getType()) + ">(" +
                       std::to_string(line(loc)) + ", " + expression(call->getArg(0), reads) + ")";
            }
            return invoke(call, reads);
        }
        if (isa<IntegerLiteral, CharacterLiteral, CXXBoolLiteralExpr>(e)) return source(e);
        if (isa<DeclRefExpr>(e)) {
            auto *v = variable(e);
            if (rangeRefs.count(v) || character(e->getType())) {
                auto saved = "bugnaryRead" + std::to_string(++snapshots);
                reads.push_back(saved);
                return "bugnaryLog.recordRead(" + scalar(v, loc) + ", " +
                       ref(v) + ", " + std::to_string(line(loc)) + ", " + saved + ")";
            }
            reads.push_back(ref(v));
            return scalar(v, loc);
        }
        if (auto *u = dyn_cast<UnaryOperator>(e)) {
            if (u->getOpcode() == UO_LNot) return "(!(" + expression(u->getSubExpr(), reads) + "))";
            if (u->getOpcode() != UO_Plus && u->getOpcode() != UO_Minus)
                reject(loc, "unary " + u->getOpcodeStr(u->getOpcode()).str());
            auto arg = expression(u->getSubExpr(), reads);
            return u->getOpcode() == UO_Minus ? checkedOp(loc, "-", "0", arg) : "(+(" + arg + "))";
        }
        if (auto *op = dyn_cast<BinaryOperator>(e)) {
            if (op->isLogicalOp()) {
                // A skipped argument may include a call or an uncomputed index.
                // Do not even construct its references on the skipped path.
                auto flag = "bugnaryTaken" + std::to_string(++logical);
                auto left = expression(op->getLHS(), reads);
                Reads rightReads;
                auto right = expression(op->getRHS(), rightReads);
                for (const auto &r : rightReads)
                    reads.push_back("(" + flag + " ? ::trace::Ref" +
                        (r.front() == '{' ? r : "(" + r + ")") + " : ::trace::Ref{})");
                return "(" + flag + " = false, (" + left + ") " + op->getOpcodeStr().str() +
                       " (" + flag + " = true, (" + right + ")))";
            }
            if (op->isComparisonOp()) {
                auto left = expression(op->getLHS(), reads);
                auto right = expression(op->getRHS(), reads);
                return "(" + left + " " + op->getOpcodeStr().str() + " " + right + ")";
            }
            if (!op->isAdditiveOp() && !op->isMultiplicativeOp())
                reject(loc, "operator " + op->getOpcodeStr().str());
            auto left = expression(op->getLHS(), reads);
            auto right = expression(op->getRHS(), reads);
            return checkedOp(loc, op->getOpcodeStr().str(), left, right);
        }
        if (auto *op = dyn_cast<ConditionalOperator>(e)) return choice(op, reads);
        reject(loc, e->getStmtClassName());
    }

    void collect(const Expr *expr, Reads &reads) {
        auto *e = expr->IgnoreParenImpCasts();
        if (auto *list = dyn_cast<InitListExpr>(e)) {
            for (auto *item : list->inits()) collect(item, reads);
            return;
        }
        auto code = expression(e, reads);
        if (e->getExprLoc().isMacroID()) return; // An allowed limit constant stays in place.
        if (code != source(e) && editor.ReplaceText(sm.getExpansionRange(e->getSourceRange()), code))
            reject(e->getExprLoc(), "expression rewrite");
    }

    std::string ref(const VarDecl *v, std::string index = "", std::string column = "") {
        if (v->isFileVarDecl())
            return "{1, " + std::to_string(ids.at(v)) + ", \"" + v->getNameAsString() + "\"}";
        if (rangeRefs.count(v)) return rangeRefs.at(v);
        if (auto *p = dyn_cast<ParmVarDecl>(v); p && p->getType()->isReferenceType()) {
            auto owner = "bugnaryCaller.alias(" + std::to_string(p->getFunctionScopeIndex()) + ")";
            if (index.empty()) return owner;
            return owner + ".element(" + index + (column.empty() ? "" : ", " + column) + ")";
        }
        return "{bugnaryLog.frame(), " + std::to_string(ids.at(v)) + ", \"" + v->getNameAsString() + "\"" +
               (index.empty() ? "" : ", " + index) + (column.empty() ? "" : ", " + column) + "}";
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
                    const std::string &index = "", const std::string &column = "") {
        initialized.insert(v);
        return "\n    bugnaryLog.write(" + std::to_string(line(loc)) + ", " + ref(v, index, column) +
               ", " + v->getNameAsString() + (index.empty() ? "" : "[" + index + "]") +
               (column.empty() ? "" : "[" + column + "]") +
               ", " + arguments(reads) + ");";
    }

    static bool subscript(const Expr *e) {
        auto *op = dyn_cast<CXXOperatorCallExpr>(e);
        return isa<ArraySubscriptExpr>(e) || (op && op->getOperator() == OO_Subscript);
    }

    static const Expr *part(const Expr *e, unsigned n) {
        if (auto *array = dyn_cast<ArraySubscriptExpr>(e))
            return (n ? array->getIdx() : array->getBase())->IgnoreParenImpCasts();
        return cast<CXXOperatorCallExpr>(e)->getArg(n)->IgnoreParenImpCasts();
    }

    std::string indexCode(const Expr *idx, Reads &reads) {
        if ((!integer(idx->getType()) &&
             !ctx.hasSameUnqualifiedType(idx->getType(), ctx.getSizeType())) ||
            idx->getBeginLoc().isMacroID() || idx->getEndLoc().isMacroID())
            reject(idx->getExprLoc(), "non-int or macro index");
        auto code = expression(idx, reads);
        return !ctx.hasSameUnqualifiedType(idx->getType(), ctx.IntTy)
            ? "bugnaryLog.narrowIndex(" + code + ")" : code;
    }

    // Keep the RHS before the LHS. Finish checking the row before evaluating
    // the column, even with overloaded vector subscripts.
    std::string access(const Expr *e, Reads &reads, bool store, bool update,
                       bool condition = false, std::string *inputSlot = nullptr,
                       std::string *location = nullptr) {
        auto *back = isBack(e) ? cast<CXXMemberCallExpr>(e) : nullptr;
        auto *base = back ? nullptr : part(e, 0);
        const bool matrix = !back && subscript(base);
        auto *v = back ? vectorObject(back) : variable(matrix ? part(base, 0) : base);
        if (!sequences.count(v) || matrix != bool(matrices.count(v))) reject(e->getExprLoc(), "subscript rank");
        if (pendingSequences.count(v)) reject(e->getExprLoc(), "same-declaration array access");
        const std::string method = update ? "update" : store ? "slot" : "read";
        std::string snapshot;
        if (!store || update) snapshot = "bugnaryRead" + std::to_string(++snapshots);
        const std::string tail = ", " + std::to_string(line(e->getExprLoc())) +
                                 (snapshot.empty() ? ", false" : ", " + snapshot) + ")";
        std::string saved = "bugnaryIndex" + std::to_string(++indices);
        std::string column, code;
        if (matrix) {
            column = "bugnaryIndex" + std::to_string(++indices);
            auto rowCode = indexCode(part(base, 1), reads);
            auto colCode = indexCode(part(e, 1), reads);
            code = "([&]() -> decltype(auto) { " + saved + " = (" + rowCode +
                   "); auto &bugnaryRow = bugnaryLog.row(" + v->getNameAsString() + ", " + saved +
                   ", " + ref(v) + ", " + std::to_string(line(base->getExprLoc())) + "); " +
                   column + " = (" + colCode + "); return bugnaryLog." + method +
                   "(bugnaryRow, " + column + ", " + ref(v, saved, column) + tail + "; }())";
        } else {
            std::string index;
            if (back) {
                auto size = "bugnaryRead" + std::to_string(++snapshots);
                reads.push_back(size);
                index = "bugnaryLog.lastIndex(" + v->getNameAsString() + ", " + ref(v) +
                        ", " + std::to_string(line(e->getExprLoc())) + ", " + size + ")";
            } else if (auto *op = dyn_cast<UnaryOperator>(part(e, 1));
                       stringType(v->getType()) && op && op->isIncrementDecrementOp() &&
                       ctx.hasSameUnqualifiedType(op->getType(), ctx.IntTy)) {
                auto *counter = variable(op->getSubExpr());
                auto savedIndex = "bugnaryRead" + std::to_string(++snapshots);
                reads.push_back(savedIndex);
                index = "bugnaryLog.change(" + std::to_string(line(op->getExprLoc())) + ", " +
                        ref(counter) + ", " + counter->getNameAsString() +
                        (op->isIncrementOp() ? ", 1" : ", -1") +
                        (op->isPostfix() ? ", true, &" : ", false, &") + savedIndex + ")";
            } else index = indexCode(part(e, 1), reads);
            code = "bugnaryLog." + method + "(" + v->getNameAsString() +
                   ", (" + saved + " = (" + index + ")), " + ref(v) + tail;
        }
        if (location) *location = ref(v, saved, column);
        if (inputSlot) *inputSlot = code;
        else if (store && editor.ReplaceText(e->getSourceRange(), code))
            reject(e->getExprLoc(), "subscript rewrite");
        if (!snapshot.empty()) reads.push_back(snapshot);
        if (condition) {
            // Access first, then use the saved index. A skipped operand does neither.
            return "([&]{ auto bugnaryValue = " + code +
                   "; return bugnaryLog.observe(bugnaryValue, " + arguments(reads) + "); }())";
        }
        return store ? log(v, e->getExprLoc(), reads, saved, column) : code;
    }

    bool vectorInt(QualType type) {
        auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(type->getAsCXXRecordDecl());
        return record && record->isInStdNamespace() && record->getName() == "vector" &&
               integer(record->getTemplateArgs()[0].getAsType());
    }

    bool vectorMatrix(QualType type) {
        auto *record = dyn_cast_or_null<ClassTemplateSpecializationDecl>(type->getAsCXXRecordDecl());
        return record && record->isInStdNamespace() && record->getName() == "vector" &&
               vectorInt(record->getTemplateArgs()[0].getAsType());
    }

    static const Expr *unwrap(const Expr *e) {
        while (e) {
            e = e->IgnoreParenImpCasts();
            if (auto *clean = dyn_cast<ExprWithCleanups>(e)) e = clean->getSubExpr();
            else if (auto *tmp = dyn_cast<MaterializeTemporaryExpr>(e)) e = tmp->getSubExpr();
            else if (auto *bind = dyn_cast<CXXBindTemporaryExpr>(e)) e = bind->getSubExpr();
            else if (auto *il = dyn_cast<CXXStdInitializerListExpr>(e)) e = il->getSubExpr();
            else if (auto *cast = dyn_cast<CXXFunctionalCastExpr>(e)) e = cast->getSubExpr();
            else break;
        }
        return e;
    }

    std::string matrix(const VarDecl *v) {
        auto loc = v->getLocation();
        auto *init = unwrap(v->getInit());
        auto *list = dyn_cast_or_null<InitListExpr>(init);
        std::string width = "0", cells;
        Reads fill;
        if (auto *outer = dyn_cast_or_null<CXXConstructExpr>(init)) {
            if (outer->isStdInitListInitialization()) {
                list = dyn_cast<InitListExpr>(unwrap(outer->getArg(0)));
                if (!list) reject(loc, "matrix initializer");
            } else if (outer->getNumArgs()) {
                collect(outer->getArg(0), fill);
                if (outer->getNumArgs() > 1 && !isa<CXXDefaultArgExpr>(outer->getArg(1))) {
                    auto *row = dyn_cast<CXXConstructExpr>(unwrap(outer->getArg(1)));
                    if (!row || row->isStdInitListInitialization()) reject(loc, "matrix row constructor");
                    if (row->getNumArgs()) {
                        // Retain the requested width even if the outer vector is empty.
                        auto *cols = row->getArg(0)->IgnoreParenImpCasts();
                        width = "bugnaryIndex" + std::to_string(++indices);
                        auto capture = "(" + width + " = (" + indexCode(cols, fill) + "))";
                        if (editor.ReplaceText(cols->getSourceRange(), capture)) reject(loc, "matrix width");
                        if (row->getNumArgs() > 1 && !isa<CXXDefaultArgExpr>(row->getArg(1)))
                            collect(unwrap(row->getArg(1)), fill);
                    }
                }
            }
        } else if (init && !list) {
            reject(loc, "matrix initializer");
        }

        if (list) {
            unsigned r = 0, columns = 0;
            for (auto *item : list->inits()) {
                auto *row = unwrap(item);
                if (auto *ctor = dyn_cast<CXXConstructExpr>(row)) {
                    if (ctor->isStdInitListInitialization()) row = unwrap(ctor->getArg(0));
                    else if (ctor->getNumArgs()) reject(item->getBeginLoc(), "matrix row initializer");
                    else row = nullptr;
                }
                auto *values = dyn_cast_or_null<InitListExpr>(row);
                if (row && !values) reject(loc, "matrix row initializer");
                unsigned count = values ? values->getNumInits() : 0;
                if (r && vectorMatrix(v->getType()) && count != columns)
                    reject(item->getBeginLoc(), "ragged matrix");
                columns = count;
                for (unsigned c = 0; c < count; ++c) {
                    auto *value = values->getInit(c);
                    Reads reads;
                    collect(value, reads);
                    cells += "{" + std::to_string(r) + ", " + std::to_string(c) + ", " +
                             std::to_string(line(value->getBeginLoc())) + ", " + arguments(reads) + "},";
                }
                ++r;
            }
        }
        matrices.insert(v);
        sequences.insert(v);
        return "\n    bugnaryLog.matrix(" + std::to_string(line(loc)) + ", " + ref(v) + ", " +
               v->getNameAsString() + (init ? ", true, " : ", false, ") + width + ", " +
               arguments(fill) + ", {" + cells + "});";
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
                // Publish each input before the next index can read it.
                std::string slot, record;
                if (subscript(arg) || isBack(arg)) {
                    Reads reads;
                    record = access(arg, reads, true, false, false, &slot);
                } else {
                    auto *v = variable(arg);
                    slot = v->getNameAsString();
                    if (stringType(v->getType())) {
                        auto lineNo = std::to_string(line(arg->getExprLoc()));
                        text += "bugnaryLog.checkMutation(" + lineNo + ", " + ref(v) + ", " + slot +
                                "); ::std::cin >> " + slot + "; bugnaryLog.makeText(" + lineNo +
                                ", " + ref(v) + ", bugnaryLog.piece(" + slot + ")); ";
                        return;
                    }
                    record = log(v, arg->getExprLoc(), {});
                }
                text += "::std::cin >> " + slot + ";" + record + "\n    ";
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
        auto range = sm.getExpansionRange(expr->getSourceRange());
        auto text = Lexer::getSourceText(range, sm, ctx.getLangOpts());
        if (text.empty()) reject(expr->getExprLoc(), "expression range");
        return text.str();
    }

    // Keep the original operator tree, especially the native short-circuit
    // operators. Only evaluated leaves contribute dependencies to this check.
    std::string predicate(const Expr *expr) {
        auto *e = expr->IgnoreParenImpCasts();
        if (auto *clean = dyn_cast<ExprWithCleanups>(e)) return predicate(clean->getSubExpr());
        auto loc = e->getExprLoc();
        if (loc.isMacroID()) {
            Reads reads;
            return expression(e, reads);
        }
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
        if (isa<DeclRefExpr, CallExpr, ConditionalOperator>(e)) {
            auto code = expression(e, reads);
            return "([&]{ auto bugnaryValue = " + code +
                   "; return bugnaryLog.observe(bugnaryValue, " + arguments(reads) + "); }())";
        }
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
        if (auto *f = dyn_cast<CXXForRangeStmt>(s)) return endToken(f->getBody());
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

    static bool alwaysReturns(const Stmt *s) {
        if (!s) return false;
        if (auto *block = dyn_cast<CompoundStmt>(s))
            return !block->body_empty() && alwaysReturns(block->body_back());
        if (auto *branch = dyn_cast<IfStmt>(s))
            return alwaysReturns(branch->getThen()) && alwaysReturns(branch->getElse());
        return isa<ReturnStmt>(s);
    }

    void selection(const IfStmt *s, bool inBlock = false) {
        if (s->getInit() || s->getConditionVariable() || s->isConstexpr())
            reject(s->getIfLoc(), "if initializer or constexpr");
        auto id = check(s->getCond(), s->getIfLoc());
        auto before = initialized;
        controlled(s->getThen(), s->getRParenLoc(), id);
        auto yes = initialized;
        initialized = before;
        if (s->getElse()) controlled(s->getElse(), s->getElseLoc(), id);
        // After a guard clause only the non-returning arm can reach the
        // remaining statements. Keep that condition active until block exit.
        if (inBlock && alwaysReturns(s->getThen()) != alwaysReturns(s->getElse()))
            after(endToken(s), " ::trace::Runtime::Scope bugnaryAfter" + id +
                  "(bugnaryLog, " + id + "); ");
        // Only variables initialized along both paths are safe after the if.
        for (auto it = initialized.begin(); it != initialized.end();)
            if (!yes.count(*it)) it = initialized.erase(it);
            else ++it;
    }

    void increment(const UnaryOperator *op, const std::string &id = "") {
        if (!op->isIncrementDecrementOp()) reject(op->getExprLoc(), "unary statement");
        auto *operand = op->getSubExpr()->IgnoreParenImpCasts();
        if (id.empty() && (subscript(operand) || isBack(operand))) {
            Reads reads;
            std::string slot;
            auto record = access(operand, reads, true, true, false, &slot);
            if (editor.ReplaceText(op->getSourceRange(), slot + (op->isIncrementOp() ? " += 1" : " -= 1")))
                reject(op->getExprLoc(), "indexed increment");
            append(op, record);
            return;
        }
        if (subscript(operand))
            reject(op->getExprLoc(), op->isIncrementOp() ? "indexed ++" : "indexed --");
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

    void rangeLoop(const CXXForRangeStmt *s) {
        auto *base = s->getRangeInit()->IgnoreParenImpCasts();
        bool text = stringType(base->getType());
        if (s->getInit() || !isa<DeclRefExpr>(base) || (!vectorInt(base->getType()) && !text))
            reject(s->getForLoc(), "range-based for");
        auto *owner = variable(base);
        auto *v = s->getLoopVariable();
        auto type = v->getType();
        auto item = type.getNonReferenceType();
        if (!v->getIdentifier() || v->getName().starts_with("bugnary") ||
            !(integer(item) || (text && character(item))) || item.isVolatileQualified() || type->isRValueReferenceType())
            reject(s->getForLoc(), "range variable");
        auto number = std::to_string(line(s->getForLoc()));
        auto id = std::to_string(++checks);
        auto step = "bugnaryStep" + id;
        auto range = "bugnaryRange" + id;
        auto origin = "bugnaryOrigin" + id;
        auto pos = "bugnaryPosition" + id;
        auto cell = origin + ".element(" + pos + ")";
        auto name = v->getNameAsString();
        ids.emplace(v, ids.size() + 1);
        auto before = initialized;
        initialized.insert(v);
        std::string code = "{ auto &" + range + " = " + owner->getNameAsString() +
            "; ::trace::Ref " + origin + " = " + ref(owner) +
            "; ::trace::Runtime::Pin bugnaryPin(bugnaryLog, &" + range + "); for (int " +
            pos + " = 0; bugnaryLog.rangeTest(" + number + ", " + origin + ", " +
            step + ", " + pos + ", " + range + ".size()); ++" + pos +
            ") { ::trace::Runtime::Scope bugnaryScope(bugnaryLog, " + step + "); ";
        if (item.isConstQualified()) code += "const ";
        code += scalarName(item) + (type->isReferenceType() ? " &" : " ") +
                name + " = " + range + "[" + pos + "]; ";
        if (type->isReferenceType()) {
            auto *vector = cast<ClassTemplateSpecializationDecl>(base->getType()->getAsCXXRecordDecl());
            if (!ctx.hasSameUnqualifiedType(item, vector->getTemplateArgs()[0].getAsType()))
                reject(s->getForLoc(), "converted range reference");
            rangeRefs.emplace(v, cell);
        } else {
            code += log(v, v->getLocation(), {cell}) +
                    " ::trace::Runtime::Lifetime bugnaryLife{bugnaryLog, " + number + ", " + ref(v) + "}; ";
        }
        if (editor.ReplaceText(SourceRange(s->getForLoc(), s->getRParenLoc()), code))
            reject(s->getForLoc(), "range header");
        statement(s->getBody());
        after(endToken(s), " } }");
        initialized = before;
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
            auto *e = unwrap(inc);
            if (auto *op = dyn_cast<UnaryOperator>(e)) increment(op, id);
            else if (auto *assign = dyn_cast<CompoundAssignOperator>(e)) {
                auto *v = variable(assign->getLHS());
                if ((assign->getOpcode() != BO_AddAssign && assign->getOpcode() != BO_SubAssign) ||
                    !integer(v->getType().getNonReferenceType())) reject(e->getExprLoc(), "for increment");
                Reads reads{ref(v)};
                auto rhs = expression(assign->getRHS(), reads);
                auto loc = assign->getOperatorLoc();
                auto text = "([&]{ ::trace::Runtime::Scope bugnaryUpdate(bugnaryLog, " + id +
                    "); bugnaryLog.update(" + v->getNameAsString() + ", " + ref(v) + ", " +
                    std::to_string(line(loc)) + ") " + assign->getOpcodeStr().str() +
                    " (" + rhs + "); " + log(v, loc, reads) + " }())";
                if (editor.ReplaceText(inc->getSourceRange(), text)) reject(loc, "for increment");
            } else reject(inc->getExprLoc(), "for increment");
        }
        auto before = initialized;
        controlled(s->getBody(), s->getRParenLoc(), id);
        initialized = before;
        if (s->getInit()) after(endToken(s), "\n    }");
    }

    void textDeclaration(const DeclStmt *ds, bool outer) {
        std::string code;
        for (auto *decl : ds->decls()) {
            auto *v = dyn_cast<VarDecl>(decl);
            if (!v || !v->hasLocalStorage() || v->hasAttrs() || !v->getIdentifier() ||
                v->getName().starts_with("bugnary")) reject(decl->getLocation(), "text declaration");
            auto type = v->getType();
            auto base = type.getNonReferenceType();
            if (base.isVolatileQualified() || type->isRValueReferenceType() ||
                (!stringType(base) && !character(base))) reject(v->getLocation(), "text declaration");
            auto id = std::to_string(ids.emplace(v, ids.size() + 1).first->second);
            auto lineNo = std::to_string(line(v->getLocation()));
            auto name = v->getNameAsString();
            auto *init = v->getInit();
            std::string prefix = base.isConstQualified() ? "const " : "";
            prefix += scalarName(base);
            if (type->isReferenceType()) {
                auto *arg = init->IgnoreParenImpCasts();
                std::string slot, identity;
                if (subscript(arg) || isBack(arg)) {
                    Reads inputs;
                    access(arg, inputs, true, false, false, &slot, &identity);
                    auto *owner = isBack(arg) ? vectorObject(cast<CXXMemberCallExpr>(arg)) : variable(part(arg, 0));
                    code += "::trace::Runtime::Pin bugnaryHold" + id + "(bugnaryLog, &" +
                            owner->getNameAsString() + "); ";
                    identity = "bugnaryLog.selected(" + identity + ", " + arguments(inputs) + ")";
                } else if (isa<DeclRefExpr>(arg)) {
                    auto *owner = variable(arg);
                    slot = owner->getNameAsString();
                    identity = ref(owner);
                }
                if (!slot.empty()) {
                    code += prefix + " &" + name + " = " + slot + "; ::trace::Ref bugnaryAlias" + id +
                            " = " + identity + "; ";
                    rangeRefs.emplace(v, "bugnaryAlias" + id);
                    if (stringType(base)) sequences.insert(v);
                    continue;
                }
                if (!base.isConstQualified()) reject(v->getLocation(), "text reference");
            }
            if (stringType(base)) {
                auto text = init ? textExpression(init) : "::trace::Runtime::Text{}";
                code += prefix + " " + name + " = bugnaryLog.makeText(" + lineNo + ", " +
                        ref(v) + ", " + text + "); ";
                sequences.insert(v);
            } else {
                Reads reads;
                if (!init) reject(v->getLocation(), "mixed char declaration");
                code += prefix + " " + name + " = " + expression(init, reads) + "; ";
                code += log(v, v->getLocation(), reads);
            }
            if (!outer) code += "::trace::Runtime::Lifetime bugnaryLife" + id + "{bugnaryLog, " +
                                lineNo + ", " + ref(v) + "}; ";
        }
        if (editor.ReplaceText(ds->getSourceRange(), code)) reject(ds->getBeginLoc(), "text declaration");
    }

    void validateAlias(const TypedefNameDecl *alias) {
        auto type = alias->getUnderlyingType();
        if (alias->getName().starts_with("bugnary") || type->isReferenceType() ||
            !(scalarType(type) || stringType(type) || vectorInt(type) || vectorMatrix(type)))
            reject(alias->getLocation(), "type alias " + typeName(type));
    }

    // Keep the actual stream setup in place. Only literal arguments and the
    // standard cin receiver are inert with respect to traced program state.
    bool streamSetup(const CallExpr *call) {
        auto *fn = call->getDirectCallee();
        if (!fn || !sm.isInSystemHeader(fn->getLocation()) || call->getNumArgs() != 1) return false;
        auto *arg = call->getArg(0)->IgnoreParenImpCasts();
        if (fn->getQualifiedNameAsString() == "std::ios_base::sync_with_stdio" &&
            isa<DeclRefExpr>(call->getCallee()->IgnoreParenImpCasts()))
            return isa<CXXBoolLiteralExpr, IntegerLiteral>(arg);
        auto *method = dyn_cast<CXXMemberCallExpr>(call);
        if (!method || fn->getNameAsString() != "tie") return false;
        auto *object = dyn_cast<DeclRefExpr>(method->getImplicitObjectArgument()->IgnoreParenImpCasts());
        return object && object->getDecl()->getQualifiedNameAsString() == "std::cin" &&
               (isa<CXXNullPtrLiteralExpr, GNUNullExpr>(arg) ||
                (isa<IntegerLiteral>(arg) && cast<IntegerLiteral>(arg)->getValue().isZero()));
    }

    // Initializers run before main. Capture their existing values and only
    // accept expressions for which every referenced constant is always read.
    void constantReads(const Expr *expr, Reads &reads) {
        auto *e = expr->IgnoreParenImpCasts();
        if (isa<IntegerLiteral, FloatingLiteral, CharacterLiteral, CXXBoolLiteralExpr>(e)) return;
        if (isa<DeclRefExpr>(e)) {
            reads.push_back(ref(variable(e)));
            return;
        }
        if (auto *op = dyn_cast<UnaryOperator>(e); op &&
            (op->getOpcode() == UO_Minus || op->getOpcode() == UO_Plus))
            return constantReads(op->getSubExpr(), reads);
        if (auto *op = dyn_cast<BinaryOperator>(e); op && (op->isAdditiveOp() || op->isMultiplicativeOp())) {
            constantReads(op->getLHS(), reads);
            return constantReads(op->getRHS(), reads);
        }
        reject(e->getExprLoc(), "global initializer");
    }

    void statement(const Stmt *stmt, bool outer = false) {
        if (auto *clean = dyn_cast<ExprWithCleanups>(stmt)) return statement(clean->getSubExpr());
        auto loc = stmt->getBeginLoc();
        if (loc.isMacroID() || stmt->getEndLoc().isMacroID()) reject(loc, "macro");
        if (auto *block = dyn_cast<CompoundStmt>(stmt)) {
            for (auto *child : block->body()) {
                if (auto *branch = dyn_cast<IfStmt>(child)) selection(branch, true);
                else statement(child, block == function->getBody());
            }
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
            if (auto *first = dyn_cast<VarDecl>(*ds->decl_begin()); first &&
                (stringType(first->getType()) || (first->getType()->isReferenceType() &&
                 character(first->getType().getNonReferenceType()))))
                return textDeclaration(ds, outer);
            std::string text;
            const VarDecl *previous = nullptr;
            for (auto *decl : ds->decls()) {
                if (auto *alias = dyn_cast<TypedefNameDecl>(decl)) {
                    validateAlias(alias);
                    continue;
                }
                auto *v = dyn_cast<VarDecl>(decl);

                if (v && v->getType()->isPointerType()) reject(v->getLocation(), "pointer");
                if (v && v->isStaticLocal()) reject(v->getLocation(), "static local");
                if (!v || !v->hasLocalStorage() || v->hasAttrs() || !v->getIdentifier() ||
                    v->getType().isVolatileQualified() ||
                    v->getName().starts_with("bugnary"))
                    reject(decl->getLocation(), "declaration");
                ids.emplace(v, ids.size() + 1);
                // In "int n = 2, x = f(n)" publish n before f captures it.
                if (previous && scalarType(previous->getType()) && scalarType(v->getType())) {
                    auto comma = Lexer::findNextToken(previous->getEndLoc(), sm, ctx.getLangOpts());
                    std::string type = v->getType().isConstQualified() ? "const " : "";
                    type += scalarName(v->getType()) + " ";
                    if (!comma || !comma->is(tok::comma) ||
                        editor.ReplaceText(comma->getLocation(), 1, ";" + text + "\n    " + type))
                        reject(v->getLocation(), "multiple declaration");
                    text.clear();
                }
                previous = v;
                if (auto *arr = ctx.getAsConstantArrayType(v->getType())) {
                    if (auto *row = ctx.getAsConstantArrayType(arr->getElementType())) {
                        if (!ctx.hasSameType(row->getElementType(), ctx.IntTy))
                            reject(v->getLocation(), "matrix element type or rank");
                        text += matrix(v);
                    } else if (ctx.hasSameType(arr->getElementType(), ctx.IntTy)) {
                        text += sequence(v);
                    } else reject(v->getLocation(), "array element type " + typeName(arr->getElementType()));
                } else if (v->getType()->isVariableArrayType()) {
                    reject(v->getLocation(), "variable-length array");
                } else if (vectorMatrix(v->getType())) {
                    text += matrix(v);
                } else if (vectorInt(v->getType())) {
                    text += sequence(v);
                } else if (!scalarType(v->getType())) {
                    reject(v->getLocation(), typeName(v->getType()) + " declaration");
                } else if (v->hasInit()) {
                    Reads reads;
                    collect(v->getInit(), reads);
                    text += log(v, v->getLocation(), reads);
                } else {
                    text += "\n    bugnaryLog.declare(" + std::to_string(line(v->getLocation())) +
                            ", " + ref(v) + ");";
                }
                if (!function->isMain()) {
                    stackBytes += ctx.getTypeSizeInChars(v->getType()).getQuantity();
                    if (stackBytes > 16384) reject(v->getLocation(), "function local storage");
                }
                if (!outer)
                    text += "\n    ::trace::Runtime::Lifetime bugnaryLife" + std::to_string(ids.at(v)) +
                            "{bugnaryLog, " + std::to_string(line(v->getLocation())) + ", " + ref(v) + "};";
                if (sequences.count(v)) pendingSequences.insert(v);
            }
            append(stmt, text);
            pendingSequences.clear();
        } else if (auto *op = dyn_cast<BinaryOperator>(stmt)) {
            auto *lhs = op->getLHS()->IgnoreParenImpCasts();
            if ((subscript(lhs) || isBack(lhs)) && op->isAssignmentOp()) {
                Reads reads;
                collect(op->getRHS(), reads);
                append(stmt, access(lhs, reads, true, op->isCompoundAssignmentOp()));
                return;
            }
            if (op->getOpcode() != BO_Assign && op->getOpcode() != BO_AddAssign &&
                op->getOpcode() != BO_SubAssign) reject(op->getExprLoc(), "operator " + op->getOpcodeStr().str());
            auto *v = variable(op->getLHS());
            Reads reads;
            collect(op->getRHS(), reads);
            if (op->getOpcode() != BO_Assign) {
                if (v->getType()->isBooleanType()) reject(loc, "bool compound assignment");
                reads.push_back(ref(v));
                auto update = "bugnaryLog.update(" + v->getNameAsString() + ", " + ref(v) +
                              ", " + std::to_string(line(op->getExprLoc())) + ")";
                if (editor.ReplaceText(lhs->getSourceRange(), update)) reject(loc, "scalar update");
            }
            append(stmt, log(v, op->getExprLoc(), reads));
        } else if (auto *call = dyn_cast<CXXOperatorCallExpr>(stmt)) {
            if ((call->getOperator() == OO_Equal || call->getOperator() == OO_PlusEqual) &&
                stringType(call->getArg(0)->getType())) {
                auto *v = variable(call->getArg(0));
                auto rhs = textExpression(call->getArg(1));
                auto code = "bugnaryLog.replaceText(" + std::to_string(line(call->getOperatorLoc())) +
                    ", " + ref(v) + ", " + v->getNameAsString() + ", " + rhs +
                    (call->getOperator() == OO_PlusEqual ? ", true)" : ", false)");
                if (editor.ReplaceText(call->getSourceRange(), code)) reject(loc, "string assignment");
                return;
            }
            bool input = call->getOperator() == OO_GreaterGreater;
            Reads args;
            std::string text;
            stream(call, input, args, text);
            if (input) {
                hasInput = true;
                if (editor.ReplaceText(call->getSourceRange(), "{ " + text + "}"))
                    reject(loc, "input rewrite");
            }
        } else if (auto *ret = dyn_cast<ReturnStmt>(stmt)) {
            returnStatement(ret);
        } else if (auto *call = dyn_cast<CallExpr>(stmt)) {
            if (streamSetup(call)) return;
            Reads reads;
            auto *fn = call->getDirectCallee();
            bool swap = fn && fn->isInStdNamespace() && fn->getNameAsString() == "swap" &&
                        call->getNumArgs() == 2 && !isa<CXXMemberCallExpr>(call);
            bool sort = fn && fn->isInStdNamespace() && fn->getNameAsString() == "sort";
            auto code = sort ? sortCode(call) : swap ? swapCode(call) : invoke(call, reads);
            if (editor.ReplaceText(call->getSourceRange(), code)) reject(loc, "call");
        } else if (auto *loop = dyn_cast<CXXForRangeStmt>(stmt)) {
            rangeLoop(loop);
        } else if (isa<DoStmt>(stmt)) {
            reject(loc, "do-while");
        } else if (isa<SwitchStmt>(stmt)) {
            reject(loc, "switch");
        } else if (!isa<NullStmt, BreakStmt, ContinueStmt>(stmt)) {
            reject(loc, stmt->getStmtClassName());
        }
    }

public:
    explicit Instrumenter(ASTContext &context)
        : ctx(context), sm(ctx.getSourceManager()), editor(sm, ctx.getLangOpts()) {}

    // Only AST identifiers and allowlisted type spellings enter the wrapper.
    std::string wrapper(const CXXMethodDecl *entry, Mode mode) {
        std::string code = "\nint main() {\n", arguments;
        if (mode == Mode::Generator && entry->getNumParams() != 2)
            reject(entry->getLocation(), "generator requires seed and size");
        unsigned i = 0;
        for (auto *param : entry->parameters()) {
            auto type = solutionType(param->getType().getNonReferenceType());
            auto number = std::to_string(++i);
            auto name = "bugnaryInput" + number;
            if (mode == Mode::Generator) {
                if (type != "int" && type != "long long")
                    reject(param->getLocation(), "generator seed and size must be integers");
                code += "    " + type + " " + name + "; if (!(::std::cin >> " + name + ")) return 4;\n";
            } else code += "    auto " + name + " = ::std::get<" + type + ">(::trace::readArgument(" +
                    number + ", ::trace::Value{::std::in_place_type<" + type + ">}));\n";
            if (mode == Mode::Trace || i > 1) arguments += ", ";
            arguments += name;
        }
        auto name = entry->getNameAsString();
        if (mode != Mode::Trace) {
            // Only reuse the input/output codecs. Leave every user method untouched.
            if (mode == Mode::Compare) code += "    ::trace::endArguments();\n";
            code += "    auto *output = ::std::cout.rdbuf(::std::cerr.rdbuf());\n"
                    "    auto answer = Solution{}." + name + "(" + arguments + ");\n"
                    "    ::std::cout.rdbuf(output);\n";
            if (mode == Mode::Generator && stringType(entry->getReturnType()))
                code += "    ::std::cout << answer;\n";
            else code += "    ::trace::printAnswer(answer);\n";
            return code + "}\n";
        }
        return code + "    ::trace::endArguments();\n"
            "    ::trace::Runtime log(\"trace.jsonl\");\n"
            "    ::trace::Runtime::Call call(log, " + std::to_string(line(entry->getLocation())) +
            ", \"" + name + "\", " + std::to_string(i) + ");\n"
            "    auto *output = ::std::cout.rdbuf(::std::cerr.rdbuf());\n"
            "    auto answer = Solution{}." + name + "(call" + arguments + ");\n"
            "    log.write(call.returnLine, {log.frame(), 1, \"result\"}, answer, {call.result});\n"
            "    ::std::cout.rdbuf(output);\n"
            "    ::trace::printAnswer(answer);\n}\n";
    }

    std::string run(bool required, Mode mode = Mode::Trace) {
        auto file = sm.getMainFileID();
        if (mode != Mode::Trace) {
            for (auto *decl : ctx.getTranslationUnitDecl()->decls())
                if (auto *fn = dyn_cast<FunctionDecl>(decl); fn && fn->isMain())
                    return sm.getBufferData(file).str();
        }
        bool found = false;
        const CXXMethodDecl *entry = nullptr;
        std::vector<Decl *> work;
        for (auto *decl : ctx.getTranslationUnitDecl()->decls()) {
            if (decl->isImplicit() || !sm.isWrittenInMainFile(sm.getExpansionLoc(decl->getLocation()))) continue;
            if (auto *use = dyn_cast<UsingDirectiveDecl>(decl))
                if (use->getNominatedNamespace()->isStdNamespace()) continue;
            if (auto *record = dyn_cast<CXXRecordDecl>(decl)) {
                if (record->isClass() && record->getIdentifier() && record->getName() == "Solution" && record->isThisDeclarationADefinition()) {
                    if (record->getNumBases()) reject(record->getLocation(), "Solution inheritance");
                    for (auto *d : record->decls()) {
                        if (d->isImplicit() || isa<AccessSpecDecl>(d)) continue;
                        if (isa<FieldDecl>(d) || isa<VarDecl>(d))
                            reject(d->getLocation(), "member variable " + cast<NamedDecl>(d)->getNameAsString());
                        auto *method = dyn_cast<CXXMethodDecl>(d);
                        if (!method || !method->getIdentifier() || !method->doesThisDeclarationHaveABody() ||
                            method->isVirtual() || method->getRefQualifier() != RQ_None)
                            reject(d->getLocation(), "Solution member");
                        if (method->getAccess() == AS_public) {
                            if (entry) reject(d->getLocation(), "multiple public Solution methods");
                            entry = method;
                        }
                        work.push_back(method);
                    }
                    if (!entry) reject(record->getLocation(), "missing public Solution method");
                    continue;
                }
                reject(record->getLocation(), record->getKindName().str() + " " + record->getNameAsString());
            }
            work.push_back(decl);
        }
        if (required && !entry) reject(sm.getLocForStartOfFile(file), "missing class Solution");
        std::string globals;
        for (auto *decl : work) {
            if (mode != Mode::Trace && decl != entry) continue;
            if (auto *alias = dyn_cast<TypedefNameDecl>(decl)) {
                validateAlias(alias);
                continue;
            }
            if (auto *global = dyn_cast<VarDecl>(decl)) {
                auto type = global->getType();
                if (entry || found || !integer(type) || !type.isConstQualified() || type.isVolatileQualified() ||
                    global->hasAttrs() || global->getTLSKind() != VarDecl::TLS_None ||
                    global->getName().starts_with("bugnary") || !global->hasInit() ||
                    !global->hasConstantInitialization())
                    reject(global->getLocation(), "global " + typeName(type));
                Reads reads;
                constantReads(global->getInit(), reads);
                ids.emplace(global, ids.size() + 1);
                globals += log(global, global->getLocation(), reads);
                continue;
            }
            if (isa<TemplateDecl>(decl)) reject(decl->getLocation(), "template");
            auto *fn = dyn_cast<FunctionDecl>(decl);
            if (!fn || !fn->getIdentifier() || fn->hasAttrs() || fn->isVariadic() ||
                fn->isConstexpr() || fn->getName().starts_with("bugnary"))
                reject(decl->getLocation(), decl->getDeclKindName());
            auto result = fn->getReturnType();
            if (isa<CXXMethodDecl>(fn)) {
                if (result->isReferenceType() || (solutionType(result).empty() && (fn == entry || !result->isVoidType())))
                    reject(fn->getLocation(), "Solution return type " + typeName(result));
            } else if (!result->isVoidType() && !scalarType(result) && !(stringType(result) && !result->isReferenceType()))
                reject(fn->getLocation(), "return type " + typeName(result));
            for (auto *p : fn->parameters()) {
                auto type = p->getType();
                if (isa<CXXMethodDecl>(fn)) {
                    auto base = type.getNonReferenceType();
                    if (type->isRValueReferenceType() || base.isVolatileQualified() || solutionType(base).empty())
                        reject(p->getLocation(), "Solution parameter " + typeName(type));
                } else if (type->isReferenceType()) {
                    auto base = type->getPointeeType();
                    if (!type->isLValueReferenceType() || base.isVolatileQualified() ||
                        (!vectorInt(base) && !vectorMatrix(base) && !stringType(base) && !character(base)))
                        reject(p->getLocation(), "reference parameter");
                } else if (!scalarType(type) && !stringType(type)) {
                    reject(p->getLocation(), "function parameter " + typeName(p->getOriginalType()));
                }
                if (p->hasDefaultArg() || type.isVolatileQualified() ||
                    p->getName().starts_with("bugnary"))
                    reject(p->getLocation(), "function parameter");
            }
            if (mode != Mode::Trace)
                return "#include \"trace_runtime.hpp\"\n" + sm.getBufferData(file).str() + wrapper(entry, mode);
            if (fn->isMain()) {
                if (entry) reject(fn->getLocation(), "main with Solution");
                if (fn->getNumParams()) reject(fn->getLocation(), "main parameters");
            } else {
                auto type = fn->getTypeSourceInfo()->getTypeLoc().getAs<FunctionTypeLoc>();
                if (!type || type.getLParenLoc().isMacroID()) reject(fn->getLocation(), "function signature");
                std::string arg = "::trace::Runtime::Call &bugnaryCaller";
                if (fn->getNumParams()) after(type.getLParenLoc(), arg + ", ");
                else if (editor.ReplaceText(SourceRange(type.getLParenLoc(), type.getRParenLoc()), "(" + arg + ")"))
                    reject(fn->getLocation(), "function signature");
            }
            if (!fn->doesThisDeclarationHaveABody()) continue;
            auto *body = dyn_cast<CompoundStmt>(fn->getBody());
            if (!body) reject(fn->getLocation(), "function body");
            function = fn;
            hasInput = false;
            indices = snapshots = checks = calls = logical = 0;
            stackBytes = 0;
            std::string setup;
            if (fn->isMain()) {
                found = true;
                setup = "\n    ::trace::Runtime bugnaryLog(\"trace.jsonl\");" + globals;
            } else {
                setup = "\n    auto &bugnaryLog = bugnaryCaller.log;\n    ::trace::Runtime::Frame "
                        "bugnaryFrame(bugnaryCaller, " + std::to_string(line(body->getRBracLoc())) +
                        (result->isVoidType() ? ", true, {" : ", false, {");
                for (auto *p : fn->parameters()) {
                    if (!p->getIdentifier()) reject(p->getLocation(), "unnamed parameter");
                    ids.emplace(p, ids.size() + 1);
                    initialized.insert(p);
                    auto name = p->getNameAsString();
                    auto value = name;
                    unsigned declaration = ids.at(p);
                    auto base = p->getType().getNonReferenceType();
                    if (stringType(base) || vectorInt(base) || vectorMatrix(base)) sequences.insert(p);
                    if (vectorMatrix(base)) matrices.insert(p);
                    std::string declared = std::to_string(declaration);
                    if (p->getType()->isReferenceType()) {
                        auto bound = "bugnaryCaller.bound(" + std::to_string(p->getFunctionScopeIndex()) + ")";
                        declared = "(" + bound + " ? 0u : " + declared + "u)";
                        value = "\"&\" + " + ref(p) + ".label()";
                        if (isa<CXXMethodDecl>(fn) || stringType(base) || character(base))
                            value = "(" + bound + " ? ::trace::Value(" + value + ") : ::trace::Value(" + name + "))";
                    }
                    setup += "{\"" + name + "\", " + declared + ", " +
                        std::to_string(line(p->getLocation())) + ", " + value + "},";
                }
                setup += "});";
            }
            statement(body);
            if (!fn->isMain() && !body->body_empty() && !alwaysReturns(body)) {
                auto end = std::to_string(line(body->getRBracLoc()));
                after(endToken(body->body_back()), result->isVoidType()
                    ? " bugnaryFrame.finish(" + end + ");" : " bugnaryFrame.missing();");
            }
            for (unsigned i = 1; i <= logical; ++i)
                setup += "\n    bool bugnaryTaken" + std::to_string(i) + " = false;";
            for (unsigned i = 1; i <= calls; ++i)
                setup += "\n    ::trace::Ref bugnaryResult" + std::to_string(i) + "{};";
            for (unsigned i = 1; i <= snapshots; ++i)
                setup += "\n    ::trace::Ref bugnaryRead" + std::to_string(i) + "{};";
            for (unsigned i = 1; i <= indices; ++i)
                setup += "\n    int bugnaryIndex" + std::to_string(i) + ";";
            for (unsigned i = 1; i <= checks; ++i)
                setup += "\n    ::trace::Step bugnaryStep" + std::to_string(i) + " = 0;";
            // A failed extraction must never cause a logging read of an unset int.
            if (hasInput)
                setup += "\n    ::std::cin.exceptions(::std::ios::failbit | ::std::ios::badbit);";
            after(body->getLBracLoc(), setup);
        }
        if (!found && !entry) reject(sm.getLocForStartOfFile(file), "missing main");
        // A row can pass through several helpers or recursive calls. Growing
        // or shrinking it would make the fixed-width matrix view incorrect.
        bool changed;
        do {
            changed = false;
            for (auto [from, to] : forwarded)
                if (rowAliases.count(from) && rowAliases.insert(to).second) changed = true;
        } while (changed);
        for (auto [v, loc] : sorted)
            if (rowAliases.count(v)) reject(loc, "std::sort() on matrix row");
        for (auto [v, loc] : resized)
            if (rowAliases.count(v)) reject(loc, "matrix row resize");
        for (const auto &[token, text] : insertions)
            if (editor.InsertTextAfterToken(token, text)) reject(token, "statement boundary");
        std::string result = "#include \"trace_runtime.hpp\"\n";
        llvm::raw_string_ostream out(result);
        editor.getEditBuffer(file).write(out);
        if (entry) out << wrapper(entry, mode);
        return result;
    }
};
} // namespace

std::string rewriteMain(ASTContext &context, bool required) {
    return Instrumenter(context).run(required);
}

int main(int argc, char **argv) {
    auto flag = argc == 3 ? llvm::StringRef(argv[2]) : llvm::StringRef();
    auto mode = flag == "--stress" ? Mode::Compare : flag == "--generator" ? Mode::Generator : Mode::Trace;
    bool required = flag == "--leetcode";
    if (argc != 2 && !required && mode == Mode::Trace) return 1;
    auto file = llvm::MemoryBuffer::getFile(argv[1]);
    if (!file) { llvm::errs() << file.getError().message() << "\n"; return 1; }
    auto source = (*file)->getBuffer();
    if (mode != Mode::Trace && !(source.contains("Solution") && source.contains("class"))) {
        llvm::outs() << "#line 1 \"source.cpp\"\n" << source;
        return 0;
    }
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
            if (row == "<algorithm>" || row == "<vector>" || row == "<iostream>" || row == "<string>" ||
                row == "<cstdlib>" || row == "<cmath>" || row == "<utility>" ||
                row == "<climits>" || row == "<bits/stdc++.h>") continue;
            llvm::errs() << "unsupported: include " << row.split(' ').first.take_front(80)
                         << " at line " << number << "\n";
            return 1;
        }
        if (row.contains('#') || row.contains("%:") || row.ends_with("\\")) {
            llvm::errs() << "unsupported: preprocessing at line " << number << "\n";
            return 1;
        }
    }
    std::string prepared;
    if (required || (source.contains("Solution") && source.contains("class"))) {
        prepared = "#include <vector>\n#include <algorithm>\n#include <string>\n#include <iostream>\n"
                   "#include <cstdlib>\n#include <utility>\n#include <climits>\n"
                   "using namespace std;\n#line 1 \"source.cpp\"\n";
        prepared += source.str();
        source = prepared;
    }
    auto ast = tooling::buildASTFromCodeWithArgs(source,
        {"-std=c++17", "-Wno-vla-cxx-extension", "-resource-dir=" CLANG_RESOURCE_DIR}, "source.cpp");
    if (!ast || ast->getDiagnostics().hasErrorOccurred()) return 1;
    try {
        if (mode == Mode::Trace) llvm::outs() << rewriteMain(ast->getASTContext(), required);
        else llvm::outs() << Instrumenter(ast->getASTContext()).run(true, mode);
    } catch (const std::exception &error) {
        llvm::errs() << error.what() << "\n";
        return 1;
    }
}
