#include "test_support.hpp"
#include "billiards/eight_ball.hpp"
namespace {
using namespace worker_test;
const double wells[6][2]={{-.504,.984},{.504,.984},{.504,-.984},{-.504,-.984},{-.537,0},{.537,0}};
wp::ExecuteRequest fixture(billiards::compute::Service& service,int pocket,int target=1,bool legal=true) {
    auto s=initial(service);hide(s);s.mutable_rules()->set_group0(1);s.mutable_rules()->set_group1(2);
    const double dx=(wells[pocket][0]<0?-1:1)*(pocket<4?std::sqrt(.5):1);
    const double dy=pocket<4?(wells[pocket][1]<0?-1:1)*std::sqrt(.5):0;
    put(s,8,.15,-.3);put(s,9,-.2,-.3);
    put(s,target,wells[pocket][0]-dx*.16,wells[pocket][1]-dy*.16);
    put(s,0,s.balls(target).x()-dx*.1,s.balls(target).y()-dy*.1);
    if(target==8&&!legal)put(s,1,0,.3);
    return command(s,dx,dy,.4);
}
void pocketTrace(const wp::ExecuteResponse& out,int id,int pocket) {
    trajectory(out);int count=0;bool falling=false,hidden=false;
    for(const auto& f:out.frames()) {
        const auto& b=f.balls(id);
        if(f.kind()==wp::POCKET&&f.ball()==id){++count;check(b.state()==3&&!b.active()&&b.pocket()==pocket,"pocket begins Falling");}
        falling=falling||b.state()==3;hidden=hidden||b.state()==4;
    }
    check(count==1&&falling&&hidden&&(out.facts().pocket_mask()&(1U<<id)),"one pocket with full Falling/InPocket tail");
}
}
int main() {
    billiards::compute::Service service;
    for(int pocket=0;pocket<6;++pocket) {
        const auto q=fixture(service,pocket);wp::ExecuteResponse out,retry;
        check(service.Execute(nullptr,&q,&out).ok(),"six-mouth contact shot");pocketTrace(out,1,pocket);
        check(out.facts().first_contact()==1&&out.after().rules().foul()==0&&out.after().rules().turn()==0,"legal continuation");
        check(service.Execute(nullptr,&q,&retry).ok()&&retry.SerializeAsString()==out.SerializeAsString(),"deterministic full-pose retry");
    }
    for(bool legal:{true,false}) {
        const auto q=fixture(service,5,8,legal);wp::ExecuteResponse out;
        check(service.Execute(nullptr,&q,&out).ok(),"black-ball shot");pocketTrace(out,8,5);
        check(out.after().phase()==wp::FINISHED&&out.after().rules().winner()==(legal?0:1),"legal/illegal eight ruling");
    }
    auto s=initial(service);hide(s);put(s,0,.377,0);put(s,8,0,.4);
    auto q=command(s,1,0,.4);wp::ExecuteResponse out;
    check(service.Execute(nullptr,&q,&out).ok(),"scratch shot");pocketTrace(out,0,5);
    check(out.after().rules().foul()==static_cast<unsigned>(billiards::Foul::Scratch)&&out.after().phase()==wp::BALL_IN_HAND&&out.after().balls(0).active(),"scratch respot after complete tail");
    s=initial(service);hide(s);put(s,0,0,-.4);put(s,1,-.39,.87);put(s,8,.15,.3);
    q=command(s,1,0,.05);
    check(service.Execute(nullptr,&q,&out).ok()&&out.after().balls(1).active()&&out.facts().pocket_mask()==0,"unrelated shot does not credit stationary target");
    q.mutable_before()->mutable_balls(1)->set_state(3);q.mutable_before()->mutable_balls(1)->set_active(false);q.mutable_before()->mutable_balls(1)->set_pocket(0);
    check(!service.Execute(nullptr,&q,&out).ok(),"Falling is not a settled checkpoint");
    std::puts("PASS Worker six pockets, full pose tails, exact restore, retry, eight and scratch rules");
}
