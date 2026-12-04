// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LGPL-2.1-only
#include "billiards/eight_ball.hpp"
#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include <algorithm>
#include <cmath>

namespace {
constexpr int ballCount = 16, poseStride = 12, poseSize = ballCount * poseStride;
constexpr int frameHeader = 7, frameStride = frameHeader + poseSize;
constexpr int maxFrames = 4096, maxSteps = 10000;
double input[poseSize + 7 + 5], poses[poseSize], frames[maxFrames * frameStride];
int frameCount, steps, status;
double duration;
unsigned beforeMask;
billiards::EightBallState rules;

void writePoses(double* destination, bool quantized = false) {
    const auto* balls = practice_poses();
    for (int i = 0; i < ballCount; ++i) {
        const auto& ball = balls[i];
        const double row[] = {double(ball.id), ball.x, ball.y, ball.z, double(ball.active),
            ball.qx, ball.qy, ball.qz, ball.qw, double(ball.state), double(ball.pocket), double(ball.pocket_path_idx)};
        for (int column = 0; column < poseStride; ++column) {
            const double value = row[column];
            destination[i * poseStride + column] = quantized ? std::floor(value * 1e5 + .5) / 1e5 : value;
        }
    }
}

bool restorePoses() {
    PracticePose balls[ballCount]{};
    for (int i = 0; i < ballCount; ++i) {
        const auto* row = input + i * poseStride;
        if (row[0] != i || (row[4] != 0 && row[4] != 1) || (row[9] != 0 && row[9] != 4) ||
            !(row[10] >= -1 && row[10] <= 5) || std::floor(row[10]) != row[10] ||
            !(row[11] >= 0 && row[11] <= 3) || std::floor(row[11]) != row[11]) return false;
        balls[i] = {i, row[1], row[2], row[3], int(row[4]), row[5], row[6], row[7], row[8], int(row[9]), int(row[10]), int(row[11])};
    }
    return practice_restore_pose_settled(5, 4, balls, ballCount) == 1;
}

int append(double time, int kind, int ball, int other, void*) {
    if (kind == 0 && std::llround(time * 200) % 4 != 0) return 1;
    if (frameCount == maxFrames) return 0;
    double* frame = frames + frameCount++ * frameStride;
    frame[0] = frameCount;
    frame[1] = time;
    frame[2] = kind;
    frame[3] = ball;
    frame[4] = other;
    frame[5] = kind == 0 ? 0 : std::clamp(practice_last_event_strength(), 0.0, 1.0);
    frame[6] = std::round(time * 200);
    writePoses(frame + frameHeader, true);
    if (kind == 5) duration = time;
    return 1;
}

bool finish() {
    if (duration < 0) return false;
    const auto& source = *practice_facts();
    billiards::ShotFacts facts{};
    facts.firstContact = source.first_contact;
    facts.railAfterContact = source.rail_after_contact != 0;
    facts.objectRails = source.object_rails;
    facts.pocketMask = source.pocket_mask;
    facts.pocketCount = source.pocket_count;
    for (int i = 0; i < facts.pocketCount; ++i) facts.pocketOrder[i] = source.pocket_order[i];
    if (!billiards::ruleEightBall(rules, beforeMask, facts).respotEight) return true;
    return practice_respot(8, 0, .4785) && append(duration, 6, 8, -1, nullptr);
}
}

extern "C" {
double* web_client_input() { return input; }
const double* web_client_poses() { writePoses(poses); return poses; }
int web_client_restore() { return restorePoses(); }
const double* web_prediction_frames() { return frames; }
int web_prediction_frame_count() { return frameCount; }
int web_prediction_steps() { return steps; }
double web_prediction_duration() { return duration; }

int web_prediction_start() {
    practice_set_observer(nullptr, nullptr);
    frameCount = steps = status = 0;
    duration = -1;
    const auto* parameters = input + poseSize;
    if ((parameters[0] != 0 && parameters[0] != 1) || (parameters[3] != 0 && parameters[3] != 1) ||
        parameters[4] != -1 || !restorePoses()) return 0;
    const auto group = [&](int index) { return parameters[index] == 1 || parameters[index] == 2; };
    if (!((parameters[1] == 0 && parameters[2] == 0) || (group(1) && group(2) && parameters[1] != parameters[2]))) return 0;
    beforeMask = 0;
    for (int i = 0; i < ballCount; ++i) if (input[i * poseStride + 4]) beforeMask |= 1U << i;
    if (!(beforeMask & 256) || (parameters[3] == 1 && (beforeMask != 65535 || parameters[1] || parameters[2]))) return 0;
    rules = {};
    rules.turn = int(parameters[0]);
    rules.groups[0] = static_cast<billiards::Group>(int(parameters[1]));
    rules.groups[1] = static_cast<billiards::Group>(int(parameters[2]));
    rules.breaking = parameters[3] == 1;
    append(0, 0, -1, -1, nullptr);
    practice_set_observer(append, nullptr);
    const auto* shot = parameters + 7;
    if (!practice_shoot_rule_spin(shot[0], shot[1], shot[2], shot[3], shot[4], rules.breaking)) {
        practice_set_observer(nullptr, nullptr);
        return 0;
    }
    return status = 1;
}

int web_prediction_step() {
    if (status != 1) return status;
    practice_step();
    ++steps;
    if (practice_moving() && !practice_fault() && steps < maxSteps) return status;
    practice_set_observer(nullptr, nullptr);
    return status = !practice_moving() && !practice_fault() && finish() ? 2 : -1;
}
}
