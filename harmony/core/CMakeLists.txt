cmake_minimum_required(VERSION 3.20)
project(BilliardsHarmonyCore LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# The SDK runtime links this target into the Cocos native library. Building it
# alone checks the platform-independent rules and physics against the OHOS NDK.
add_subdirectory(../../core ${CMAKE_CURRENT_BINARY_DIR}/core)
