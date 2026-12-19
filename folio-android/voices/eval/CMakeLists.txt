# The model bridge (folio-android/native/llm) built for a computer, to test how well a model names speakers.
# cmake -S folio-android/voices/eval -B build -DLLAMA_DIR=<llama.cpp source>
cmake_minimum_required(VERSION 3.22)
project(llmtest C CXX)
set(CMAKE_CXX_STANDARD 17)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
foreach(opt LLAMA_BUILD_COMMON LLAMA_BUILD_TESTS LLAMA_BUILD_TOOLS LLAMA_BUILD_EXAMPLES LLAMA_BUILD_SERVER LLAMA_BUILD_APP LLAMA_OPENSSL GGML_OPENMP)
  set(${opt} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory(${LLAMA_DIR} llama)
set(BRIDGE ${CMAKE_CURRENT_SOURCE_DIR}/../../native/llm)
add_executable(llm-test llm-test.cpp ${BRIDGE}/llm-core.cpp)
target_include_directories(llm-test PRIVATE ${BRIDGE})
target_link_libraries(llm-test PRIVATE llama ggml)
