#pragma once
#include <cstdint>
namespace se { class Object; }
bool registerGameRuntime(se::Object* global);
extern "C" bool hjGameOffscreenResetAllowed();
extern "C" bool hjGameRequestRuntimeReset(uint64_t request, uint64_t sessionGeneration, uint64_t expectedRuntimeEpoch);
