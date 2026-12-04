#include "billiards/match.h"
#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include "billiards/eight_ball.hpp"
#include "billiards/cue_placement.hpp"
namespace {
using namespace billiards;
constexpr int Wait=0,Aim=1,Moving=2,Place=3,Over=4,Fault=5,capacity=4096;
unsigned turnTicks(){return static_cast<unsigned>(30/practice_step_seconds()+.5);}
EightBallState rules{};
int phase=Wait,readyMask=0,shots=0,lastActor=-1,count=0;
unsigned beforeMask=0,tick=0,deadline=0;
double version=1,meta[20],records[capacity*10];
int lastFirst=-1;unsigned lastPockets=0;bool respotted=false;
unsigned mask(){unsigned m=0;for(int i=0;i<16;++i)if(practice_state()[i*5+4])m|=1U<<i;return m;}
void record(int opcode,int actor,double previous,double a=0,double b=0,double c=0,double top=0,double side=0){
    double* r=records+count++*10;r[0]=opcode;r[1]=tick;r[2]=actor;r[3]=previous;
    r[4]=a;r[5]=b;r[6]=c;r[7]=version;r[8]=top;r[9]=side;
}
int check(int actor,double expected){
    if(actor<0||actor>1||actor!=rules.turn)return -2;
    if(!__builtin_isfinite(expected)||expected!=version)return -3;
    if(phase==Fault||practice_fault())return -5;
    if(count>=capacity)return -6;
    return 1;
}
void resolve(){
    const auto& source=*practice_facts();ShotFacts f{};
    f.firstContact=source.first_contact;f.railAfterContact=source.rail_after_contact!=0;
    f.objectRails=source.object_rails;f.pocketMask=source.pocket_mask;f.pocketCount=source.pocket_count;
    for(int i=0;i<16;++i)f.pocketOrder[i]=source.pocket_order[i];
    const auto ruling=ruleEightBall(rules,beforeMask,f);rules=ruling.state;
    lastFirst=f.firstContact;lastPockets=f.pocketMask;respotted=ruling.respotEight;
    if(respotted&&!practice_respot(8,practice_physics_version()==5?0:1.27/2,practice_physics_version()==5?.4785:2.54*.70)){phase=Fault;++version;return;}
    phase=rules.winner>=0?Over:ruling.ballInHand?Place:Aim;
    deadline=tick+turnTicks();++version;
}
}
extern "C" {
int match_version(){return 2;}
int match_record_stride(){return 10;}
void match_reset(){match_reset_config(5,4);}
int match_reset_version(int physics){return match_reset_config(physics,1);}
int match_reset_config(int physics,int table){
    if(!practice_reset_config(physics,table))return 0;
    rules={};phase=Wait;readyMask=0;shots=0;lastActor=-1;
    count=0;version=1;tick=0;deadline=0;beforeMask=0;lastFirst=-1;lastPockets=0;respotted=false;return 1;
}
const double* match_meta(){
    const auto active=mask();
    meta[0]=phase;meta[1]=rules.turn;meta[2]=static_cast<int>(rules.groups[0]);meta[3]=static_cast<int>(rules.groups[1]);
    meta[4]=rules.winner;meta[5]=static_cast<int>(rules.foul);meta[6]=static_cast<int>(rules.outcome);meta[7]=rules.breaking?1:0;
    meta[8]=version;meta[9]=shots;meta[10]=readyMask;meta[11]=active;
    meta[12]=countGroup(active,rules.groups[0]);meta[13]=countGroup(active,rules.groups[1]);
    meta[14]=(phase==Aim||phase==Place)?static_cast<double>(deadline-tick)*practice_step_seconds():0;
    meta[15]=lastFirst;meta[16]=lastPockets;meta[17]=respotted?1:0;meta[18]=tick;meta[19]=lastActor;
    return meta;
}
int match_ready(int actor,int ready){
    if(actor<0||actor>1)return -2;
    if(phase!=Wait)return -1;
    if(ready!=0&&ready!=1)return -4;
    if(count>=capacity)return -6;
    const int next=ready?readyMask|(1<<actor):readyMask&~(1<<actor);
    if(next==readyMask)return 1;
    const double previous=version;readyMask=next;++version;
    if(readyMask==3){phase=Aim;deadline=tick+turnTicks();}
    record(1,actor,previous,ready);return 1;
}
int match_shoot(int actor,double expected,double dx,double dy,double power){return match_shoot_spin(actor,expected,dx,dy,power,0,0);}
int match_shoot_spin(int actor,double expected,double dx,double dy,double power,double top,double side){
    const int valid=check(actor,expected);if(valid!=1)return valid;if(phase!=Aim)return -1;
    if(!practice_shoot_rule_spin(dx,dy,power,top,side,rules.breaking?1:0))return -4;
    beforeMask=mask();phase=Moving;lastActor=actor;++shots;++version;respotted=false;
    record(2,actor,expected,dx,dy,power,top,side);return 1;
}
int match_can_place(double x,double y){
    if(phase==Place)return practice_can_place(0,x,y);
    return phase==Aim&&canRepositionBreakCue(rules)&&canPlaceBreakCue(x,y);
}
int match_place(int actor,double expected,double x,double y){
    const int valid=check(actor,expected);if(valid!=1)return valid;
    if(phase!=Place&&!(phase==Aim&&canRepositionBreakCue(rules)))return -1;
    if(!match_can_place(x,y))return -4;
    if(!practice_place_ball(0,x,y))return -4;
    phase=Aim;++version;record(3,actor,expected,x,y);return 1;
}
int match_resign(int actor,double expected){
    if(actor<0||actor>1)return -2;
    if(expected!=version)return -3;
    if(phase==Wait||phase==Over||phase==Fault)return -1;
    if(count>=capacity)return -6;
    lastActor=actor;rules.winner=1-actor;rules.outcome=Outcome::Resign;phase=Over;++version;
    // Stop presentation motion on resignation, preserving all positions for replay.
    record(4,actor,expected);return 1;
}
void match_step(){
    if(phase==Wait||phase==Over||phase==Fault)return;
    ++tick;
    if(phase==Moving){
        practice_step();
        if(practice_fault()){phase=Fault;++version;return;}
        if(!practice_moving())resolve();
    }else if(tick>=deadline){
        lastActor=rules.turn;rules.turn=1-rules.turn;rules.foul=Foul::Timeout;rules.outcome=Outcome::Foul;
        phase=Place;deadline=tick+turnTicks();++version;
    }
}
int match_record_count(){return count;}
const double* match_records(){return records;}
}
