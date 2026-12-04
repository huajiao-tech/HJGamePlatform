#!/usr/bin/env python3
"""Extract the locked mainline JSB command mapping without editing physics/rules.

Core is a reverse link dependency only. No game name, command or data shape is
added to its implementation. Distribution provenance includes this source hash.
"""
import hashlib
import json
import os
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "android/runtime/src/main/cpp/EmbeddedGame.cpp"
text = source.read_text()
marker = "bool registerPractice(se::Object* global) {"
if text.count(marker) != 1 or text.count("SE_BIND_FUNC(practiceBridge)") != 1:
    raise SystemExit("Mainline JSB adapter changed; review capability extraction")
binding = text.split(marker)[0].replace('#include "Game.h"\n', '').replace('#include "platform/FileUtils.h"\n', '')
binding = '#include "CoreBridge.h"\n#include <jni.h>\n#include "platform/java/jni/JniHelper.h"\n' + binding
native_demo = os.environ.get("HJGAME_NATIVE_BILLIARDS_DEMO") == "1"
if native_demo:
    binding += "}\n" + (root / "scripts/native-billiards-demo-jsb.hpp").read_text() + "\nnamespace {\n"
binding += '''bool registerBilliards(se::Object* global) {
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([] {
        prediction_cancel(0);
        cc::JniHelper::callStaticVoidMethod("dev/gameplatform/billiards/BilliardsAudio", "release");
    });
    return global->defineFunction("billiardsPractice", _SE(practiceBridge));
}
}
extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM*, void*) {
    HJGameInstallBilliardsBindings(registerBilliards);
    return JNI_VERSION_1_6;
}
extern "C" JNIEXPORT jstring JNICALL Java_dev_gameplatform_billiards_BilliardsAudio_nativeBundleRoot(JNIEnv* env, jclass) {
    const char* root = HJGameBundleRoot();
    return root && *root ? env->NewStringUTF(root) : nullptr;
}
extern "C" JNIEXPORT jboolean JNICALL Java_dev_gameplatform_billiards_BilliardsAudio_nativePermitted(JNIEnv*, jclass) {
    return HJGameAudioPermitted();
}
'''
if native_demo:
    original = 'return global->defineFunction("billiardsPractice", _SE(practiceBridge));'
    binding = binding.replace(original,
        'return global->defineFunction("billiardsNativeDemo", _SE(nativeDemoPractice)) && ' + original.removeprefix("return "))
out = root / "build/billiards-capability"
out.mkdir(parents=True, exist_ok=True)
for path, value in [(out / "Bindings.cpp", binding), (out / "provenance.json", json.dumps({
    "source": str(source.relative_to(root)), "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    "change": "same practiceBridge body; only separate registration and linking ownership",
    **({"nativeBilliardsDemo": True} if native_demo else {}),
}, indent=2) + "\n")]:
    if not path.exists() or path.read_text() != value:
        path.write_text(value)
