#pragma once
#include "billiards/eight_ball.hpp"
#include "billiards/practice.h"
#include "billiards/pocket_geometry.hpp"

namespace billiards {
// The existing rack puts the cue on this head string. Opening placement uses
// the near quarter; a foul/timeout ball in hand still uses the whole table.
constexpr double breakPlacementLineY = pocket_geometry::H / 4;
inline bool canRepositionBreakCue(const EightBallState& rules) {
    return rules.breaking && rules.foul == Foul::None && rules.winner < 0;
}
inline bool canPlaceBreakCue(double x, double y) {
    return y <= (practice_physics_version()==5 ? -.5509 : breakPlacementLineY) && practice_can_place(0, x, y);
}
}
