set(source "${CMAKE_CURRENT_LIST_DIR}/samples/${CASE}.cpp")
set(work "${BUILD}/check-${CASE}")
file(MAKE_DIRECTORY "${work}")
file(SHA256 "${source}" before)

if(CASE STREQUAL "unsafe")
    execute_process(COMMAND "${BUILD}/rewrite" "${source}"
        RESULT_VARIABLE status OUTPUT_VARIABLE copy ERROR_VARIABLE error)
    if(NOT status STREQUAL "1" OR NOT copy STREQUAL "" OR
       NOT error STREQUAL "unsupported: unary ++ at line 3\n")
        message(FATAL_ERROR "Expected line-specific rejection, got ${status}: ${error}${copy}")
    endif()
    function(reject statement kind)
        file(WRITE "${work}/reject.cpp" "int main() {\n    ${statement}\n}\n")
        execute_process(COMMAND "${BUILD}/rewrite" "${work}/reject.cpp"
            RESULT_VARIABLE result OUTPUT_VARIABLE rewritten ERROR_VARIABLE diagnostic)
        if(NOT result STREQUAL "1" OR NOT rewritten STREQUAL "" OR
           NOT diagnostic STREQUAL "unsupported: ${kind} at line 2\n")
            message(FATAL_ERROR "Unexpected result for ${statement}: ${diagnostic}${rewritten}")
        endif()
    endfunction()
    reject("int x; int y = x;" "uninitialized read")
    reject("int a[2];" "array")
    reject("while (true) {}" "WhileStmt")
    reject("if (true) {}" "IfStmt")
    reject("int a = 1; a = (a = 2);" "operator =")
    return()
endif()

file(WRITE "${work}/input" "2 7\n")
execute_process(COMMAND clang++ -std=c++17 "${source}" -o "${work}/original"
    COMMAND_ERROR_IS_FATAL ANY)
execute_process(COMMAND timeout 2 "${work}/original" INPUT_FILE "${work}/input"
    OUTPUT_VARIABLE expected COMMAND_ERROR_IS_FATAL ANY)
execute_process(COMMAND sh "${TRACER}/run.sh" "${BUILD}" "${TRACER}/runtime"
    "${source}" "${work}/input" "${work}"
    OUTPUT_VARIABLE actual COMMAND_ERROR_IS_FATAL ANY)
file(SHA256 "${source}" after)
if(NOT before STREQUAL after OR NOT actual STREQUAL expected)
    message(FATAL_ERROR "Changed source or output: expected '${expected}', got '${actual}'")
endif()

file(STRINGS "${work}/trace.jsonl" events)
list(LENGTH events count)
if(NOT count EQUAL 4)
    message(FATAL_ERROR "Expected four events: ${events}")
endif()

function(check step line name value reads)
    math(EXPR index "${step} - 1")
    list(GET events ${index} event)
    set(want "{\"step\":${step},\"type\":\"write\",\"frame\":1,\"line\":${line},\"target\":\"${name}\",\"value\":${value},\"reads\":${reads},\"controlledBy\":null}")
    string(JSON matches EQUAL "${event}" "${want}")
    if(NOT matches)
        message(FATAL_ERROR "Expected ${want} but got ${event}")
    endif()
endfunction()

if(CASE STREQUAL "scalars")
    check(1 4 a 2 "[]")
    check(2 4 b 7 "[]")
    check(3 5 x 2 [=[[{"ref":"a","fromStep":1}]]=])
    check(4 6 x 9 [=[[{"ref":"x","fromStep":3},{"ref":"b","fromStep":2}]]=])
else()
    check(1 3 x 4 "[]")
    check(2 5 x 8 "[]")
    check(3 6 x 9 [=[[{"ref":"x","fromStep":2}]]=])
    check(4 9 x 6 [=[[{"ref":"x","fromStep":1}]]=])
endif()
