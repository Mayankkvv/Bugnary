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

add_library(trace-runtime runtime/trace_runtime.cpp)
target_compile_features(trace-runtime PUBLIC cxx_std_17)
target_include_directories(trace-runtime PUBLIC runtime)
target_include_directories(trace-runtime SYSTEM PRIVATE ${LLVM_INCLUDE_DIRS})
target_link_libraries(trace-runtime PRIVATE LLVM)

add_executable(rewrite src/rewriter.cpp)
target_compile_features(rewrite PRIVATE cxx_std_17)
target_include_directories(rewrite SYSTEM PRIVATE ${LLVM_INCLUDE_DIRS} ${CLANG_INCLUDE_DIRS})
target_compile_definitions(rewrite PRIVATE CLANG_RESOURCE_DIR="${CLANG_RESOURCE_DIR}")
target_link_libraries(rewrite PRIVATE clangTooling clangRewrite)

include(CTest)
if(NOT BUILD_TESTING)
    return()
endif()
function(check_sample sample)
    add_test(NAME ${sample} COMMAND ${CMAKE_COMMAND}
        -DTOOL=$<TARGET_FILE:list-functions>
        -DSAMPLE=${sample} ${ARGN}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_functions.cmake"
    )
endfunction()

check_sample(basic)
check_sample(valid)
check_sample(pointer -DKIND=pointer -DLINE=2)
check_sample(class -DKIND=class -DLINE=2)
check_sample(struct -DKIND=struct -DLINE=2)
check_sample(template -DKIND=template -DLINE=1)
check_sample(thread -DKIND=thread -DLINE=4)
check_sample(file "-DKIND=file access" -DLINE=3)
check_sample(network "-DKIND=network access" -DLINE=3)
check_sample(map -DKIND=map -DLINE=2)
check_sample(set -DKIND=set -DLINE=2)
check_sample(mixed)

add_executable(prefix-sum ../tests/samples/prefix_sum.cpp)
target_link_libraries(prefix-sum PRIVATE trace-runtime)

add_test(NAME prefix-trace COMMAND ${CMAKE_COMMAND}
    -DSAMPLE=$<TARGET_FILE:prefix-sum>
    -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_trace.cmake"
)
add_executable(runtime-tests ../tests/runtime_tests.cpp)
target_include_directories(runtime-tests SYSTEM PRIVATE ${LLVM_INCLUDE_DIRS})
target_link_libraries(runtime-tests PRIVATE trace-runtime LLVM)
foreach(mode identity exact overflow)
    add_test(NAME runtime-${mode} COMMAND runtime-tests ${mode})
endforeach()

foreach(sample basic factorial fibonacci functions base_case references depth vector_alias matrix_alias memo_base
               vector_methods vector_pop empty_back empty_pop_back
               wide range once range_copy stride wide_seed wrong_swap wrong_choice
               palindrome frequency text_calls text_ops wrong_character)
    add_test(NAME calls-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_functions_trace.cmake"
    )
endforeach()

foreach(sample scalars shadow unsafe)
    add_test(NAME rewrite-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_rewrite.cmake"
    )
endforeach()

foreach(sample arrays variable_state index_call bounds_read bounds_write uninitialized uninitialized_update)
    add_test(NAME rewrite-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_arrays.cmake"
    )
endforeach()

foreach(sample matrix matrix_input matrix_bounds knapsack knapsack_bug)
    add_test(NAME rewrite-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_matrix.cmake"
    )
endforeach()

foreach(sample nested short_circuit zero_loop jumps check_once off_by_one condition_updates long_loop)
    add_test(NAME rewrite-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_control.cmake"
    )
endforeach()

foreach(sample off_by_one out_of_bounds wrong_initial wrong_condition wrong_index
               state_not_reset signed_overflow division_by_zero uninitialized_read unset_scalar
               safe_limits division_overflow update_overflow)
    add_test(NAME phase1-${sample} COMMAND ${CMAKE_COMMAND}
        -DBUILD=${CMAKE_CURRENT_BINARY_DIR}
        -DTRACER=${CMAKE_CURRENT_SOURCE_DIR}
        -DCASE=${sample}
        -P "${CMAKE_CURRENT_SOURCE_DIR}/../tests/check_bugs.cmake"
    )
endforeach()
