#pragma once

namespace billiards::physics_parameters {
struct Parameters {
    double slidingDeceleration;
    double rollingDeceleration;
    double spinDeceleration;
    double ballImpulseScale;
    double ballFriction;
    double cushionRestitution;
    double cushionFriction;
};

// Keep historical literals and operation order for physics 1-3 replays.
// Physics 4 is intentionally retuned in place for existing online SDKs.
// Old physics-4 instruction replays may no longer reproduce their recorded result.
inline constexpr Parameters legacy{1.962, .30, 12.0, .97, .04, .82, .18};

// pooltool v0.6.0 BallParams / POOL_GENERIC, parameter reference only:
// https://github.com/ekiefl/pooltool/blob/v0.6.0/pooltool/objects/ball/params.py
// Table 3 keeps its own radius. Equal ball mass cancels from our impulse model.
// u_sp = (10 * 2 / 5 / 9) * R; angular deceleration = 5 * u_sp * g / (2 * R).
inline constexpr double gravity = 9.81;
inline constexpr Parameters pooltool{
    .2 * gravity, .01 * gravity, 2.5 * (10.0 * 2 / 5 / 9) * gravity,
    (1.0 + .95) / 2, .05, .85, .2
};

inline const Parameters& forVersion(int physics) {
    return physics == 4 ? pooltool : legacy;
}
}
