#pragma once
#include <array>
#include <optional>

namespace billiards {
struct Vec2 { double x; double y; };
struct Ball {
    int id;
    Vec2 position;
};
struct Table {
    static constexpr double width = 1.27;
    static constexpr double height = 2.54;
    static constexpr double radius = 0.028575;
    std::array<Ball, 16> balls;
    static Table rack();
};
struct AimHit {
    Vec2 cue_center;
    double distance;
    // -1 denotes a cushion. Actual jaw/pocket simulation belongs to M2.
    int ball_id;
};
// Geometry-only M0 query against balls and straight cushion boundaries.
// Throws on invalid coordinates/direction. It is not a shot simulator.
AimHit aim(const Table& table, Vec2 origin, Vec2 direction);
bool valid(const Table& table);
} // namespace billiards
