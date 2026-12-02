include_guard(GLOBAL)

function(vowen_enable_llvm_coverage target)
  if(NOT TARGET "${target}")
    message(FATAL_ERROR "LLVM coverage target does not exist: ${target}")
  endif()
  if(NOT VOWEN_LLVM_COVERAGE_PROFILE)
    message(FATAL_ERROR "Set VOWEN_LLVM_COVERAGE_PROFILE to an absolute profile path containing %m and %p")
  endif()
  if(NOT IS_ABSOLUTE "${VOWEN_LLVM_COVERAGE_PROFILE}" OR
      NOT VOWEN_LLVM_COVERAGE_PROFILE MATCHES "%m" OR
      NOT VOWEN_LLVM_COVERAGE_PROFILE MATCHES "%p")
    message(FATAL_ERROR "LLVM coverage requires an absolute profile path containing %m and %p")
  endif()
  if(NOT VOWEN_LLVM_COVERAGE_VERSION)
    message(FATAL_ERROR "Set VOWEN_LLVM_COVERAGE_VERSION from the verified toolchain")
  endif()
  foreach(language IN ITEMS C CXX OBJC OBJCXX)
    if(CMAKE_${language}_COMPILER_LOADED AND NOT CMAKE_${language}_COMPILER_ID STREQUAL "Clang")
      message(FATAL_ERROR "LLVM coverage requires the pinned Clang compiler for ${language}")
    endif()
    if(CMAKE_${language}_COMPILER_LOADED AND NOT CMAKE_${language}_COMPILER_VERSION VERSION_EQUAL VOWEN_LLVM_COVERAGE_VERSION)
      message(FATAL_ERROR "LLVM coverage compiler version does not match the verified toolchain for ${language}")
    endif()
  endforeach()
  target_compile_options(${target} PRIVATE
    "$<$<COMPILE_LANGUAGE:C,CXX,OBJC,OBJCXX>:-fprofile-instr-generate=${VOWEN_LLVM_COVERAGE_PROFILE}>"
    "$<$<COMPILE_LANGUAGE:C,CXX,OBJC,OBJCXX>:-fcoverage-mapping>")
  target_link_options(${target} PRIVATE
    "-fprofile-instr-generate=${VOWEN_LLVM_COVERAGE_PROFILE}")
endfunction()
