#pragma once
#include <cstdint>
#include <string>
namespace se { class Object; }
namespace hjgame {
using RuntimeBindings = bool (*)(se::Object*);
bool registerCore(se::Object* global);
void configure(const std::string& json);
void dispatch(const std::string& json);
uint64_t runtimeEpoch();
}
// Fixed Native interfaces of this SDK release. No game/capability inventory.
extern "C" __attribute__((visibility("default"))) void HJGameInstallBilliardsBindings(hjgame::RuntimeBindings binding);
extern "C" __attribute__((visibility("default"))) void HJGameInstallGomokuBindings(hjgame::RuntimeBindings binding);
extern "C" __attribute__((visibility("default"))) const char* HJGameBundleRoot();
// May be read by Native audio callbacks; false during pause, detach and release.
extern "C" __attribute__((visibility("default"))) bool HJGameAudioPermitted();
