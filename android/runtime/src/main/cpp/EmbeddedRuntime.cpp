#include <jni.h>
#include <atomic>
#include <android/asset_manager_jni.h>
#include <android/native_window_jni.h>
#include <android/configuration.h>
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
#include "billiards/practice.h"
#include "billiards/match.h"
#include "bindings/jswrapper/SeApi.h"
extern int cocos_main(int,const char**);
namespace { std::atomic<bool> surfacePresentationAllowed{false}; }
extern "C" bool billiardsSurfacePresentationAllowed(){return surfacePresentationAllowed.load(std::memory_order_acquire);}
namespace {
class EmbeddedWindow final:public cc::SystemWindow {
public:
    using SystemWindow::SystemWindow;
    // Closing a game must never finish the embedding host Activity.
    void closeWindow() override {}
};
class EmbeddedPlatform final:public cc::AndroidPlatform {
public:
    android_app app{};
    GameActivity activity{};
    ANativeWindow* surface=nullptr;
    bool launched=false,paused=false;
    explicit EmbeddedPlatform(AAssetManager* assets) {
        activity.assetManager=assets;activity.javaGameActivity=cc::JniHelper::getActivity();
        app.activity=&activity;setAndroidApp(&app);
    }
    int init() override {
        cc::FileUtilsAndroid::setAssetManager(activity.assetManager);
        registerInterface(std::make_shared<cc::Accelerometer>());
        registerInterface(std::make_shared<cc::Battery>());
        registerInterface(std::make_shared<cc::Network>());
        registerInterface(std::make_shared<cc::Screen>());
        registerInterface(std::make_shared<cc::System>());
        registerInterface(std::make_shared<cc::SystemWindowManager>());
        registerInterface(std::make_shared<cc::Vibrator>());return 0;
    }
    int getSdkVersion() const override{return android_get_device_api_level();}
    int32_t run(int,const char**) override{return 0;}
    int32_t loop() override{return 0;}
    void pollEvent() override{}
    void exit() override{paused=true;}
    cc::ISystemWindow* createNativeWindow(uint32_t id,void* handle) override{return new EmbeddedWindow(id,handle);}
    void detach() {
        if(!surface)return;
        cc::events::WindowDestroy::broadcast(cc::ISystemWindow::mainWindowId);
        auto* w=static_cast<cc::SystemWindow*>(getInterface<cc::SystemWindowManager>()->getWindow(1));
        w->setWindowHandle(nullptr);
        ANativeWindow_release(surface);surface=nullptr;
    }
    int attach(ANativeWindow* window) {
        detach();surface=window;
        if(!launched) {
            cc::ISystemWindowInfo info;info.externalHandle=surface;
            info.width=ANativeWindow_getWidth(surface);info.height=ANativeWindow_getHeight(surface);
            getInterface<cc::SystemWindowManager>()->createWindow(info);
            launched=true;return cocos_main(0,nullptr);
        }
        auto* w=static_cast<cc::SystemWindow*>(getInterface<cc::SystemWindowManager>()->getWindow(1));
        w->setWindowHandle(surface);cc::events::WindowRecreated::broadcast(1);return 0;
    }
    void frame() {
        if(launched && surface && !paused)runTask();
        if(launched){cc::flushTasksOnGameThreadJNI();if(!paused)cc::flushTasksOnGameThreadAtForegroundJNI();}
    }
    void onDestroy() override {
        // Drain the device queue and remove EGL surfaces before engine teardown.
        detach();
        if(launched)cc::UniversalPlatform::onDestroy();
        if(surface){ANativeWindow_release(surface);surface=nullptr;}
        unregisterAllInterfaces();cc::JniHelper::onDestroy();
    }
};
EmbeddedPlatform* platform=nullptr; // Accessed only by the SDK engine thread.
}
extern "C" {
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeInit(JNIEnv* env,jclass,jobject context,jobject host,jobject assets) {
    if(platform){env->ThrowNew(env->FindClass("java/lang/IllegalStateException"),"Cocos platform already exists");return;}
    cc::JniHelper::init(env,context);cc::JniHelper::setActivity(host);
    platform=new EmbeddedPlatform(AAssetManager_fromJava(env,assets));platform->init();
}
JNIEXPORT jlong JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeAcquireSurface(JNIEnv* env,jclass,jobject surface) {
    auto* window=ANativeWindow_fromSurface(env,surface);
    surfacePresentationAllowed.store(window!=nullptr,std::memory_order_release);
    return reinterpret_cast<jlong>(window);
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeInvalidateSurface(JNIEnv*,jclass) {
    surfacePresentationAllowed.store(false,std::memory_order_release);
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeReleaseSurface(JNIEnv*,jclass,jlong handle) {
    if(handle)ANativeWindow_release(reinterpret_cast<ANativeWindow*>(handle));
}
JNIEXPORT jint JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeAttach(JNIEnv*,jclass,jlong handle) {
    auto* window=reinterpret_cast<ANativeWindow*>(handle);if(!window)return -2;
    if(!platform){ANativeWindow_release(window);return -1;}
    return platform->attach(window);
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeDetach(JNIEnv*,jclass) {if(platform)platform->detach();}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeFrame(JNIEnv*,jclass) {if(platform)platform->frame();}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativePause(JNIEnv*,jclass,jboolean paused) {
    if(!platform)return;platform->paused=paused;
    if(platform->launched){cc::WindowEvent e;e.type=paused?cc::WindowEvent::Type::HIDDEN:cc::WindowEvent::Type::SHOW;cc::events::WindowEvent::broadcast(e);}
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeResize(JNIEnv*,jclass,jint width,jint height) {
    if(!platform || !platform->surface)return;
    cc::WindowEvent e;e.type=cc::WindowEvent::Type::SIZE_CHANGED;e.windowId=1;e.width=width;e.height=height;
    cc::events::WindowEvent::broadcast(e);
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeTouch(JNIEnv*,jclass,jint action,jint id,jfloat x,jfloat y) {
    if(!platform || !platform->surface || platform->paused)return;
    cc::TouchEvent e;e.windowId=1;e.type=static_cast<cc::TouchEvent::Type>(action);e.touches.emplace_back(x,y,id);cc::events::Touch::broadcast(e);
}
JNIEXPORT jdoubleArray JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeDebugState(JNIEnv* env,jclass) {
    auto result=env->NewDoubleArray(80);env->SetDoubleArrayRegion(result,0,80,practice_state());return result;
}
JNIEXPORT jdoubleArray JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeDebugMatch(JNIEnv* env,jclass) {
    auto result=env->NewDoubleArray(20);env->SetDoubleArrayRegion(result,0,20,match_meta());return result;
}
JNIEXPORT jint JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeLocalReady(JNIEnv*,jclass,jint actor,jboolean ready) {
    return match_ready(actor,ready?1:0);
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeExportReplay(JNIEnv*,jclass) {
    se::ScriptEngine::getInstance()->evalString("globalThis.billiardsExportReplay && globalThis.billiardsExportReplay()");
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeNetworkCommand(JNIEnv* env,jclass,jint command,jstring payload) {
    if(!platform || command<0 || command>4 || !payload)return;
    se::AutoHandleScope scope;
    auto* global=se::ScriptEngine::getInstance()->getGlobalObject();
    se::Value function;
    if(!global || !global->getProperty("billiardsNetworkCommand",&function) || !function.isObject() || !function.toObject()->isFunction())return;
    const char* chars=env->GetStringUTFChars(payload,nullptr);if(!chars)return;
    se::ValueArray args{se::Value(command),se::Value(chars)};
    env->ReleaseStringUTFChars(payload,chars);
    function.toObject()->call(args,global);
}
JNIEXPORT jboolean JNICALL Java_dev_billiards_runtime_NativeRuntime_nativePlatformDispatch(JNIEnv* env,jclass,jstring json) {
    if(!platform || !json)return JNI_FALSE;
    se::AutoHandleScope scope;
    auto* global=se::ScriptEngine::getInstance()->getGlobalObject();se::Value bridge,function,result;
    if(!global || !global->getProperty("gamePlatformV2",&bridge) || !bridge.isObject() ||
       !bridge.toObject()->getProperty("dispatch",&function) || !function.isObject() || !function.toObject()->isFunction())return JNI_FALSE;
    const char* chars=env->GetStringUTFChars(json,nullptr);if(!chars)return JNI_FALSE;
    se::ValueArray args{se::Value(chars)};env->ReleaseStringUTFChars(json,chars);
    return function.toObject()->call(args,bridge.toObject(),&result) && result.isBoolean() && result.toBoolean() ? JNI_TRUE : JNI_FALSE;
}
JNIEXPORT void JNICALL Java_dev_billiards_runtime_NativeRuntime_nativeDispose(JNIEnv*,jclass) {
    if(!platform)return;platform->onDestroy();delete platform;platform=nullptr;
}
}
