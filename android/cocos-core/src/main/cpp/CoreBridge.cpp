#include "CoreBridge.h"
#include "CocosAudioPolicy.h"
#include "bindings/jswrapper/SeApi.h"
#include "platform/FileUtils.h"
#include "platform/java/jni/JniHelper.h"
#include <stdexcept>
#include "rapidjson/document.h"
#include "base/Log.h"

namespace {
hjgame::RuntimeBindings billiardsBindings = nullptr;
hjgame::RuntimeBindings gomokuBindings = nullptr;
bool bound = false;
std::string bundleRoot;
bool vmReady = false;
uint64_t epoch = 0; // Engine thread only.
bool hostBridge(se::State& state) {
    const auto& args = state.args();
    if (args.size() != 2 || !args[0].isString() || !args[1].isString()) return false;
    const auto type = args[0].toString();
    if (type != "launcherReady" && type != "ready" && type != "released" && type != "event" && type != "error") return false;
    const auto payload = args[1].toString();
    if (payload.size() > 64 * 1024) return false;
    cc::JniHelper::callStaticVoidMethod("dev/gameplatform/runtime/CocosRuntimeFactory", "onNativeEvent", type, payload);
    return true;
}
SE_BIND_FUNC(hostBridge)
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
bool bindFixed(se::Object* global) {
    if (bound || bundleRoot.empty()) return true;
    if (!billiardsBindings || !gomokuBindings) return false;
    bound = billiardsBindings(global) && gomokuBindings(global);
    return bound;
}
}
extern "C" void HJGameInstallBilliardsBindings(hjgame::RuntimeBindings binding) { billiardsBindings = binding; }
extern "C" void HJGameInstallGomokuBindings(hjgame::RuntimeBindings binding) { gomokuBindings = binding; }
extern "C" const char* HJGameBundleRoot() { return bundleRoot.empty() ? nullptr : bundleRoot.c_str(); }

namespace hjgame {
void configure(const std::string& json) {
    rapidjson::Document value;
    value.Parse(json.c_str());
    if (value.HasParseError() || !value.IsObject()) throw std::invalid_argument("Invalid Runtime context");
    bundleRoot = value.HasMember("bundleRoot") && value["bundleRoot"].IsString() ? value["bundleRoot"].GetString() : "";
    if (vmReady) {
        se::AutoHandleScope scope;
        if (!bindFixed(se::ScriptEngine::getInstance()->getGlobalObject())) throw std::runtime_error("Native capability binding failed");
    }
}

bool registerCore(se::Object* global) {
    hjgame::audio::install();
    CC_LOG_DEBUG("HJGame binding fresh VM");
    cc::FileUtils::getInstance()->setSearchPaths({"@assets/hjgame-runtime/"});
    ++epoch;
    global->setProperty("hjGameRuntimeEpoch", se::Value(static_cast<double>(epoch)));
    global->defineFunction("hjGameNativeHost", _SE(hostBridge));
    global->defineFunction("hjGameSetCocosAudio", _SE(cocosAudio));
    global->defineFunction("hjGameCocosAudioState", _SE(cocosAudioState));
    bound = false; vmReady = true;
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([] { hjgame::audio::reset(); vmReady = false; bound = false; });
    const bool result = bindFixed(global);
    CC_LOG_DEBUG("HJGame VM epoch %llu bound", static_cast<unsigned long long>(epoch));
    return result;
}

void dispatch(const std::string& json) {
    auto* engine = se::ScriptEngine::getInstance();
    if (!engine || !engine->isValid()) throw std::runtime_error("Launcher VM is unavailable");
    se::AutoHandleScope scope;
    auto* global = engine->getGlobalObject();
    se::Value callback;
    if (!global || !global->getProperty("hjGameHostJson", &callback) || !callback.isObject() || !callback.toObject()->isFunction()) {
        throw std::runtime_error("Launcher receiver is unavailable");
    }
    se::ValueArray args{se::Value(json)};
    if (!callback.toObject()->call(args, global)) throw std::runtime_error("Launcher command failed");
}
uint64_t runtimeEpoch() { return epoch; }
}
