#include "billiards/practice.h"
#include "service.hpp"
#include "log.hpp"
#include "test_support.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
namespace wp = billiards::worker::v1;
void check(bool v, const char *m) {
  if (!v) {
    std::fprintf(stderr, "FAIL %s\n", m);
    std::exit(1);
  }
}
wp::ExecuteRequest command(const wp::Snapshot &s) {
  wp::ExecuteRequest q;
  q.set_match_id("test-room");
  q.set_operation_id("op-1");
  q.set_turn_id(1);
  q.set_actor(s.rules().turn());
  q.set_expected_version(s.state_version());
  *q.mutable_before() = s;
  return q;
}
int main() {
  check(billiards::compute::diag::sampled("operation-5", 1) &&
            !billiards::compute::diag::sampled("op-1", 1) &&
            billiards::compute::diag::sampled("op-1", 100),
        "Worker success sampling matches Go hash vectors");
  billiards::compute::Service worker;
  wp::InitializeRequest init;
  auto *v = init.mutable_versions();
  v->set_protocol(2); v->set_simulation_id(practice_simulation_id());
  v->set_physics(5);
  v->set_rules(1);
  v->set_table(4);
  wp::Snapshot initial;
  check(worker.Initialize(nullptr, &init, &initial).ok() &&
            initial.balls_size() == 16 && initial.rules().winner() == -1,
        "initialize from real core");
  {
    auto place = command(initial);
    place.mutable_placement()->set_x(.2);
    place.mutable_placement()->set_y(-.5509);
    wp::ExecuteResponse placed;
    check(worker.Execute(nullptr, &place, &placed).ok() &&
              placed.after().phase() == wp::AIM && placed.after().rules().breaking() &&
              placed.after().balls(0).x() == .2 && placed.after().balls(0).y() == -.5509 &&
              placed.after().state_version() == initial.state_version() + 1 && placed.frames_size() == 0,
          "opening head-string placement preserves aiming and rack");
    auto repeat = command(placed.after());
    repeat.mutable_placement()->set_x(-.2); repeat.mutable_placement()->set_y(-.7);
    check(worker.Execute(nullptr, &repeat, &placed).ok() && placed.after().balls(0).x() == -.2,
          "opening cue can be repositioned repeatedly");
    wp::ExecuteResponse rejected;
    repeat.set_expected_version(initial.state_version());
    check(worker.Execute(nullptr, &repeat, &rejected).error_code() == grpc::StatusCode::FAILED_PRECONDITION,
          "stale placement rejected");
    place.set_actor(1);
    check(!worker.Execute(nullptr, &place, &rejected).ok(), "opponent cannot place break cue");
    place.set_actor(0);
    for (double y : {-.550899, 0.0, std::numeric_limits<double>::quiet_NaN()}) {
      place.mutable_placement()->set_y(y);
      check(worker.Execute(nullptr, &place, &rejected).error_code() == grpc::StatusCode::INVALID_ARGUMENT && rejected.frames_size() == 0,
            "opening placement outside head string rejected without trajectory");
    }
    place.mutable_placement()->set_y(-.7); place.mutable_placement()->set_x(.47);
    check(!worker.Execute(nullptr, &place, &rejected).ok(), "opening placement still validates rail geometry");
    place = command(initial); place.mutable_before()->mutable_rules()->set_breaking(false);
    place.mutable_placement()->set_x(.2); place.mutable_placement()->set_y(.4);
    check(worker.Execute(nullptr, &place, &rejected).error_code() == grpc::StatusCode::FAILED_PRECONDITION,
          "ordinary aiming cannot reposition cue");
    auto strike = command(placed.after());
    strike.mutable_shot()->set_dy(1); strike.mutable_shot()->set_power(.8);
    check(worker.Execute(nullptr, &strike, &rejected).ok() &&
              rejected.frames(0).balls(0).x() == -.2 && rejected.frames(0).balls(0).y() == -.7,
          "opening trajectory starts at confirmed cue position");
  }
  auto before = initial;
  before.mutable_rules()->set_breaking(false);
  worker_test::hide(before);
  worker_test::put(before, 8, .1, .4);
  worker_test::put(before, 0, -.25, 0);
  worker_test::put(before, 1, -.40, 0);
  auto q = command(before);
  q.mutable_shot()->set_dx(-1);
  q.mutable_shot()->set_power(.65);
  wp::ExecuteResponse out;
  check(worker.Execute(nullptr, &q, &out).ok(), "calculate shot");
  check(out.after().rules().group0() == 1 && out.after().rules().turn() == 0 &&
            (out.facts().pocket_mask() & 2),
        "same rule module assigns legal pot and continuation");
  check(out.frames_size() > 2 && out.frames_size() < 4096 &&
            out.frames(0).kind() == wp::SAMPLE && out.frames(0).time() == 0,
        "bounded trajectory begins on cue");
  bool pocket = false;
  double last = -1;
  for (int i = 0; i < out.frames_size(); i++) {
    const auto &f = out.frames(i);
    check(f.sequence() == static_cast<unsigned>(i + 1) && f.time() >= last &&
              f.balls_size() == 16,
          "complete ordered trajectory");
    last = f.time();
    if (f.kind() == wp::POCKET && f.ball() == 1) {
      pocket = true;
      check(!f.balls(1).active() && f.balls(1).state() == 3 && f.balls(1).pocket() == 4,
            "drop frame captures actual pocket time/position");
    }
  }
  check(pocket && last == out.duration() &&
            out.frames(out.frames_size() - 1).kind() == wp::SETTLED,
        "settled endpoint retained");
  wp::ExecuteResponse same;
  check(worker.Execute(nullptr, &q, &same).ok() &&
            out.SerializeAsString() == same.SerializeAsString(),
        "stateless identical request has same trajectory/result");
  auto invalid = q;
  invalid.set_expected_version(99);
  wp::ExecuteResponse denied;
  check(worker.Execute(nullptr, &invalid, &denied).error_code() ==
                grpc::StatusCode::FAILED_PRECONDITION &&
            denied.frames_size() == 0,
        "stale request emits no partial output");
  invalid = q;
  invalid.mutable_shot()->set_top(1);
  invalid.mutable_shot()->set_side(1);
  check(worker.Execute(nullptr, &invalid, &denied).error_code() ==
            grpc::StatusCode::INVALID_ARGUMENT,
        "invalid tip rejected");
  invalid = q;
  invalid.mutable_before()->mutable_balls(0)->set_x(
      std::numeric_limits<double>::quiet_NaN());
  check(worker.Execute(nullptr, &invalid, &denied).error_code() ==
            grpc::StatusCode::INVALID_ARGUMENT,
        "NaN snapshot rejected");
  invalid = q;
  invalid.mutable_before()->mutable_balls(1)->set_id(0);
  check(worker.Execute(nullptr, &invalid, &denied).error_code() ==
            grpc::StatusCode::INVALID_ARGUMENT,
        "duplicate ball id rejected");
  q = command(initial);
  q.mutable_timeout();
  check(worker.Execute(nullptr, &q, &out).ok() &&
            out.after().phase() == wp::BALL_IN_HAND &&
            out.after().rules().turn() == 1 && out.frames_size() == 0,
        "server timeout uses shared rule state");
  q = command(out.after());
  q.mutable_shot()->set_dy(1);
  q.mutable_shot()->set_power(.5);
  check(worker.Execute(nullptr, &q, &denied).error_code() ==
            grpc::StatusCode::FAILED_PRECONDITION,
        "cannot shoot before placing");
  q.clear_shot();
  q.mutable_placement()->set_x(.2);
  q.mutable_placement()->set_y(.1);
  check(worker.Execute(nullptr, &q, &out).ok() &&
            out.after().phase() == wp::AIM,
        "legal free-ball placement");
  q = command(out.after());
  q.set_actor(0);
  q.mutable_resignation();
  check(worker.Execute(nullptr, &q, &out).ok() &&
            out.after().rules().winner() == 1 &&
            out.after().phase() == wp::FINISHED,
        "other player can resign");
  q = command(out.after());
  q.mutable_timeout();
  check(worker.Execute(nullptr, &q, &denied).error_code() ==
            grpc::StatusCode::FAILED_PRECONDITION,
        "finished game immutable");
  initial = worker_test::initial(worker);
  q = command(initial); q.mutable_shot()->set_dy(1); q.mutable_shot()->set_power(1);
  check(worker.Execute(nullptr, &q, &out).ok(), "current full break");
  worker_test::trajectory(out);
  check(out.after().versions().physics() == 5 && out.after().versions().table() == 4,
        "current authoritative mode");
  for (int physics : {1, 2, 3, 4}) {
    auto retired = init;
    retired.mutable_versions()->set_protocol(1);
    retired.mutable_versions()->set_physics(physics);
    retired.mutable_versions()->set_table(physics == 4 ? 3 : physics == 1 ? 1 : 2);
    wp::Snapshot rejected;
    check(worker.Initialize(nullptr, &retired, &rejected).error_code() == grpc::StatusCode::INVALID_ARGUMENT,
          "retired RPC modes fail explicitly; historical core replays are tested separately");
  }
  init.mutable_versions()->set_table(3);
  check(!worker.Initialize(nullptr, &init, &initial).ok(), "mixed physics/table rejected");
  std::puts("PASS Worker: real core, complete trajectory/pocket endpoint, "
            "rules, pure retry, invalid snapshots, turn/version/phase guards, "
            "placement/timeout/resignation");
}
