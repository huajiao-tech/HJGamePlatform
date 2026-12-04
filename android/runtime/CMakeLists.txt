cmake_minimum_required(VERSION 3.22)
project(BilliardsEmbedded CXX)
include("${CMAKE_CURRENT_LIST_DIR}/../../core/cmake/VerifySimulation.cmake")
set(CC_LIB_NAME billiards_cocos)
set(CC_PROJECT_DIR ${CMAKE_CURRENT_LIST_DIR})
get_filename_component(BILLIARDS_ROOT ../.. ABSOLUTE)
set(CC_PROJ_SOURCES)
set(CC_COMMON_SOURCES)
set(CC_ALL_SOURCES)
# Creator controls resource/engine configuration; no edits to installed engine.
include(${BILLIARDS_ROOT}/game/native/engine/common/CMakeLists.txt)
cc_android_before_target(${CC_LIB_NAME})
add_library(${CC_LIB_NAME} SHARED ${CC_ALL_SOURCES}
  src/main/cpp/EmbeddedRuntime.cpp ${BILLIARDS_ROOT}/core/src/practice.cpp
  ${BILLIARDS_ROOT}/core/src/eight_ball.cpp ${BILLIARDS_ROOT}/core/src/match.cpp
  ${BILLIARDS_ROOT}/core/src/prediction.cpp)
target_compile_options(${CC_LIB_NAME} PRIVATE -fno-fast-math -ffp-contract=off)
target_include_directories(${CC_LIB_NAME} PRIVATE ${BILLIARDS_ROOT}/core/include ${BILLIARDS_ROOT}/game/native/engine/common/Classes)
cc_android_after_target(${CC_LIB_NAME})
# Add bindings before BaseGame starts main.js, without altering engine sources.
get_target_property(game_sources ${CC_LIB_NAME} SOURCES)
list(FILTER game_sources EXCLUDE REGEX "/Classes/Game.cpp$")
set_property(TARGET ${CC_LIB_NAME} PROPERTY SOURCES "${game_sources}")
target_sources(${CC_LIB_NAME} PRIVATE src/main/cpp/EmbeddedGame.cpp)

get_target_property(engine_sources cocos_engine SOURCES)
list(FILTER engine_sources EXCLUDE REGEX "/jni/JniHelper.cpp$")
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
target_sources(cocos_engine PRIVATE ${BILLIARDS_ROOT}/build/embedded-adapter/JniHelper.cpp)

# View teardown can precede a queued GPU present; scope retirement handling to this SDK.
get_target_property(engine_sources cocos_engine SOURCES)
list(FILTER engine_sources EXCLUDE REGEX "/gfx-gles3/GLES3GPUContext.cpp$")
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
target_sources(cocos_engine PRIVATE ${BILLIARDS_ROOT}/build/embedded-adapter/GLES3GPUContext.cpp)
target_include_directories(cocos_engine PRIVATE ${BILLIARDS_ROOT}/work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/renderer/gfx-gles3)

# Framebuffers must retire before the swapchain textures they reference.
get_target_property(engine_sources cocos_engine SOURCES)
list(FILTER engine_sources EXCLUDE REGEX "/core/Root.cpp$")
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
target_sources(cocos_engine PRIVATE ${BILLIARDS_ROOT}/build/embedded-adapter/Root.cpp)

# Keep Java descriptors, RegisterNatives and exported JNI names in the SDK namespace.
get_target_property(engine_sources cocos_engine SOURCES)
list(FILTER engine_sources EXCLUDE REGEX "/game-activity/GameActivity.cpp$")
list(FILTER engine_sources EXCLUDE REGEX "/game-text-input/gametextinput.cpp$")
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
target_sources(cocos_engine PRIVATE
  ${BILLIARDS_ROOT}/build/embedded-adapter/GameActivity.cpp
  ${BILLIARDS_ROOT}/build/embedded-adapter/gametextinput.cpp)
set_source_files_properties(${BILLIARDS_ROOT}/build/embedded-adapter/GameActivity.cpp PROPERTIES
  INCLUDE_DIRECTORIES ${BILLIARDS_ROOT}/work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/external/sources/android-gamesdk/GameActivity/game-activity/include/game-activity)
