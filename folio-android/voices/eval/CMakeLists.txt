# The engine that works out who speaks (folio-android/native/who) built for a computer, to test how well it does.
# cmake -S folio-android/voices/eval -B build -DLLAMA_DIR=<llama.cpp source>
cmake_minimum_required(VERSION 3.22)
project(whotest C CXX)
set(CMAKE_CXX_STANDARD 17)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
foreach(opt LLAMA_BUILD_COMMON LLAMA_BUILD_TESTS LLAMA_BUILD_TOOLS LLAMA_BUILD_EXAMPLES LLAMA_BUILD_SERVER LLAMA_BUILD_APP LLAMA_OPENSSL GGML_OPENMP)
  set(${opt} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory(${LLAMA_DIR} llama)
set(ENGINE ${CMAKE_CURRENT_SOURCE_DIR}/../../native/who)
add_executable(who-test who-test.cpp ${ENGINE}/who-core.cpp)
target_include_directories(who-test PRIVATE ${ENGINE} ${LLAMA_DIR}/vendor)
target_link_libraries(who-test PRIVATE llama ggml)
target_compile_options(who-test PRIVATE -O3)
# a smaller copy of a model: who-quant <in.gguf> <out.gguf> <q8_0 | q6_k | q5_k_m | q4_k_m | q4_0>
add_executable(who-quant who-quant.cpp)
target_link_libraries(who-quant PRIVATE llama ggml)
