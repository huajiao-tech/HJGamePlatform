#include "CoreBridge.h"
#include "bindings/jswrapper/SeApi.h"
#include "platform/java/jni/JniHelper.h"
#include <jni.h>
namespace {
bool bindGomoku(se::Object*) {
    const char* root = HJGameBundleRoot();
    if (!root || !*root) return false;
    cc::JniHelper::callStaticVoidMethod("dev/gameplatform/gomoku/GomokuBridge", "bind", std::string(root));
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([] {
        cc::JniHelper::callStaticStringMethod("dev/gameplatform/gomoku/GomokuBridge", "invoke", std::string("release"), std::string("{}"));
    });
    return true;
}
}
extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM*, void*) {
    HJGameInstallGomokuBindings(bindGomoku);
    return JNI_VERSION_1_6;
}
extern "C" JNIEXPORT jboolean JNICALL Java_dev_gameplatform_gomoku_GomokuBridge_nativePermitted(JNIEnv*, jclass) { return HJGameAudioPermitted(); }
