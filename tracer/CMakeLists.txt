cmake_minimum_required(VERSION 3.20)
project(BugnaryTracer LANGUAGES C CXX)

find_package(Clang REQUIRED CONFIG)
execute_process(
    COMMAND "${LLVM_TOOLS_BINARY_DIR}/clang" -print-resource-dir
    OUTPUT_VARIABLE CLANG_RESOURCE_DIR
    OUTPUT_STRIP_TRAILING_WHITESPACE
    COMMAND_ERROR_IS_FATAL ANY
)

add_executable(list-functions src/main.cpp)
target_compile_features(list-functions PRIVATE cxx_std_17)
target_include_directories(list-functions SYSTEM PRIVATE ${LLVM_INCLUDE_DIRS} ${CLANG_INCLUDE_DIRS})
target_compile_definitions(list-functions PRIVATE CLANG_RESOURCE_DIR="${CLANG_RESOURCE_DIR}")
target_link_libraries(list-functions PRIVATE clangTooling clangASTMatchers)

enable_testing()
add_test(NAME basic-functions COMMAND ${CMAKE_COMMAND}
    -DTOOL=$<TARGET_FILE:list-functions>
    -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_functions.cmake"
)
