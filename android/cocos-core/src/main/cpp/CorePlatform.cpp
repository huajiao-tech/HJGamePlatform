#include <jni.h>
#include <atomic>
#include <stdexcept>
#include <android/asset_manager_jni.h>
#include <android/native_window_jni.h>
#include <android/api-level.h>
#include "platform/android/AndroidPlatform.h"
#include "platform/android/FileUtils-android.h"
#include "platform/android/modules/Screen.h"
#include "platform/android/modules/System.h"
#include "platform/java/modules/SystemWindow.h"
#include "platform/java/modules/SystemWindowManager.h"
#include "platform/java/modules/Accelerometer.h"
#include "platform/java/modules/Battery.h"
#include "platform/java/modules/Network.h"
#include "platform/java/modules/Vibrator.h"
#include "platform/java/jni/JniHelper.h"
#include "platform/java/jni/JniImp.h"
#include "game-activity/native_app_glue/android_native_app_glue.h"
#include "engine/EngineEvents.h"
#include "engine/BaseEngine.h"
#include "application/ApplicationManager.h"
#include "CoreBridge.h"
#include "bindings/jswrapper/SeApi.h"
#include "CocosAudioPolicy.h"

extern int cocos_main(int, const char**);
namespace { std::atomic<bool> presentationAllowed{false}, audioAllowed{false}; }
// Same retirement adapter as the audited mainline engine, without a gameplay dependency.
extern "C" bool billiardsSurfacePresentationAllowed() { return presentationAllowed.load(std::memory_order_acquire); }
extern "C" bool HJGameAudioPermitted() { return audioAllowed.load(std::memory_order_acquire); }
extern "C" bool HJGameCocosAudioPermitted() { return HJGameAudioPermitted(); }

namespace {
class EmbeddedWindow final : public cc::SystemWindow {
public:
    EmbeddedWindow(uint32_t id, void* handle) : SystemWindow(id, handle), handle_(handle) {
        if (handle) lastSize_ = SystemWindow::getViewSize();
    }
    // GameActivity's default getter waits for an OS window. A View SDK can
    // deliberately boot its idle Launcher without one, using the reset PBUFFER.
    uintptr_t getWindowHandle() const override { return reinterpret_cast<uintptr_t>(handle_); }
    Size getViewSize() const override {
        // Surface destruction can abandon the BufferQueue before our owner thread
        // processes its detach. Never replace the last valid extent with 0/-1.
        const auto size = handle_ ? SystemWindow::getViewSize() : lastSize_;
        return size.width > 0 && size.height > 0 ? size : lastSize_;
    }
    void updateHandle(void* handle) {
        if (handle_) lastSize_ = getViewSize();
        handle_ = handle;
        SystemWindow::setWindowHandle(handle);
    }
    void closeWindow() override {} // Never closes the host Activity.
private:
    void* handle_ = nullptr;
    Size lastSize_{1.F, 1.F};
};
class CorePlatform final : public cc::AndroidPlatform {
public:
    android_app app{};
    GameActivity activity{};
    ANativeWindow* surface = nullptr;
    bool launched = false, paused = false, resetting = false, draining = false;
    explicit CorePlatform(AAssetManager* assets) {
        activity.assetManager = assets; app.activity = &activity; setAndroidApp(&app);
    }
    int init() override {
        cc::FileUtilsAndroid::setAssetManager(activity.assetManager);
        registerInterface(std::make_shared<cc::Accelerometer>());
        registerInterface(std::make_shared<cc::Battery>());
        registerInterface(std::make_shared<cc::Network>());
        registerInterface(std::make_shared<cc::Screen>());
        registerInterface(std::make_shared<cc::System>());
        registerInterface(std::make_shared<cc::SystemWindowManager>());
        registerInterface(std::make_shared<cc::Vibrator>());
        return 0;
    }
    int getSdkVersion() const override { return android_get_device_api_level(); }
    int32_t run(int, const char**) override { return 0; }
    int32_t loop() override { return 0; }
    void pollEvent() override {}
    void exit() override { paused = true; }
    cc::ISystemWindow* createNativeWindow(uint32_t id, void* handle) override { return new EmbeddedWindow(id, handle); }
    EmbeddedWindow* window() { return static_cast<EmbeddedWindow*>(getInterface<cc::SystemWindowManager>()->getWindow(1)); }
    void detach() {
        cc::AudioEngine::setEnabled(false);
        hjgame::audio::invalidate(); audioAllowed.store(false, std::memory_order_release);
        presentationAllowed.store(false, std::memory_order_release);
        if (launched) {
            cc::events::WindowDestroy::broadcast(1);
            window()->updateHandle(nullptr);
        }
        if (surface) { ANativeWindow_release(surface); surface = nullptr; }
    }
    int attach(ANativeWindow* next) {
        detach(); surface = next;
        presentationAllowed.store(true, std::memory_order_release);
        audioAllowed.store(!paused && !resetting && !draining, std::memory_order_release);
        hjgame::audio::refresh();
        if (!launched) {
            cc::ISystemWindowInfo info; info.externalHandle = surface;
            info.width = ANativeWindow_getWidth(surface); info.height = ANativeWindow_getHeight(surface);
            getInterface<cc::SystemWindowManager>()->createWindow(info);
            launched = true;
            return cocos_main(0, nullptr);
        }
        window()->updateHandle(surface);
        cc::events::WindowRecreated::broadcast(1);
        return 0;
    }
    void frame() {
        if (launched && draining) {
            // A paused JS pacer cannot run Director's deferred destruction. Drain
            // only requested destruction on the owner thread, with audio/input
            // still retired, so old games can finish onDestroy and acknowledge.
            if (!se::ScriptEngine::getInstance()->evalString("cc.Object._deferredDestroy();")) {
                throw std::runtime_error("Deferred Runtime cleanup failed");
            }
        }
        if (launched && (resetting || draining || (surface && !paused))) runTask();
        if (launched) { cc::flushTasksOnGameThreadJNI(); if (!paused || resetting || draining) cc::flushTasksOnGameThreadAtForegroundJNI(); }
    }
    void reset() {
        if (!launched) return;
        detach(); resetting = true; draining = false;
        // Reset the active Bundle before preparing a fresh Launcher VM.
        hjgame::configure("{}");
        CC_CURRENT_ENGINE()->restart();
    }
};
CorePlatform* platform = nullptr; // One process engine, accessed only on its owner thread.
template<typename Action> void guarded(JNIEnv* env, Action action) {
    try { action(); }
    catch (const std::exception& error) { env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), error.what()); }
}
}

extern "C" bool hjGameOffscreenResetAllowed() { return platform && platform->resetting; }
extern "C" {
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_init(JNIEnv* env, jclass, jobject context, jobject assets) {
    guarded(env, [&] {
        if (platform) return;
        cc::JniHelper::init(env, context);
        platform = new CorePlatform(AAssetManager_fromJava(env, assets)); platform->init();
    });
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_host(JNIEnv* env, jclass, jobject host) {
    guarded(env, [&] { if (platform) { cc::JniHelper::setActivity(host); platform->activity.javaGameActivity = cc::JniHelper::getActivity(); } });
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_configure(JNIEnv* env, jclass, jstring json) {
    guarded(env, [&] {
        const char* chars = env->GetStringUTFChars(json, nullptr);
        if (!chars) return;
        std::string value(chars); env->ReleaseStringUTFChars(json, chars);
        hjgame::configure(value);
    });
}
JNIEXPORT jlong JNICALL Java_dev_gameplatform_runtime_CocosNative_acquire(JNIEnv* env, jclass, jobject surface) {
    return reinterpret_cast<jlong>(ANativeWindow_fromSurface(env, surface));
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_drop(JNIEnv*, jclass, jlong handle) { if (handle) ANativeWindow_release(reinterpret_cast<ANativeWindow*>(handle)); }
JNIEXPORT jint JNICALL Java_dev_gameplatform_runtime_CocosNative_attach(JNIEnv* env, jclass, jlong handle) {
    auto* surface = reinterpret_cast<ANativeWindow*>(handle);
    if (!surface) return -2;
    if (!platform) { ANativeWindow_release(surface); return -1; }
    int result = -1; guarded(env, [&] { result = platform->attach(surface); }); return result;
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_invalidate(JNIEnv*, jclass) {
    presentationAllowed.store(false, std::memory_order_release); hjgame::audio::invalidate(); audioAllowed.store(false, std::memory_order_release);
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_beginRelease(JNIEnv*, jclass) {
    presentationAllowed.store(false, std::memory_order_release);
    hjgame::audio::invalidate(); audioAllowed.store(false, std::memory_order_release);
    cc::AudioEngine::setEnabled(false);
    if (platform) platform->draining = true;
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_detach(JNIEnv* env, jclass) { guarded(env, [] { if (platform) platform->detach(); }); }
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_frame(JNIEnv* env, jclass) { guarded(env, [] { if (platform) platform->frame(); }); }
JNIEXPORT jboolean JNICALL Java_dev_gameplatform_runtime_CocosNative_reset(JNIEnv* env, jclass) {
    bool launched = platform && platform->launched;
    guarded(env, [] { if (platform) platform->reset(); });
    return launched;
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_resetComplete(JNIEnv*, jclass) { if (platform) platform->resetting = false; }
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_pause(JNIEnv*, jclass, jboolean paused) {
    if (!platform) return;
    platform->paused = paused;
    audioAllowed.store(platform->surface && !paused && !platform->resetting && !platform->draining, std::memory_order_release);
    hjgame::audio::refresh();
    if (platform->launched) { cc::WindowEvent event; event.type = paused ? cc::WindowEvent::Type::HIDDEN : cc::WindowEvent::Type::SHOW; cc::events::WindowEvent::broadcast(event); }
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_resize(JNIEnv*, jclass, jint width, jint height) {
    if (!platform || !platform->surface) return;
    cc::WindowEvent event; event.type = cc::WindowEvent::Type::SIZE_CHANGED; event.windowId = 1; event.width = width; event.height = height;
    cc::events::WindowEvent::broadcast(event);
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_touch(JNIEnv*, jclass, jint action, jint id, jfloat x, jfloat y) {
    if (!platform || !platform->surface || platform->paused || platform->resetting) return;
    cc::TouchEvent event; event.windowId = 1; event.type = static_cast<cc::TouchEvent::Type>(action); event.touches.emplace_back(x, y, id);
    cc::events::Touch::broadcast(event);
}
JNIEXPORT void JNICALL Java_dev_gameplatform_runtime_CocosNative_dispatch(JNIEnv* env, jclass, jstring json) {
    guarded(env, [&] {
        const char* chars = env->GetStringUTFChars(json, nullptr); if (!chars) return;
        std::string value(chars); env->ReleaseStringUTFChars(json, chars); hjgame::dispatch(value);
    });
}
}
