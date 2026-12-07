cmake_minimum_required(VERSION 3.20)
project(safi_studio_engine VERSION 0.1.0 LANGUAGES C CXX)

option(SAFI_BUILD_TESTS "Build native unit tests" ON)
option(SAFI_BUILD_BENCH "Build the native RTF benchmark" ON)
option(SAFI_BUILD_FUZZ "Build the libFuzzer harness (clang)" OFF)
option(SAFI_SANITIZE "Enable ASan/UBSan (native only)" OFF)
option(SAFI_WERROR "Treat warnings in our code as errors" ON)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

if(SAFI_SANITIZE AND NOT EMSCRIPTEN)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -g)
  add_link_options(-fsanitize=address,undefined)
endif()

# ---------------------------------------------------------------------------
# Vendored KISS FFT 131.1.0 (BSD-3-Clause). Pinned copy, no network at build.
# ---------------------------------------------------------------------------
add_library(safi_kissfft STATIC
  third_party/kissfft/kiss_fft.c
  third_party/kissfft/kiss_fftr.c)
target_include_directories(safi_kissfft SYSTEM PUBLIC third_party/kissfft)
if(NOT MSVC)
  target_compile_options(safi_kissfft PRIVATE -w)
endif()

function(safi_strict_flags target)
  if(NOT MSVC)
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
    if(SAFI_WERROR)
      target_compile_options(${target} PRIVATE -Werror)
    endif()
  endif()
  if(EMSCRIPTEN)
    target_compile_options(${target} PRIVATE -O3 -msimd128 -fno-exceptions -fno-rtti)
  endif()
endfunction()

set(SAFI_ENGINE_SOURCES
  src/dsp.cpp
  src/fft_selftest.cpp
  src/stft.cpp)

if(EMSCRIPTEN)
  add_executable(safi_dsp_wasm ${SAFI_ENGINE_SOURCES})
  target_include_directories(safi_dsp_wasm PUBLIC include)
  target_link_libraries(safi_dsp_wasm PUBLIC safi_kissfft)
  safi_strict_flags(safi_dsp_wasm)

  set_target_properties(safi_dsp_wasm PROPERTIES
    OUTPUT_NAME "safi_dsp"
    SUFFIX ".mjs")

  target_link_options(safi_dsp_wasm PRIVATE
    -O3
    -msimd128
    -fno-exceptions
    -fno-rtti
    --no-entry
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createSafiDsp
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=0
    -sINITIAL_MEMORY=67108864
    -sSTACK_SIZE=1048576
    -sMALLOC=emmalloc
    -sFILESYSTEM=0
    -sASSERTIONS=0
    -sDYNAMIC_EXECUTION=0
    "-sEXPORTED_FUNCTIONS=[_malloc,_free,_safi_dsp_create,_safi_dsp_destroy,_safi_dsp_reset,_safi_dsp_set_mode,_safi_dsp_set_strength,_safi_dsp_set_profile,_safi_dsp_set_ducking,_safi_dsp_set_music_preserve,_safi_dsp_process,_safi_dsp_latency_frames,_safi_dsp_hop_size,_safi_dsp_fft_selftest,_safi_dsp_debug_presence,_safi_dsp_debug_makeup,_safi_dsp_debug_mask,_safi_dsp_debug_duck,_safi_dsp_debug_music,_safi_dsp_debug_out_rms]"
    "-sEXPORTED_RUNTIME_METHODS=[ccall,cwrap,HEAPF32]"
  )
else()
  add_library(safi_dsp STATIC ${SAFI_ENGINE_SOURCES})
  target_include_directories(safi_dsp PUBLIC include)
  target_link_libraries(safi_dsp PUBLIC safi_kissfft)
  safi_strict_flags(safi_dsp)

  if(SAFI_BUILD_FUZZ)
    # Coverage instrumentation without pulling libFuzzer into the library.
    target_compile_options(safi_dsp PRIVATE -fsanitize=fuzzer-no-link)
    target_compile_options(safi_kissfft PRIVATE -fsanitize=fuzzer-no-link)
  endif()

  if(SAFI_BUILD_TESTS)
    enable_testing()
    add_executable(safi_dsp_tests tests/test_main.cpp)
    target_include_directories(safi_dsp_tests PRIVATE src)
    target_link_libraries(safi_dsp_tests PRIVATE safi_dsp)
    safi_strict_flags(safi_dsp_tests)
    add_test(NAME safi_dsp_native COMMAND safi_dsp_tests)
  endif()

  if(SAFI_BUILD_BENCH)
    add_executable(safi_dsp_bench bench/bench_main.cpp)
    target_link_libraries(safi_dsp_bench PRIVATE safi_dsp)
    safi_strict_flags(safi_dsp_bench)
  endif()

  if(SAFI_BUILD_FUZZ)
    add_executable(safi_dsp_fuzz fuzz/fuzz_process.cpp)
    target_link_libraries(safi_dsp_fuzz PRIVATE safi_dsp)
    safi_strict_flags(safi_dsp_fuzz)
    target_link_options(safi_dsp_fuzz PRIVATE -fsanitize=fuzzer,address,undefined)
  endif()
endif()
