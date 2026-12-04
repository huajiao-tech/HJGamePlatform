#include <jni.h>
#include "billiards/c_api.h"
#include "billiards/table.hpp"
#include <array>
#include <exception>

extern "C" JNIEXPORT jstring JNICALL
Java_dev_billiards_sdk_CoreDiagnostics_version(JNIEnv* env, jclass) {
    return env->NewStringUTF(billiards_core_version());
}

extern "C" JNIEXPORT jdoubleArray JNICALL
Java_dev_billiards_sdk_CoreDiagnostics_initialLayout(JNIEnv* env, jclass) {
    const auto table = billiards::Table::rack();
    std::array<jdouble, 48> values{};
    for (size_t i = 0; i < table.balls.size(); ++i) {
        values[3*i] = table.balls[i].id;
        values[3*i+1] = table.balls[i].position.x;
        values[3*i+2] = table.balls[i].position.y;
    }
    auto output = env->NewDoubleArray(static_cast<jsize>(values.size()));
    if (output) env->SetDoubleArrayRegion(output, 0, static_cast<jsize>(values.size()), values.data());
    return output;
}

extern "C" JNIEXPORT jdoubleArray JNICALL
Java_dev_billiards_sdk_CoreDiagnostics_aimInitialRack(JNIEnv* env, jclass, jdouble dx, jdouble dy) {
    try {
        const auto table = billiards::Table::rack();
        const auto hit = billiards::aim(table, table.balls[0].position, {dx, dy});
        const jdouble values[]{hit.cue_center.x, hit.cue_center.y, hit.distance, static_cast<double>(hit.ball_id)};
        auto output = env->NewDoubleArray(4);
        if (output) env->SetDoubleArrayRegion(output, 0, 4, values);
        return output;
    } catch (const std::exception& e) {
        auto type = env->FindClass("java/lang/IllegalArgumentException");
        if (type) env->ThrowNew(type, e.what());
        return nullptr;
    }
}
