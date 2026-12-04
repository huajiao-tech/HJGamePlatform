#pragma once
#include "service.hpp"
#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace worker_test {
namespace wp = billiards::worker::v1;
inline void check(bool value, const char* message) {
    if (!value) { std::fprintf(stderr, "FAIL Worker: %s\n", message); std::exit(1); }
}
inline wp::Snapshot initial(billiards::compute::Service& service) {
    wp::InitializeRequest q;
    auto* v = q.mutable_versions();
    v->set_protocol(2); v->set_physics(5); v->set_table(4); v->set_rules(1);
    v->set_simulation_id(practice_simulation_id());
    wp::Snapshot s;
    check(service.Initialize(nullptr, &q, &s).ok(), "initialize current pose contract");
    return s;
}
inline wp::ExecuteRequest command(const wp::Snapshot& s, double dx=0, double dy=1, double power=.75) {
    wp::ExecuteRequest q;
    q.set_match_id("pose-contract"); q.set_operation_id("shot"); q.set_turn_id(1);
    q.set_actor(s.rules().turn()); q.set_expected_version(s.state_version()); *q.mutable_before()=s;
    auto* shot=q.mutable_shot(); shot->set_dx(dx); shot->set_dy(dy); shot->set_power(power);
    return q;
}
inline void hide(wp::Snapshot& s) {
    s.mutable_rules()->set_breaking(false);
    for(auto& b:*s.mutable_balls()) {
        b.set_active(false); b.set_state(4); b.set_pocket(0); b.set_pocket_path_idx(3);
        b.set_x(0); b.set_y(0); b.set_z(-.4);
    }
}
inline void put(wp::Snapshot& s,int id,double x,double y) {
    auto* b=s.mutable_balls(id); b->set_x(x); b->set_y(y); b->set_z(0);
    b->set_active(true); b->set_state(0); b->set_pocket(-1); b->set_pocket_path_idx(0);
}
inline PracticePose pose(const wp::Ball& b) {
    return {static_cast<int>(b.id()),b.x(),b.y(),b.z(),b.active()?1:0,b.rot().x(),b.rot().y(),b.rot().z(),b.rot().w(),static_cast<int>(b.state()),b.pocket(),static_cast<int>(b.pocket_path_idx())};
}
inline double quant(double value) { return std::floor(value*1e5+.5)/1e5; }
template<class T> inline bool same(const T& b,const PracticePose& p,bool rounded) {
    auto q=[rounded](double x){return rounded?quant(x):x;};
    return b.id()==static_cast<unsigned>(p.id)&&b.x()==q(p.x)&&b.y()==q(p.y)&&b.z()==q(p.z)&&
        b.active()==(p.active!=0)&&b.state()==static_cast<unsigned>(p.state)&&b.pocket()==p.pocket&&
        b.pocket_path_idx()==static_cast<unsigned>(p.pocket_path_idx)&&b.rot().x()==q(p.qx)&&
        b.rot().y()==q(p.qy)&&b.rot().z()==q(p.qz)&&b.rot().w()==q(p.qw);
}
inline void trajectory(const wp::ExecuteResponse& out) {
    check(out.frames_size()>=3&&out.frames_size()<=4096&&out.duration()<=50,"bounded trajectory");
    check(out.frames(0).kind()==wp::SAMPLE&&out.frames(0).time()==0&&out.frames(1).kind()==wp::CUE&&out.frames(1).time()==0,"pre-strike and cue frames");
    double time=-1;
    for(int i=0;i<out.frames_size();++i) {
        const auto& f=out.frames(i);
        check(f.sequence()==static_cast<unsigned>(i+1)&&f.time()>=time&&f.time()<=out.duration()&&std::abs(f.tick()*.005-f.time())<1e-9,"ordered 200Hz clock");
        check(f.balls_size()==16&&f.kind()>=wp::SAMPLE&&f.kind()<=wp::STATE_CHANGE&&f.strength()>=0&&f.strength()<=1,"complete pose/event envelope");
        for(int id=0;id<16;++id) {
            const auto& b=f.balls(id);const auto& r=b.rot();
            check(b.id()==static_cast<unsigned>(id)&&std::isfinite(b.x())&&std::isfinite(b.y())&&std::isfinite(b.z())&&b.active()==(b.state()<=2)&&std::abs(std::sqrt(r.x()*r.x()+r.y()*r.y()+r.z()*r.z()+r.w()*r.w())-1)<1e-4,"finite complete pose");
        }
        time=f.time();
    }
    const auto& last=out.frames(out.frames_size()-1);
    check(last.time()==out.duration()&&(last.kind()==wp::SETTLED||last.kind()==wp::RULE_RESPOT),"settled endpoint");
    std::array<PracticePose,16> exact{};
    for(int id=0;id<16;++id) { exact[id]=pose(out.after().balls(id));check(same(last.balls(id),exact[id],true),"quantized endpoint matches exact checkpoint"); }
    check(practice_restore_pose_settled(5,4,exact.data(),16),"exact endpoint can resume next shot");
}
}
