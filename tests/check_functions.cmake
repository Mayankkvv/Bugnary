execute_process(
    COMMAND "${TOOL}" "${CMAKE_CURRENT_LIST_DIR}/samples/${SAMPLE}.cpp"
    OUTPUT_VARIABLE output
    ERROR_VARIABLE errors
    RESULT_VARIABLE status
)
if(DEFINED KIND OR SAMPLE STREQUAL "mixed")
    set(expected "unsupported: ${KIND} at line ${LINE}\n")
    if(SAMPLE STREQUAL "mixed")
        set(expected "unsupported: file access at line 4\nunsupported: network access at line 5\nunsupported: pointer at line 7\n")
    endif()
    if(NOT status STREQUAL "1" OR NOT errors STREQUAL expected OR NOT output STREQUAL "")
        message(FATAL_ERROR "Expected rejection: ${expected}Got exit ${status}: ${errors}${output}")
    endif()
else()
    if(SAMPLE STREQUAL "basic")
        set(expected "square:5\ntwice:9\nmain:13\n")
    else()
        set(expected "Solution::count:6\ncompact:13\n")
    endif()
    if(NOT status STREQUAL "0" OR NOT output STREQUAL expected OR NOT errors STREQUAL "")
        message(FATAL_ERROR "Expected:\n${expected}Got exit ${status}: ${errors}${output}")
    endif()
endif()
