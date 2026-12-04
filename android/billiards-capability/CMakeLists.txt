include("${HJ_ROOT}/core/cmake/VerifySimulation.cmake")
find_package(Threads REQUIRED)
add_library(hjgame_cap_billiards SHARED
  ${HJ_ROOT}/build/billiards-capability/Bindings.cpp
  ${HJ_ROOT}/android/sdk/src/main/cpp/bridge.cpp
  ${HJ_ROOT}/core/src/c_api.cpp
  ${HJ_ROOT}/core/src/table.cpp
  ${HJ_ROOT}/core/src/practice.cpp
  ${HJ_ROOT}/core/src/pose_physics.cpp
  ${HJ_ROOT}/core/src/eight_ball.cpp
  ${HJ_ROOT}/core/src/match.cpp
  ${HJ_ROOT}/core/src/prediction.cpp)
target_include_directories(hjgame_cap_billiards PRIVATE
  ${HJ_ROOT}/core/include ${HJ_ROOT}/android/cocos-core/src/main/cpp
  $<TARGET_PROPERTY:cocos_engine,INCLUDE_DIRECTORIES>)
target_compile_definitions(hjgame_cap_billiards PRIVATE $<TARGET_PROPERTY:cocos_engine,COMPILE_DEFINITIONS>)
target_compile_options(hjgame_cap_billiards PRIVATE -fvisibility=hidden -fno-fast-math -ffp-contract=off)
target_link_options(hjgame_cap_billiards PRIVATE -Wl,--no-undefined)
target_link_libraries(hjgame_cap_billiards PRIVATE hjgame_core Threads::Threads)
