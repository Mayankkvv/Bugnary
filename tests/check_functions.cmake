execute_process(
    COMMAND "${TOOL}" "${CMAKE_CURRENT_LIST_DIR}/samples/basic.cpp"
    OUTPUT_VARIABLE actual
    COMMAND_ERROR_IS_FATAL ANY
)
set(expected "square:5\ntwice:9\nmain:13\n")
if(NOT actual STREQUAL expected)
    message(FATAL_ERROR "Expected:\n${expected}Got:\n${actual}")
endif()
