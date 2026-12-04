#include "GameRuntime.h"
#include "CocosAudioPolicy.h"
#include "bindings/jswrapper/SeApi.h"
#include "platform/openharmony/napi/NapiHelper.h"
#include "platform/openharmony/OpenHarmonyPlatform.h"
#include "platform/openharmony/HarmonyRenderCoordinator.h"
#include "platform/FileUtils.h"
#include "engine/Engine.h"
#include "application/ApplicationManager.h"
#include "application/BaseGame.h"
#include "network/WebSocket.h"
#include "billiards/prediction.hpp"
#include "rapidjson/document.h"
#include "rapidjson/stringbuffer.h"
#include "rapidjson/writer.h"
#include <cmath>

extern "C" void hjHarmonyRetireRuntimeTarget();

namespace {
uint64_t epoch = 0; // Engine worker only.
void emit(const std::string& type, const std::string& payload) {
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
    writer.StartObject(); writer.Key("type"); writer.String(type.c_str(), type.size());
    writer.Key("payload"); writer.String(payload.c_str(), payload.size()); writer.EndObject();
    cc::NapiHelper::napiCallFunction("gamePlatformNativeEvent", std::string(buffer.GetString(), buffer.GetSize()));
}
bool nativeEvent(se::State& state) {
    const auto& args = state.args();
    if (args.size() != 2 || !args[0].isString() || !args[1].isString()) return false;
    const auto type = args[0].toString(), payload = args[1].toString();
    if (payload.size() > 65536) return false;
    if (type != "launcherReady" && type != "ready" && type != "released" && type != "event" && type != "error" && type != "dispatchAck") return false;
    if (type == "launcherReady") {
        rapidjson::Document ready; ready.Parse(payload.data(), payload.size());
        if (!ready.IsObject() || !ready.HasMember("protocolVersion") || !ready["protocolVersion"].IsInt() ||
            ready["protocolVersion"].GetInt() != 1 || !ready.HasMember("runtimeEpoch") ||
            !ready["runtimeEpoch"].IsUint64() || ready["runtimeEpoch"].GetUint64() != epoch) return false;
        // VM readiness is one input to reset completion. The coordinator still
        // owes same-generation ControlReady and a completed consumer frame.
        hjgame::RenderCoordinator::launcherReady(epoch);
    }
    emit(type, payload); return true;
}
SE_BIND_FUNC(nativeEvent)
bool cocosAudio(se::State& state) {
    const auto& args = state.args();
    if (args.size()!=3 || !args[0].isBoolean() || !args[1].isNumber() || !args[2].isBoolean()) return false;
    return hjgame::audio::apply(args[0].toBoolean(), args[1].toDouble(), args[2].toBoolean());
}
SE_BIND_FUNC(cocosAudio)
bool cocosAudioState(se::State& state) {
    if (!state.args().empty()) return false;
    state.rval().setDouble(hjgame::audio::token()); return true;
}
SE_BIND_FUNC(cocosAudioState)
bool configure(se::State& state) {
    const auto& args = state.args();
    if (args.size() != 1 || !args[0].isString()) return false;
    const auto raw = args[0].toString(); rapidjson::Document document; document.Parse(raw.data(), raw.size());
    if (!document.IsObject() || !document.HasMember("bundleRoot") || !document["bundleRoot"].IsString()) return false;
    const std::string root = document["bundleRoot"].GetString();
    const auto writable = cc::FileUtils::getInstance()->getWritablePath();
    if (root.compare(0, writable.size(), writable) != 0 || root.find("/../") != std::string::npos || root.find("/./") != std::string::npos) return false;
    // A verified Bundle is loaded by absolute path. Engine/bootstrap never searches game directories globally.
    state.rval().setBoolean(true); return true;
}
SE_BIND_FUNC(configure)
}

extern "C" bool HJGameAudioPermitted() { return hjgame::RenderCoordinator::windowReady(); }
extern "C" bool HJGameCocosAudioPermitted() { return HJGameAudioPermitted(); }

extern "C" bool hjGameRequestRuntimeReset(uint64_t request, uint64_t sessionGeneration, uint64_t expectedRuntimeEpoch) {
    if (!request || request > 9007199254740991ULL || !sessionGeneration || sessionGeneration > 9007199254740991ULL ||
        expectedRuntimeEpoch > 9007199254740991ULL || !hjgame::SurfaceRegistry::isSealed(sessionGeneration)) return false;
    // Surface acquire/enqueue and UI seal share a registry lock. Drain that
    // closed set before starting the reset transaction on this same Worker.
    cc::OpenHarmonyPlatform::onMessageCallback(nullptr);
    if (!hjgame::RenderCoordinator::beginReset(request, sessionGeneration, expectedRuntimeEpoch)) return false;
    // expectedRuntimeEpoch==0 means the SDK has not observed a VM yet. It
    // never proves an initialized native Engine/Device was unstarted.
    if (!hjgame::RenderCoordinator::engineWasStarted()) return true;
    hjgame::audio::reset();
    hjHarmonyRetireRuntimeTarget();
    prediction_cancel(0);
    // closeAllConnections waits for native transport closure; Engine::close intentionally does not close sockets.
    cc::network::WebSocket::closeAllConnections();
    CC_CURRENT_ENGINE()->restart();
    return true;
}
extern "C" bool hjGameOffscreenResetAllowed() { return hjgame::RenderCoordinator::controlTargetRequired(); }
bool registerGameRuntime(se::Object* global) {
    hjgame::audio::install();
    hjgame::audio::reset();
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([] { hjgame::audio::reset(); });
    ++epoch;
    hjgame::RenderCoordinator::runtimeRegistered(epoch);
    global->setProperty("hjGameRuntimeEpoch", se::Value(static_cast<double>(epoch)));
    global->defineFunction("hjGameNativeHost", _SE(nativeEvent));
    global->defineFunction("hjGameSetCocosAudio", _SE(cocosAudio));
    global->defineFunction("hjGameCocosAudioState", _SE(cocosAudioState));
    global->defineFunction("hjGameConfigureRuntime", _SE(configure));
    return true;
}
