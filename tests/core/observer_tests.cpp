#include "billiards/practice.h"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
namespace {
void check(bool v, const char *m) {
  if (!v) {
    std::fprintf(stderr, "FAIL %s\n", m);
    std::exit(1);
  }
}
struct Capture {
  int kinds[6]{};
  int total = 0, abortAt = 0;
  double time = -1;
  bool single = true;
};
int observe(double time, int kind, int, int, void *opaque) {
  auto &c = *static_cast<Capture *>(opaque);
  check(kind >= 0 && kind <= 5, "known trajectory event");
  if (c.single)
    check(time + 1e-12 >= c.time, "monotonic within-shot time");
  c.time = time;
  c.kinds[kind]++;
  c.total++;
  for (int i = 0; i < 80; i++)
    check(std::isfinite(practice_state()[i]),
          "observer reads finite complete state");
  return !c.abortAt || c.total < c.abortAt;
}
std::array<double, 80> snapshot() {
  std::array<double, 80> b{};
  for (int i = 0; i < 80; i++)
    b[i] = practice_state()[i];
  return b;
}
void settle() {
  for (int i = 0; i < 12000 && practice_moving(); i++) {
    practice_step();
    check(!practice_fault(), "valid compute");
  }
  check(!practice_moving(), "bounded settle");
}
} // namespace
int main() {
  practice_reset_config(3,2);
  const auto initial = snapshot();
  Capture c;
  practice_set_observer(observe, &c);
  practice_shoot(0, 1, .95);
  settle();
  check(c.kinds[1] == 1 && c.kinds[2] > 0 && c.kinds[3] > 0 && c.kinds[5] == 1,
        "cue/contact/cushion/settled trace captured");
  const auto final = snapshot();
  practice_set_observer(nullptr, nullptr);
  practice_reset_config(3,2);
  practice_shoot(0, 1, .95);
  settle();
  check(final == snapshot(), "observation does not alter physics");
  auto bad = initial;
  bad[5] = std::numeric_limits<double>::quiet_NaN();
  check(!practice_restore_settled(2, 2, bad.data(), 80) && snapshot() == final,
        "nonfinite restore is atomic");
  bad = initial;
  bad[2] = .1;
  check(!practice_restore_settled(2, 2, bad.data(), 80) && snapshot() == final,
        "moving snapshot rejected atomically");
  bad = initial;
  bad[5] = bad[0];
  bad[6] = bad[1];
  check(!practice_restore_settled(2, 2, bad.data(), 80),
        "overlapping snapshot rejected");
  check(practice_restore_settled(2, 2, initial.data(), 80) &&
            snapshot() == initial,
        "restore trusted checkpoint");
  auto ballInHand = initial;
  ballInHand[4] = 0;
  check(practice_restore_settled(2, 2, ballInHand.data(), 80) &&
            snapshot() == ballInHand,
        "restore authoritative ball-in-hand checkpoint with pocketed cue");
  check(practice_reset_config(4, 3), "current match version is supported");
  auto currentBallInHand = snapshot();
  currentBallInHand[4] = 0;
  check(practice_restore_settled(4, 3, currentBallInHand.data(), 80) &&
            snapshot() == currentBallInHand,
        "restore current match ball-in-hand checkpoint");
  auto invalidCue = currentBallInHand;
  invalidCue[4] = 2;
  check(!practice_restore_settled(4, 3, invalidCue.data(), 80) &&
            snapshot() == currentBallInHand,
        "invalid cue activation is rejected atomically");
  check(practice_restore_settled(2, 2, initial.data(), 80) &&
            snapshot() == initial,
        "restore initial state before observer cancellation");
  Capture cancel;
  cancel.abortAt = 3;
  practice_set_observer(observe, &cancel);
  practice_shoot(0, 1, .95);
  while (practice_moving() && !practice_fault())
    practice_step();
  check(practice_fault() == 4 && cancel.total == 3,
        "observer cancels compute explicitly");
  const auto stopped = snapshot();
  practice_step();
  check(stopped == snapshot(), "aborted compute cannot continue");
  check(practice_restore_settled(2, 2, initial.data(), 80),
        "restore recovers after cancellation");
  practice_shoot(0, 1, .95);
  settle();
  check(cancel.total == 3, "restore detaches stale observer");
  for (int i = 0; i < 100; i++) {
    practice_reset_config(3,2);
    practice_shoot_spin(std::sin(i), std::cos(i), .02 + .98 * (i % 9) / 8,
                        .8 * std::cos(i * .7), .8 * std::sin(i * .7));
    settle();
    const auto state = snapshot();
    check(practice_restore_settled(2, 2, state.data(), 80) &&
              state == snapshot(),
          "physical settled samples including pocket shelves restore");
  }
  practice_reset_config(3,2);
  Capture many;
  many.single = false;
  practice_set_observer(observe, &many);
  for (int i = 0; i < 70; i++) {
    auto *b = const_cast<double *>(practice_state());
    for (int j = 0; j < 80; j++)
      b[j] = 0;
    b[0] = .6;
    b[1] = .6;
    b[4] = 1;
    practice_shoot(1, 0, .03);
    settle();
  }
  check(practice_events_dropped() > 0 && many.kinds[1] == 70 &&
            many.kinds[5] == 70,
        "trajectory callback cannot lose events when sound queue overflows");
  practice_set_observer(nullptr, nullptr);
  check(practice_restore_settled(2, 2, practice_state(), 80),
        "borrowed self-restore is safe");
  std::puts(
      "PASS complete synchronous observer, cancellation/detach, atomic settled "
      "restore, 100 physical snapshots, sound overflow independence");
}
