#include "billiards/prediction.hpp"
#include "billiards/practice.h"
#include "billiards/simulation_id.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <thread>
#include <vector>

namespace {
constexpr int stride = 7 + 16 * 12;
using Frame = std::array<double, stride>;

void check(bool condition, const char* problem) {
    if (!condition) { std::cerr << problem << '\n'; std::abort(); }
}

struct Trace {
    std::vector<Frame> frames;
    static int observe(double t, int kind, int ball, int other, void* context) {
        auto& self = *static_cast<Trace*>(context);
        if (kind == 0 && std::llround(t*240) % 4 != 0) return 1;
        auto quantize = [](double x) { return std::floor(x*1e5+.5)/1e5; };
        Frame f{};
        f[0] = self.frames.size() + 1; f[1] = t; f[2] = kind; f[3] = ball; f[4] = other;
        f[5] = kind == 0 ? 0 : std::clamp(practice_last_event_strength(), 0.0, 1.0);
        f[6] = std::ceil(t*240-1e-9);
        int offset = 7;
        for (int i=0; i<16; ++i) {
            const auto& p=practice_poses()[i];
            const double row[] = {static_cast<double>(p.id), quantize(p.x), quantize(p.y), quantize(p.z),
                static_cast<double>(p.active), quantize(p.qx), quantize(p.qy), quantize(p.qz), quantize(p.qw),
                static_cast<double>(p.state), static_cast<double>(p.pocket), static_cast<double>(p.pocket_path_idx)};
            for (double v : row) f[offset++] = v;
        }
        self.frames.push_back(f);
        return 1;
    }
};

std::size_t shot(const std::array<double, 5>& params, bool rack, std::vector<Frame>* fixture = nullptr) {
    check(practice_reset_config(4, 3) == 1, "cannot reset native demo profile");
    std::array<PracticePose, 16> before{};
    std::copy_n(practice_poses(), 16, before.begin());
    if (!rack) {
        // Strong middle-pocket scratch from the existing table-3 spot.
        before[0].x = -.50;
        before[0].y = 0;
    }
    const double rules[] = {0, 0, 0, static_cast<double>(rack), -1, 0, 0};
    check(!prediction_native_demo_start(before.data(), rules, params.data(), BILLIARDS_SIMULATION_ID),
        "regular simulation identity was accepted for the demo");
    const auto gen = prediction_native_demo_start(before.data(), rules, params.data(), BILLIARDS_NATIVE_DEMO_SIMULATION_ID);
    check(gen != 0, "cannot start native predictor");
    check(practice_restore_pose_settled(4, 3, before.data(), 16) == 1, "cannot restore authority");
    Trace t;
    Trace::observe(0, 0, -1, -1, &t);
    practice_set_observer(Trace::observe, &t);
    check(practice_shoot_rule_spin(params[0], params[1], params[2], params[3], params[4], rack) == 1,
        "authority cannot strike");
    for (int i = 0; i < 12000 && practice_moving() && !practice_fault(); ++i) practice_step();
    practice_set_observer(nullptr, nullptr);
    check(!practice_fault() && !practice_moving() && t.frames.back()[2] == 5, "authority did not settle");
    const double duration = t.frames.back()[1];
    if (rack && (practice_facts()->pocket_mask & (1U << 8))) {
        check(practice_respot(8, 1.27/2, 2.54*.70) == 1, "authority cannot respot");
        Trace::observe(duration, 6, 8, -1, &t);
    }
    if (!rack) check((practice_facts()->pocket_mask & 1U) != 0, "middle pocket did not capture cue");
    std::size_t matching = 0;
    for (int retry = 0; retry < 2500; ++retry) {
        double output[4+16*stride];
        const int n=prediction_native_demo_poll(gen, output, 4+16*stride);
        check(n >= 4 && output[0] > 0, "native predictor failed");
        for (int i = 4; i < n; i += stride) {
            check(matching < t.frames.size(), "native predictor produced an extra frame");
            for (int j = 0; j < stride; ++j)
                check(output[i+j] == t.frames[matching][j], "prediction and authority pose/event mismatch");
            ++matching;
        }
        if (output[0] == 2) {
            check(matching == t.frames.size() && output[1] == duration, "prediction endpoint differed");
            prediction_cancel(gen);
            if (fixture) *fixture = std::move(t.frames);
            return matching;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    check(false, "prediction did not complete");
    return 0;
}
}

int main(int argc, char** argv) {
    std::vector<Frame> fixture;
    const auto opening=shot({.04, 1, .75, .2, -.1}, true, argc == 2 ? &fixture : nullptr);
    if (argc == 2) {
        std::ofstream out(argv[1]);
        check(static_cast<bool>(out), "cannot write parity fixture");
        out << std::setprecision(17) << "[";
        for (std::size_t row=0; row<fixture.size(); ++row) {
            out << (row == 0 ? "[" : ",[");
            for (int col=0; col<stride; ++col) out << (col == 0 ? "" : ",") << fixture[row][col];
            out << "]";
        }
        out << "]\n";
    }
    const auto centered=shot({0, 1, .9, -.4, .32}, true);
    const auto leftPocket=shot({-1, 0, .5, 0, .3}, false);
    std::cout << "Native Demo profile: 3 shots, " << opening + centered + leftPocket
              << " exact frames and matching endpoints\n";
}
