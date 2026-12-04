#pragma once
#include "audio/include/AudioEngine.h"
#include <atomic>
#include <cmath>
#include <cstdint>
#include "engine/EngineEvents.h"

// Internal to the fixed Runtime. Legacy Native players keep their existing policy.
extern "C" bool HJGameCocosAudioPermitted();
namespace hjgame { namespace audio {
struct State { bool active{false}, enabled{true}, paused{false}; float volume{1.F}; };
inline State& state() { static State value; return value; }
inline bool& windowHidden() { static bool value = false; return value; }
inline std::atomic<uint64_t>& playbackEpoch() { static std::atomic<uint64_t> value{1}; return value; }
// May be called when a platform gate closes before its engine thread can drain.
inline void invalidate() { playbackEpoch().fetch_add(1, std::memory_order_acq_rel); }
inline bool permitted() {
    const auto& value = state();
    return value.active && value.enabled && !value.paused && !windowHidden() && HJGameCocosAudioPermitted();
}
// Private JSB token: positive permits a new request, negative closes the gate.
inline double token() {
    const auto epoch = static_cast<double>(playbackEpoch().load(std::memory_order_acquire));
    return permitted() ? epoch : -epoch;
}
// Called only on the engine owner thread; the platform gate can close atomically.
inline void refresh() {
    const bool enabled = permitted();
    if (!enabled) invalidate();
    cc::AudioEngine::setVolumeFactor(state().volume);
    cc::AudioEngine::setEnabled(enabled);
}
inline bool apply(bool enabled, double volume, bool paused) {
    if (!std::isfinite(volume) || volume < 0 || volume > 1) return false;
    state() = State{true, enabled, paused, static_cast<float>(volume)};
    refresh(); return true;
}
inline void reset() { state() = State{}; windowHidden() = false; refresh(); }
inline void install() {
    static cc::events::WindowEvent::Listener listener;
    static bool installed = false;
    if (installed) return;
    installed = true;
    listener.bind([](const cc::WindowEvent& event) {
        if (event.type == cc::WindowEvent::Type::HIDDEN) { windowHidden() = true; invalidate(); cc::AudioEngine::setEnabled(false); }
        else if (event.type == cc::WindowEvent::Type::SHOW) { windowHidden() = false; refresh(); }
    });
}
} }
