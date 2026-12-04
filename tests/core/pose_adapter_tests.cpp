#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include "billiards/match.h"
#include <array>
// Contract assertions must run in Release builds too.
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <cmath>
#include <iostream>
namespace {
int count=0,lastKind=-1;double lastTime=0;bool struck=false;
int observe(double t,int kind,int,int,void*){
    assert(t>=lastTime);lastTime=t;lastKind=kind;++count;
    assert(std::abs(t/.005-std::round(t/.005))<1e-8);
    const auto* p=practice_poses();for(int i=0;i<16;i++)assert(p[i].active==(p[i].state<=2));
    if(kind==1){struck=true;assert(t==0);assert(p[0].state==2);assert(practice_last_event_strength()==.75);}
    return 1;
}
}
int main(){
    assert(practice_reset_config(5,4));assert(practice_step_seconds()==.005);
    std::array<PracticePose,16> before{};for(int i=0;i<16;i++)before[i]=practice_poses()[i];
    assert(practice_restore_pose_settled(5,4,before.data(),16));
    auto bad=before;bad[0].qw=0;assert(!practice_restore_pose_settled(5,4,bad.data(),16));assert(practice_poses()[0].qw==1);
    practice_set_observer(observe,nullptr);assert(practice_shoot_rule_spin(.04,1,.75,.2,-.1,1));assert(struck);
    int ticks=0;while(practice_moving()&&ticks<10000){practice_step();practice_clear_events();++ticks;}
    assert(!practice_fault());assert(!practice_moving());assert(lastKind==5);assert(count<4096);
    std::array<PracticePose,16> ending{};for(int i=0;i<16;i++)ending[i]=practice_poses()[i];
    assert(practice_restore_pose_settled(5,4,ending.data(),16));
    match_reset();assert(practice_physics_version()==5);assert(match_ready(0,1)==1);assert(match_ready(1,1)==1);
    assert(match_meta()[14]==30);for(int i=0;i<5999;i++)match_step();assert(match_meta()[0]==1);match_step();assert(match_meta()[0]==3);assert(match_meta()[1]==1);
    std::cout<<"200Hz ABI, exact restore, cue/settled observers, 30s timeout passed; shot ticks="<<ticks<<" frames="<<count<<'\n';
}
