// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LGPL-2.1-only
#pragma once

#include "bindings/jswrapper/SeApi.h"
#include "billiards/prediction.hpp"
#include "billiards/simulation_id.h"
#include <cmath>

namespace {
constexpr unsigned demoPoseStride = 12;
constexpr unsigned demoPoseLength = 16 * demoPoseStride;
constexpr unsigned demoBatchCapacity = 4 + 16 * (7 + demoPoseLength);

bool readDemoNumbers(const se::ValueArray& args, unsigned index, double* output, unsigned size) {
    if (args.size() <= index || !args[index].isObject() || !args[index].toObject()->isArray()) return false;
    unsigned count = 0;
    auto* array = args[index].toObject();
    if (!array->getArrayLength(&count) || count != size) return false;
    for (unsigned i = 0; i < count; ++i) {
        se::Value entry;
        if (!array->getArrayElement(i, &entry) || !entry.isNumber() || !std::isfinite(entry.toDouble())) return false;
        output[i] = entry.toDouble();
    }
    return true;
}

bool readDemoPoses(const se::ValueArray& args, PracticePose* poses) {
    double rows[demoPoseLength];
    if (!readDemoNumbers(args, 1, rows, demoPoseLength)) return false;
    for (unsigned i = 0; i < 16; ++i) {
        const double* v = rows + i*demoPoseStride;
        const double state = v[9], pocket = v[10], path = v[11];
        if (v[0] != i || (v[4] != 0 && v[4] != 1) || (state != 0 && state != 4) ||
            pocket < -1 || pocket > 5 || std::floor(pocket) != pocket || (path != 0 && path != 3)) return false;
        poses[i] = {static_cast<int>(i), v[1], v[2], v[3], static_cast<int>(v[4]),
            v[5], v[6], v[7], v[8], static_cast<int>(state), static_cast<int>(pocket), static_cast<int>(path)};
    }
    return true;
}

void demoNumbers(se::Value& result, const double* rows, unsigned size) {
    auto* values = se::Object::createArrayObject(size);
    for (unsigned i = 0; i < size; ++i) values->setArrayElement(i, se::Value(rows[i]));
    result.setObject(values);
    values->decRef();
}

bool nativeDemoPractice(se::State& s) {
    const auto& args = s.args();
    if (args.empty() || !args[0].isNumber()) return false;
    switch (args[0].toInt32()) {
    case 0:
        s.rval().setString(BILLIARDS_NATIVE_DEMO_SIMULATION_ID);
        return true;
    case 1: {
        double rows[demoPoseLength];
        unsigned cursor = 0;
        const auto* poses = practice_poses();
        for (unsigned i = 0; i < 16; ++i) {
            const auto& p = poses[i];
            const double row[] = {static_cast<double>(p.id), p.x, p.y, p.z, static_cast<double>(p.active),
                p.qx, p.qy, p.qz, p.qw, static_cast<double>(p.state), static_cast<double>(p.pocket),
                static_cast<double>(p.pocket_path_idx)};
            for (double v : row) rows[cursor++] = v;
        }
        demoNumbers(s.rval(), rows, demoPoseLength);
        return true;
    }
    case 2: {
        PracticePose poses[16]{};
        s.rval().setInt32(readDemoPoses(args, poses) ? practice_restore_pose_settled(4, 3, poses, 16) : 0);
        return true;
    }
    case 3: {
        PracticePose poses[16]{};
        double rules[7], shot[5];
        if (args.size() != 5 || !args[4].isString() || !readDemoPoses(args, poses) ||
            !readDemoNumbers(args, 2, rules, 7) || !readDemoNumbers(args, 3, shot, 5)) return false;
        s.rval().setDouble(prediction_native_demo_start(poses, rules, shot, args[4].toString().c_str()));
        return true;
    }
    case 4:
    case 5: {
        if (args.size() != 2 || !args[1].isNumber()) return false;
        const double n = args[1].toDouble();
        if (!std::isfinite(n) || n < 1 || n > 4294967295.0 || std::floor(n) != n) return false;
        const auto generation = static_cast<uint32_t>(n);
        if (args[0].toInt32() == 5) {
            prediction_cancel(generation);
            return true;
        }
        double rows[demoBatchCapacity];
        const int size = prediction_native_demo_poll(generation, rows, demoBatchCapacity);
        demoNumbers(s.rval(), rows, size);
        return true;
    }
    default:
        return false;
    }
}
SE_BIND_FUNC(nativeDemoPractice)
}
