#include "billiards/eight_ball.hpp"
namespace billiards {
namespace {
int bits(unsigned mask){int n=0;for(;mask;mask>>=1)n+=static_cast<int>(mask&1U);return n;}
unsigned groupMask(Group group){return group==Group::Solid?solidMask:group==Group::Stripe?stripeMask:0;}
}
Group ballGroup(int id){return id>=1&&id<=7?Group::Solid:id>=9&&id<=15?Group::Stripe:Group::Open;}
int countGroup(unsigned active,Group group){return group==Group::Open?-1:bits(active&groupMask(group));}
Ruling ruleEightBall(const EightBallState& before,unsigned active,const ShotFacts& f){
    Ruling out{before,false,false};auto& s=out.state;
    if(before.winner>=0)return out;
    const int actor=before.turn,other=1-actor;
    const Group own=before.groups[actor];
    const bool onEight=own!=Group::Open&&countGroup(active,own)==0;
    const bool scratch=(f.pocketMask&1U)!=0,black=(f.pocketMask&(1U<<8))!=0;
    const unsigned objects=f.pocketMask&0xfffeU;
    s.foul=Foul::None;s.outcome=Outcome::Pass;
    if(scratch)s.foul=Foul::Scratch;
    else if(f.firstContact<1||f.firstContact>15)s.foul=Foul::NoContact;
    else if(!before.breaking && (onEight?f.firstContact!=8:own==Group::Open?f.firstContact==8:ballGroup(f.firstContact)!=own))s.foul=Foul::WrongFirst;
    else if(before.breaking && !objects && bits(f.objectRails&0xfffeU)<4)s.foul=Foul::IllegalBreak;
    else if(!before.breaking && !objects && !f.railAfterContact)s.foul=Foul::NoRail;
    s.breaking=false;
    if(black&&!before.breaking){
        const bool win=onEight&&s.foul==Foul::None;
        s.winner=win?actor:other;s.outcome=win?Outcome::Win:Outcome::Loss;return out;
    }
    out.respotEight=black&&before.breaking;
    if(s.foul!=Foul::None){s.turn=other;s.outcome=Outcome::Foul;out.ballInHand=true;return out;}
    if(before.breaking){
        // Opening pockets never assign groups. A respotted eight alone doesn't retain the turn.
        if(objects&~(1U<<8))s.outcome=Outcome::Continue;else s.turn=other;
        return out;
    }
    if(own==Group::Open){
        for(int i=0;i<f.pocketCount&&i<16;++i){
            const auto group=ballGroup(f.pocketOrder[i]);
            if(group!=Group::Open){s.groups[actor]=group;s.groups[other]=group==Group::Solid?Group::Stripe:Group::Solid;break;}
        }
    }
    if(objects&groupMask(s.groups[actor]))s.outcome=Outcome::Continue;
    else s.turn=other;
    return out;
}
}
