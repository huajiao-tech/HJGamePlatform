#include "service.hpp"
#include "log.hpp"
#include "billiards/eight_ball.hpp"
#include "billiards/cue_placement.hpp"
#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include "billiards/simulation_id.h"
#include "billiards/pocket_geometry.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <exception>
#include <limits>
#include <string>
namespace billiards::compute {
namespace {
namespace pb = worker::v1;
using grpc::Status;
using grpc::StatusCode;
Status invalid(const char *message) {
  return {StatusCode::INVALID_ARGUMENT, message};
}
Status precondition(const char *message) {
  return {StatusCode::FAILED_PRECONDITION, message};
}
bool versions(const pb::Versions &v) {
  return v.protocol() == 2 && v.rules() == 1 &&
         ((v.physics() == 5 && v.table() == 4 && v.simulation_id() == practice_simulation_id()) ||
          (v.physics() == 4 && v.table() == 3 && v.simulation_id() == BILLIARDS_NATIVE_DEMO_SIMULATION_ID));
}
bool id(const std::string &s) {
  if (s.empty() || s.size() > 128)
    return false;
  for (char c : s)
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.'))
      return false;
  return true;
}
template<class T> void balls(google::protobuf::RepeatedPtrField<T> *out, bool quantized=false) {
  out->Clear();out->Reserve(16);
  const auto *state=practice_poses();
  const auto q=[quantized](double x){return quantized?std::floor(x*1e5+.5)/1e5:x;};
  for(int i=0;i<16;++i){
    const auto &p=state[i];auto *b=out->Add();b->set_id(i);b->set_x(q(p.x));b->set_y(q(p.y));b->set_z(q(p.z));
    b->set_active(p.active!=0);b->set_state(p.state);b->set_pocket(p.pocket);b->set_pocket_path_idx(p.pocket_path_idx);
    auto *r=b->mutable_rot();r->set_x(q(p.qx));r->set_y(q(p.qy));r->set_z(q(p.qz));r->set_w(q(p.qw));
  }
}
void rules(const EightBallState &from, pb::Rules *out) {
  out->set_turn(from.turn);
  out->set_group0(static_cast<int>(from.groups[0]));
  out->set_group1(static_cast<int>(from.groups[1]));
  out->set_breaking(from.breaking);
  out->set_winner(from.winner);
  out->set_foul(static_cast<int>(from.foul));
  out->set_outcome(static_cast<int>(from.outcome));
}
Status load(const pb::Snapshot &snapshot, EightBallState &rule,
            unsigned &mask) {
  if (!snapshot.has_versions() || !versions(snapshot.versions()) ||
      !snapshot.has_rules() || snapshot.balls_size() != 16 ||
      snapshot.state_version() == 0 ||
      snapshot.state_version() >= 9007199254740991ULL)
    return invalid("invalid snapshot envelope");
  const auto &r = snapshot.rules();
  if (r.turn() > 1 || r.group0() > 2 || r.group1() > 2 || r.winner() < -1 ||
      r.winner() > 1 || r.foul() > 6 || r.outcome() > 6)
    return invalid("invalid rules");
  if (!((r.group0() == 0 && r.group1() == 0) ||
        (r.group0() + r.group1() == 3 && r.group0() != 0 && r.group1() != 0)))
    return invalid("inconsistent groups");
  if ((snapshot.phase() != pb::AIM && snapshot.phase() != pb::BALL_IN_HAND &&
       snapshot.phase() != pb::FINISHED) ||
      (r.winner() >= 0) != (snapshot.phase() == pb::FINISHED))
    return invalid("inconsistent phase/winner");
  PracticePose state[16]{};
  unsigned seen = 0;
  mask = 0;
  for (const auto &b : snapshot.balls()) {
    if (b.id() > 15 || (seen & (1U << b.id())) || !std::isfinite(b.x()) ||
        !std::isfinite(b.y()))
      return invalid("invalid ball identity or position");
    seen |= 1U << b.id();
    if(!b.has_rot())return invalid("missing ball rotation");
    state[b.id()]={static_cast<int>(b.id()),b.x(),b.y(),b.z(),b.active()?1:0,b.rot().x(),b.rot().y(),b.rot().z(),b.rot().w(),static_cast<int>(b.state()),b.pocket(),static_cast<int>(b.pocket_path_idx())};
    if (b.active())
      mask |= 1U << b.id();
  }
  if (snapshot.phase() != pb::FINISHED && !(mask & (1U << 8)))
    return invalid("unfinished match has no eight ball");
  if (r.breaking() && (r.group0() != 0 || r.group1() != 0 || mask != 65535))
    return invalid("inconsistent break snapshot");
  if (!practice_restore_pose_settled(snapshot.versions().physics(),
                                snapshot.versions().table(), state, 16))
    return invalid("snapshot is not a valid settled table");
  rule.turn = r.turn();
  rule.groups[0] = static_cast<Group>(r.group0());
  rule.groups[1] = static_cast<Group>(r.group1());
  rule.breaking = r.breaking();
  rule.winner = r.winner();
  rule.foul = static_cast<Foul>(r.foul());
  rule.outcome = static_cast<Outcome>(r.outcome());
  return Status::OK;
}
struct Trace {
  grpc::ServerContext *context;
  pb::ExecuteResponse &result;
  std::chrono::steady_clock::time_point deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(2);
  std::chrono::steady_clock::time_point nextCancellationCheck{};
  enum Failure { None, Cancelled, Budget, Capacity } failure = None;
  bool check() {
    // The synchronous gRPC API polls its completion queue in IsCancelled().
    // Poll at most once per 4 ms, measured AFTER that call returns, rather than
    // once per simulated physics step. Keep checking the hard budget on every
    // observer call; cancellation is observed at the next polling boundary.
    if (context && std::chrono::steady_clock::now() >= nextCancellationCheck) {
      if (context->IsCancelled())
        failure = Cancelled;
      nextCancellationCheck = std::chrono::steady_clock::now() +
                              std::chrono::milliseconds(4);
    }
    if (failure == None && std::chrono::steady_clock::now() >= deadline)
      failure = Budget;
    return failure == None;
  }
  bool frame(double time, int kind, int first, int other) {
    if (!check())
      return false;
    const bool nativeDemo = practice_physics_version() == 4;
    const double hz = nativeDemo ? 240 : 200;
    if (kind == 0 && std::llround(time * hz) % 4 != 0)
      return true;
    if (result.frames_size() >= 4096) {
      failure = Capacity;
      return false;
    }
    auto *f = result.add_frames();
    f->set_sequence(result.frames_size());
    f->set_time(time);
    f->set_kind(static_cast<pb::FrameKind>(kind));
    f->set_ball(first);
    f->set_other(other);
    f->set_tick(nativeDemo ? static_cast<unsigned>(std::ceil(time*hz-1e-9))
                           : static_cast<unsigned>(std::llround(time*hz)));
    f->set_strength(kind==0 ? 0 : std::clamp(practice_last_event_strength(), 0.0, 1.0));
    balls(f->mutable_balls(),true);
    return true;
  }
  Status status() const {
    if (failure == Cancelled)
      return {StatusCode::CANCELLED, "compute cancelled"};
    if (failure == Budget)
      return {StatusCode::DEADLINE_EXCEEDED,
              "compute wall-clock budget exceeded"};
    return {StatusCode::RESOURCE_EXHAUSTED, "trajectory frame budget exceeded"};
  }
  static int observe(double t, int kind, int first, int other, void *opaque) {
    return static_cast<Trace *>(opaque)->frame(t, kind, first, other) ? 1 : 0;
  }
};
struct ObserverScope {
  ~ObserverScope() { practice_set_observer(nullptr, nullptr); }
};
} // namespace
Status Service::Initialize(grpc::ServerContext *context,
                           const pb::InitializeRequest *request,
                           pb::Snapshot *output) {
  const auto initialize = [&]() -> Status {
  std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
  if (!lock.owns_lock())
    return {StatusCode::ABORTED, "worker busy"};
  if (context && context->IsCancelled())
    return {StatusCode::CANCELLED, "request cancelled"};
  if (!request->has_versions() || !versions(request->versions()))
    return invalid("unsupported versions");
  practice_reset_config(request->versions().physics(),
                        request->versions().table());
  pb::Snapshot result;
  *result.mutable_versions() = request->versions();
  result.set_state_version(1);
  result.set_phase(pb::AIM);
  rules(EightBallState{}, result.mutable_rules());
  balls(result.mutable_balls());
  *output = std::move(result);
  return Status::OK;
  };
  Status result;
  try {
    result = initialize();
  } catch (...) {
    result = {StatusCode::INTERNAL, "initialize exception"};
  }
  if (!result.ok()) {
    diag::Line event("initialize_result", "WARN");
    event.add("outcome", "error");
    event.integer("grpcStatus", static_cast<unsigned>(result.error_code()));
    event.emit();
  }
  return result;
}
Status Service::Execute(grpc::ServerContext *context,
                        const pb::ExecuteRequest *request,
                        pb::ExecuteResponse *output) {
  const auto started = std::chrono::steady_clock::now();
  const auto execute = [&]() -> Status {
  std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
  if (!lock.owns_lock())
    return {StatusCode::ABORTED, "worker busy"};
  if (context && context->IsCancelled())
    return {StatusCode::CANCELLED, "request cancelled"};
  if (request->ByteSizeLong() > 16384 || !id(request->match_id()) ||
      !id(request->operation_id()) || request->turn_id() == 0 ||
      request->actor() > 1 || !request->has_before())
    return invalid("invalid command envelope");
  if (request->expected_version() != request->before().state_version())
    return precondition("stale state version");
  EightBallState rule{};
  unsigned mask = 0;
  auto status = load(request->before(), rule, mask);
  if (!status.ok())
    return status;
  if (request->before().phase() == pb::FINISHED)
    return precondition("match finished");
  if (!request->has_resignation() &&
      request->actor() != static_cast<unsigned>(rule.turn))
    return precondition("wrong actor");
  pb::ExecuteResponse result;
  result.set_match_id(request->match_id());
  result.set_operation_id(request->operation_id());
  result.set_turn_id(request->turn_id());
  result.set_expected_version(request->expected_version());
  auto phase = request->before().phase();
  try {
    if (request->has_shot()) {
      if (phase != pb::AIM)
        return precondition("place cue ball before shooting");
      Trace trace{context, result};
      ObserverScope observer;
      if(!trace.frame(0,pb::SAMPLE,-1,-1))return trace.status();
      practice_set_observer(Trace::observe, &trace);
      const auto &shot = request->shot();
      if (!practice_shoot_rule_spin(shot.dx(), shot.dy(), shot.power(), shot.top(),
                               shot.side(), rule.breaking ? 1 : 0))
        return trace.failure != Trace::None ? trace.status()
                                            : invalid("invalid shot");
      int steps = 0;
      const int maxSteps = practice_physics_version() == 4 ? 12000 : 10000;
      while (practice_moving() && steps < maxSteps) {
        practice_step();
        ++steps;
        if (trace.failure != Trace::None)
          return trace.status();
        if (practice_fault())
          return {StatusCode::INTERNAL, "shared physics fault"};
      }
      if (practice_moving())
        return {StatusCode::RESOURCE_EXHAUSTED,
                "simulation step budget exceeded"};
      // Use the core's event clock as the one authoritative playback endpoint.
      // Recomputing steps / 200 can differ by one ULP from steps * .005.
      if (result.frames_size() == 0 ||
          result.frames(result.frames_size() - 1).kind() != pb::SETTLED)
        return {StatusCode::INTERNAL, "missing settled trajectory endpoint"};
      result.set_duration(result.frames(result.frames_size() - 1).time());
      practice_set_observer(nullptr, nullptr);
      const auto &facts = *practice_facts();
      ShotFacts f{};
      f.firstContact = facts.first_contact;
      f.railAfterContact = facts.rail_after_contact;
      f.objectRails = facts.object_rails;
      f.pocketMask = facts.pocket_mask;
      f.pocketCount = facts.pocket_count;
      for (int i = 0; i < f.pocketCount; i++)
        f.pocketOrder[i] = facts.pocket_order[i];
      const auto ruling = ruleEightBall(rule, mask, f);
      rule = ruling.state;
      phase = rule.winner >= 0    ? pb::FINISHED
              : ruling.ballInHand ? pb::BALL_IN_HAND
                                  : pb::AIM;
      auto *pf = result.mutable_facts();
      pf->set_first_contact(f.firstContact);
      pf->set_rail_after_contact(f.railAfterContact);
      pf->set_object_rails(f.objectRails);
      pf->set_pocket_mask(f.pocketMask);
      for (int i = 0; i < f.pocketCount; i++)
        pf->add_pocket_order(f.pocketOrder[i]);
      result.set_respot_eight(ruling.respotEight);
      if (ruling.respotEight) {
        const bool nativeDemo = practice_physics_version() == 4;
        if (!practice_respot(8, nativeDemo ? 1.27/2 : 0, nativeDemo ? 2.54*.70 : .4785))
          return {StatusCode::INTERNAL, "cannot respot eight"};
        if (!trace.frame(result.duration(), pb::RULE_RESPOT, 8, -1))
          return trace.status();
      }
    } else if (request->has_placement()) {
      const bool opening = phase == pb::AIM && canRepositionBreakCue(rule);
      if (phase != pb::BALL_IN_HAND && !opening)
        return precondition("not ball in hand or opening placement");
      const bool nativeDemo = practice_physics_version() == 4;
      const double x = request->placement().x() + (nativeDemo ? 1.27/2 : 0);
      const double y = request->placement().y() + (nativeDemo ? 2.54/2 : 0);
      if (opening && !canPlaceBreakCue(x, y))
        return invalid("opening cue placement must be behind the head string");
      if (!practice_place_ball(0, x, y))
        return invalid("illegal cue placement");
      phase = pb::AIM;
    } else if (request->has_resignation()) {
      rule.winner = 1 - static_cast<int>(request->actor());
      rule.outcome = Outcome::Resign;
      phase = pb::FINISHED;
    } else if (request->has_timeout()) {
      rule.turn = 1 - rule.turn;
      rule.foul = Foul::Timeout;
      rule.outcome = Outcome::Foul;
      phase = pb::BALL_IN_HAND;
    } else
      return invalid("missing command");
    if (context && context->IsCancelled())
      return {StatusCode::CANCELLED, "request cancelled"};
    auto *after = result.mutable_after();
    *after->mutable_versions() = request->before().versions();
    after->set_state_version(request->expected_version() + 1);
    after->set_phase(phase);
    rules(rule, after->mutable_rules());
    balls(after->mutable_balls());
    if (result.ByteSizeLong() > 8 * 1024 * 1024)
      return {StatusCode::RESOURCE_EXHAUSTED, "response byte budget exceeded"};
    *output = std::move(result);
    return Status::OK;
  } catch (const std::exception &) {
    practice_set_observer(nullptr, nullptr);
    return {StatusCode::RESOURCE_EXHAUSTED, "compute allocation failed"};
  }
  };
  Status result;
  try {
    result = execute();
  } catch (...) {
    result = {StatusCode::INTERNAL, "unhandled compute exception"};
  }
  if (result.ok() && request && !diag::sampled(request->operation_id(), diag::successSamplePercent()))
    return result;
  diag::Line event("execute_result", result.ok() ? "INFO" : "WARN");
  if (request) {
    if (id(request->operation_id())) event.add("operationId", request->operation_id());
    if (id(request->match_id())) event.add("matchId", request->match_id());
    event.integer("turnId", request->turn_id());
    const char *kind = request->has_shot() ? "shot" : request->has_placement() ? "place" :
                       request->has_resignation() ? "resign" : request->has_timeout() ? "timeout" : "unknown";
    event.add("kind", kind);
  }
  event.add("outcome", result.ok() ? "ok" : "error");
  event.integer("grpcStatus", static_cast<unsigned>(result.error_code()));
  const auto duration = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started);
  event.number("computeMs", duration.count());
  if (result.ok() && output) {
    event.integer("frames", static_cast<unsigned>(output->frames_size()));
    event.integer("bytes", output->ByteSizeLong());
  } else if (!result.ok()) {
    const auto &message = result.error_message();
    const char *code = message == "worker busy" ? "worker_busy" :
                       message == "request cancelled" ? "cancelled" :
                       message == "shared physics fault" ? "physics_fault" :
                       message == "simulation step budget exceeded" ? "step_budget" :
                       message == "missing settled trajectory endpoint" ? "trajectory_missing" :
                       message == "compute allocation failed" ? "allocation_failed" :
                       message == "unhandled compute exception" ? "unhandled_exception" :
                       result.error_code() == StatusCode::RESOURCE_EXHAUSTED ? "budget_exceeded" :
                       result.error_code() == StatusCode::FAILED_PRECONDITION ? "precondition" :
                       result.error_code() == StatusCode::INVALID_ARGUMENT ? "invalid_request" : "compute_failed";
    event.add("errorCode", code);
  }
  event.emit();
  return result;
}
} // namespace billiards::compute
