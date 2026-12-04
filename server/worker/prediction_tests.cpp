#include "test_support.hpp"
namespace {
using namespace worker_test;
struct Replay {
    const wp::ExecuteResponse& expected;int index=0;
    static int observe(double time,int kind,int ball,int other,void* context) {
        auto& r=*static_cast<Replay*>(context);
        if(kind==0&&std::llround(time*200)%4!=0)return 1;
        check(r.index<r.expected.frames_size(),"no extra replay frame");
        const auto& f=r.expected.frames(r.index++);
        check(f.time()==time&&static_cast<int>(f.kind())==kind&&f.ball()==ball&&f.other()==other,"same ordered core events");
        check(f.strength()==(kind==0?0:practice_last_event_strength()),"same audio strength");
        const auto* poses=practice_poses();
        for(int id=0;id<16;++id)check(same(f.balls(id),poses[id],true),"same quantized xyz/quaternion/state");
        return 1;
    }
};
}
int main() {
    billiards::compute::Service service;
    const auto before=initial(service);
    for(int example=0;example<6;++example) {
        auto q=command(before,example==5?.04:0,1,example==2?.65:.75);
        q.mutable_shot()->set_top(example==1?.4:0);q.mutable_shot()->set_side(example==1?-.3:0);
        if(example==2||example==4)q.mutable_before()->mutable_rules()->set_breaking(false);
        wp::ExecuteResponse out;check(service.Execute(nullptr,&q,&out).ok(),"current Worker execute");trajectory(out);
        std::array<PracticePose,16> poses{};
        for(int id=0;id<16;++id)poses[id]=pose(q.before().balls(id));
        check(practice_restore_pose_settled(5,4,poses.data(),16),"restore exact independent replay start");
        Replay replay{out};Replay::observe(0,0,-1,-1,&replay);practice_set_observer(Replay::observe,&replay);
        const auto& shot=q.shot();
        check(practice_shoot_rule_spin(shot.dx(),shot.dy(),shot.power(),shot.top(),shot.side(),q.before().rules().breaking()),"replay shot");
        int ticks=0;while(practice_moving()&&ticks<10000){practice_step();++ticks;}
        practice_set_observer(nullptr,nullptr);
        check(!practice_moving()&&!practice_fault(),"complete replay within budget");
        if(out.respot_eight()){check(practice_respot(8,0,.4785),"eight respot");Replay::observe(out.duration(),6,8,-1,&replay);}
        check(replay.index==out.frames_size(),"all authoritative frames matched");
        for(int id=0;id<16;++id)check(same(out.after().balls(id),practice_poses()[id],false),"exact endpoint matched");
    }
    std::puts("PASS full-pose core replay equals Worker frames and exact checkpoints; historical Native prediction is covered by core tests");
}
