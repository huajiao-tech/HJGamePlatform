cmake_minimum_required(VERSION 3.22)
project(HJGameCore CXX)
set(CC_LIB_NAME hjgame_core)
set(CC_PROJECT_DIR ${CMAKE_CURRENT_LIST_DIR})
get_filename_component(HJ_ROOT ../.. ABSOLUTE)
set(CC_PROJ_SOURCES)
set(CC_COMMON_SOURCES)
set(CC_ALL_SOURCES)
# Capability imports the same Core's se::/cc:: bridge ABI. Creator otherwise
# hides these symbols only in Release, breaking the split at link time. Keep
# one engine/VM; never solve this by linking another engine into Capability.
# This private Native ABI is paired by the exact engineBuildId, not public API.
set(HIDE_SYMBOLS OFF)
# The Creator configuration and Launcher must come from the same export.
if(NOT HJ_PROJECT OR NOT EXISTS "${HJ_PROJECT}/hjgame-source.json")
  message(FATAL_ERROR "HJ_PROJECT must be an export-dynamic-cocos.py project")
endif()
include(${HJ_PROJECT}/native/engine/common/CMakeLists.txt)
if(NOT USE_AUDIO)
  message(FATAL_ERROR "Core requires Cocos audio")
endif()
if(NOT USE_SOCKET)
  message(FATAL_ERROR "Core requires Cocos WebSocket; regenerate the Android Runtime configuration")
endif()
cc_android_before_target(${CC_LIB_NAME})
list(FILTER CC_ALL_SOURCES EXCLUDE REGEX "/Classes/Game.cpp$")
add_library(${CC_LIB_NAME} SHARED ${CC_ALL_SOURCES}
  src/main/cpp/CoreGame.cpp src/main/cpp/CorePlatform.cpp src/main/cpp/CoreBridge.cpp)
target_include_directories(${CC_LIB_NAME} PRIVATE ${HJ_PROJECT}/native/engine/common/Classes)
cc_android_after_target(${CC_LIB_NAME})
# Creator's helper uses legacy PUBLIC static link dependencies. A capability
# must import Core's exported symbols, never instantiate its own JNI/V8 globals.
set_property(TARGET ${CC_LIB_NAME} PROPERTY INTERFACE_LINK_LIBRARIES "")

get_target_property(engine_sources cocos_engine SOURCES)
foreach(source AudioEngine JniHelper GLES3GPUContext GLES3Swapchain GFXSwapchain Root GameActivity gametextinput)
  list(FILTER engine_sources EXCLUDE REGEX "/${source}.cpp$")
endforeach()
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
target_sources(cocos_engine PRIVATE
  ${HJ_ROOT}/build/embedded-adapter/AudioEngine.cpp
  ${HJ_ROOT}/build/embedded-adapter/JniHelper.cpp
  ${HJ_ROOT}/build/embedded-adapter/GLES3GPUContext.cpp
  ${HJ_ROOT}/build/embedded-adapter/CoreGLES3Swapchain.cpp
  ${HJ_ROOT}/build/embedded-adapter/CoreGFXSwapchain.cpp
  ${HJ_ROOT}/build/embedded-adapter/Root.cpp
  ${HJ_ROOT}/build/embedded-adapter/GameActivity.cpp
  ${HJ_ROOT}/build/embedded-adapter/gametextinput.cpp)
target_include_directories(cocos_engine PRIVATE ${COCOS_X_PATH}/cocos/renderer/gfx-gles3 ${COCOS_X_PATH}/cocos/renderer/gfx-base)
set_source_files_properties(${HJ_ROOT}/build/embedded-adapter/GameActivity.cpp PROPERTIES
  INCLUDE_DIRECTORIES ${COCOS_X_PATH}/external/sources/android-gamesdk/GameActivity/game-activity/include/game-activity)

option(HJ_BUILD_BILLIARDS_CAPABILITY "Build the separate first game capability" ON)
if(HJ_BUILD_BILLIARDS_CAPABILITY)
  add_subdirectory(${HJ_ROOT}/android/billiards-capability ${CMAKE_CURRENT_BINARY_DIR}/billiards-capability)
endif()

add_subdirectory("${HJ_ROOT}/android/gomoku-capability" "${CMAKE_BINARY_DIR}/gomoku-capability")
