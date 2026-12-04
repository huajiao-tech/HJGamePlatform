#pragma once
#include "billiards/eight_ball.hpp"
#include "billiards/practice_pose.h"
#include <array>
#include <cstdint>
#include <memory>
#include <vector>

namespace billiards {
struct PredictionFrame {
    uint32_t sequence;
    double time;
    int kind, ball, other;
    std::array<double, 48> balls; // x,y,active per id
    std::array<PracticePose, 16> poses{};
    double strength=0;
};
struct PredictionInput {
    std::array<double, 80> balls{};
    EightBallState rules;
    bool nativeDemo=false;
    std::array<PracticePose,16> poses{};
    double dx=0,dy=0,power=0,top=0,side=0;
};
struct PredictionBatch {
    int status=1; // 1 prefix/running, 2 complete and drained, -1 failed, -2 cancelled
    int reason=0; // invalid=1, budget=2, capacity=3, physics=4, cancelled=5, respot=6
    double duration=-1;
    std::vector<PredictionFrame> frames;
};
class PredictionJob {
public:
    explicit PredictionJob(const PredictionInput& input);
    ~PredictionJob();
    PredictionBatch poll(size_t maxFrames=64);
    void cancel();
private:
    struct State;
    std::shared_ptr<State> state_;
};
}

extern "C" {
// SDK owner-thread API. Zero is invalid; cancellation never waits for an entire shot.
uint32_t prediction_start(const double* balls, int count, const double* rules, const double* shot, const char* simulationId);
int prediction_poll(uint32_t generation, double* output, int capacity);
void prediction_cancel(uint32_t generation);
uint32_t prediction_native_demo_start(const PracticePose* poses, const double* rules, const double* shot, const char* identity);
// Same four-value batch header. Each frame is seven values followed by 16 pose rows.
int prediction_native_demo_poll(uint32_t generation, double* output, int capacity);
}
