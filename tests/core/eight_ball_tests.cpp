#include "billiards/eight_ball.hpp"
#include "billiards/cue_placement.hpp"
#include "billiards/table.hpp"
#include "billiards/match.h"
#include "billiards/practice.h"
#include <cassert>
#include <cmath>
#include <iostream>
#include <limits>
#include <vector>
using namespace billiards;
ShotFacts facts(int first,unsigned pockets=0,bool rail=true,unsigned rails=0){
    ShotFacts f{};f.firstContact=first;f.pocketMask=pockets;f.railAfterContact=rail;f.objectRails=rails;
    for(int i=0;i<16;++i)if(pockets&(1U<<i))f.pocketOrder[f.pocketCount++]=i;return f;
}
void rulesTests(){
    EightBallState s{};
    auto r=ruleEightBall(s,0xffff,facts(1,0,false,0x1e));
    assert(r.state.turn==1&&!r.state.breaking&&!r.ballInHand);
    r=ruleEightBall(s,0xffff,facts(1,2));assert(r.state.turn==0&&r.state.groups[0]==Group::Open);
    r=ruleEightBall(s,0xffff,facts(1,0,true,0x0e));assert(r.state.foul==Foul::IllegalBreak&&r.ballInHand);
    r=ruleEightBall(s,0xffff,facts(1,0x100));assert(r.respotEight&&r.state.winner==-1&&r.state.turn==1);
    r=ruleEightBall(s,0xffff,facts(1,0x101));assert(r.respotEight&&r.ballInHand&&r.state.winner==-1);
    s.breaking=false;
    auto f=facts(9,(1U<<9)|2);f.pocketOrder[0]=9;f.pocketOrder[1]=1;
    r=ruleEightBall(s,0xffff,f);assert(r.state.groups[0]==Group::Stripe&&r.state.groups[1]==Group::Solid&&r.state.turn==0);
    r=ruleEightBall(s,0xffff,facts(1,3));assert(r.state.groups[0]==Group::Open&&r.state.foul==Foul::Scratch);
    r=ruleEightBall(s,0xffff,facts(8));assert(r.state.foul==Foul::WrongFirst);
    r=ruleEightBall(s,0xffff,facts(-1));assert(r.state.foul==Foul::NoContact);
    r=ruleEightBall(s,0xffff,facts(1,0,false));assert(r.state.foul==Foul::NoRail);
    s.groups[0]=Group::Solid;s.groups[1]=Group::Stripe;
    r=ruleEightBall(s,0xffff,facts(1,2));assert(r.state.outcome==Outcome::Continue&&r.state.turn==0);
    r=ruleEightBall(s,0xffff,facts(1,1U<<9));assert(r.state.turn==1&&!r.ballInHand);
    r=ruleEightBall(s,0xffff,facts(9,2));assert(r.state.foul==Foul::WrongFirst&&r.ballInHand);
    r=ruleEightBall(s,0xffff,facts(1,0x100));assert(r.state.winner==1&&r.state.outcome==Outcome::Loss);
    r=ruleEightBall(s,0xff00|3,facts(1,0x102));assert(r.state.winner==1); // last own + black together loses
    r=ruleEightBall(s,0xff01,facts(8,0x100));assert(r.state.winner==0&&r.state.outcome==Outcome::Win);
    r=ruleEightBall(s,0xff01,facts(8,0x101));assert(r.state.winner==1&&r.state.foul==Foul::Scratch);
    r=ruleEightBall(s,0xff01,facts(9,0x100));assert(r.state.winner==1&&r.state.foul==Foul::WrongFirst);
    s.turn=1;
    r=ruleEightBall(s,0x1ff,facts(8,0x100));assert(r.state.winner==1);
    s=r.state;r=ruleEightBall(s,0,facts(-1,1));assert(r.state.winner==1&&r.state.outcome==Outcome::Win);
}
void tickUntil(int target){for(int i=0;i<12000&&match_meta()[0]!=target;++i)match_step();assert(match_meta()[0]==target);}
void openingPlacementTests(){
    for(int table : {2,3}) {
        assert(match_reset_config(table==3?4:3,table));
        assert(!match_can_place(.4,.4));
        match_ready(0,1);match_ready(1,1);
        for(int i=0;i<240;++i)match_step();
        const double v=match_meta()[8],remaining=match_meta()[14];
        const double x=practice_state()[0],y=practice_state()[1];
        for(auto p : {Vec2{.4,.636},Vec2{0,.3},Vec2{.01,.01},Vec2{NAN,.3},Vec2{.4,INFINITY}}) {
            assert(!match_can_place(p.x,p.y));
            assert(match_place(0,v,p.x,p.y)==-4);
            assert(match_meta()[8]==v&&practice_state()[0]==x&&practice_state()[1]==y);
        }
        assert(match_place(1,v,.4,.4)==-2&&match_place(0,v-1,.4,.4)==-3);
        assert(match_place(0,v,.4,.635)==1);
        assert(match_meta()[0]==1&&match_meta()[7]==1&&match_meta()[9]==0&&match_meta()[14]==remaining);
        assert(match_place(0,v,.5,.3)==-3);
        assert(match_place(0,match_meta()[8],.5,.3)==1&&practice_state()[0]==.5&&practice_state()[1]==.3);
        assert(match_shoot(0,match_meta()[8],0,1,1)==1);
        assert(!match_can_place(.4,.4));
        while(match_meta()[0]==2)match_step();
        assert(match_meta()[7]==0);
        if(match_meta()[0]==1)assert(match_place(static_cast<int>(match_meta()[1]),match_meta()[8],.4,.4)==-1);
        // A timeout before the first shot still grants full-table ball in hand.
        match_reset_config(table==3?4:3,table);match_ready(0,1);match_ready(1,1);
        for(int i=0;i<7200;++i)match_step();
        assert(match_meta()[0]==3&&match_meta()[7]==1&&match_meta()[1]==1);
        assert(match_can_place(.4,1)&&match_place(1,match_meta()[8],.4,1)==1);
        assert(!match_can_place(.5,.4));
    }
}
void matchTests(){
    match_reset();assert(match_meta()[0]==0&&match_meta()[4]==-1);
    assert(match_ready(2,1)==-2&&match_ready(0,2)==-4);
    assert(match_ready(0,1)==1&&match_ready(0,1)==1&&match_record_count()==1);
    assert(match_ready(1,1)==1&&match_meta()[0]==1&&match_meta()[14]==30);
    double v=match_meta()[8];assert(match_shoot(1,v,0,1,.5)==-2);
    assert(match_shoot(0,v-1,0,1,.5)==-3&&match_shoot(0,v,0,1,NAN)==-4);
    assert(match_shoot(0,v,0,1,.8)==1&&match_shoot(0,v,0,1,.8)==-3);
    while(match_meta()[0]==2)match_step();assert(match_meta()[0]!=5);
    assert(match_meta()[15]==1&&match_meta()[7]==0&&match_meta()[9]==1);
    for(int i=0;i<7200;++i)match_step();assert(match_meta()[0]==3&&match_meta()[5]==6);
    for(int i=0;i<240;++i)match_step();assert(match_meta()[14]==29);
    const int actor=static_cast<int>(match_meta()[1]);v=match_meta()[8];
    const auto* b=practice_state();
    assert(match_place(actor,v,0,0)==-4&&match_place(actor,v,b[5],b[6])==-4);
    assert(match_place(actor,v,b[0],b[1])==1&&match_meta()[0]==1&&match_meta()[14]==29);
    assert(match_resign(actor,match_meta()[8])==1&&match_meta()[4]==1-actor&&match_meta()[0]==4);
    const auto endTick=match_meta()[18];
    std::vector<double> state(practice_state(),practice_state()+80),meta(match_meta(),match_meta()+20);
    std::vector<double> journal(match_records(),match_records()+match_record_count()*10);
    match_reset();
    for(size_t i=0;i<journal.size();i+=10){
        const auto* op=journal.data()+i;
        while(match_meta()[18]<op[1])match_step();
        int result=0;
        if(op[0]==1)result=match_ready(static_cast<int>(op[2]),static_cast<int>(op[4]));
        if(op[0]==2)result=match_shoot(static_cast<int>(op[2]),op[3],op[4],op[5],op[6]);
        if(op[0]==3)result=match_place(static_cast<int>(op[2]),op[3],op[4],op[5]);
        if(op[0]==4)result=match_resign(static_cast<int>(op[2]),op[3]);
        assert(result==1&&match_meta()[8]==op[7]);
    }
    assert(match_meta()[18]==endTick);
    for(int i=0;i<80;++i)assert(practice_state()[i]==state[i]);
    for(int i=0;i<20;++i)assert(match_meta()[i]==meta[i]);
    match_step();assert(match_meta()[18]==endTick);
    // Physics integration fixture: scratch records pocket even after automatic cue respot.
    practice_reset();auto* fixture=const_cast<double*>(practice_state());
    for(int i=1;i<16;++i)fixture[i*5+4]=0;
    fixture[0]=.10;fixture[1]=.10;
    assert(practice_shoot(-1,-1,.3));while(practice_moving())practice_step();
    assert((practice_facts()->pocket_mask&1)&&practice_state()[4]==1);
}
int main(){rulesTests();openingPlacementTests();matchTests();std::cout<<"PASS eight-ball rules, opening placement, break exceptions, turn/version validation, timeout/free-ball, scratch events, exact journal replay\n";}
