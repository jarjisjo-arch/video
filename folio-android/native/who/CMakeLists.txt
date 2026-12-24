# The AI that works out who speaks: llama.cpp (unpacked next to this file by build-android.sh) and a small
# engine around it, built for 64-bit ARM phones with the dot-product instructions (2018 and later; Bookden checks
# the phone's processor before it loads this).
cmake_minimum_required(VERSION 3.22.1)
project(bookden_who C CXX)
set(CMAKE_CXX_STANDARD 17)

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)
if(ANDROID AND ANDROID_ABI STREQUAL "arm64-v8a")
  set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
endif()
add_subdirectory(llama.cpp)

add_library(bookden-who SHARED who-core.cpp who-jni.cpp)
target_include_directories(bookden-who PRIVATE llama.cpp/include llama.cpp/ggml/include llama.cpp/vendor)
target_link_libraries(bookden-who PRIVATE llama ggml log)
target_compile_options(bookden-who PRIVATE -O3)
