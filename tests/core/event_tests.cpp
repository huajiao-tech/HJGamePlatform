#include "billiards/practice.h"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
namespace {
void check(bool ok,const char* message){if(!ok){std::fprintf(stderr,"FAIL %s\n",message);std::exit(1);}}
double* state(){return const_cast<double*>(practice_state());}
void empty(){practice_reset_config(3,2);for(int i=0;i<80;i++)state()[i]=0;}
void ball(int id,double x,double y){state()[id*5]=x;state()[id*5+1]=y;state()[id*5+4]=1;}
void settle(){for(int i=0;i<12000&&practice_moving();i++)practice_step();check(!practice_fault()&&!practice_moving(),"bounded valid settle");}
bool has(int type,int id){for(int i=0;i<practice_event_count();i++){auto* e=practice_events()+i*8;if(e[2]==type&&e[3]==id)return true;}return false;}
void ordered(){double time=-1,sequence=0;for(int i=0;i<practice_event_count();i++){
    auto* e=practice_events()+i*8;for(int j=0;j<8;j++)check(std::isfinite(e[j]),"finite event");
    check(e[0]>sequence&&e[1]+1e-12>=time&&e[7]>=0,"ordered time/sequence and nonnegative strength");sequence=e[0];time=e[1];
}}
}
int main(){
    empty();ball(0,.635,.4);ball(1,.635,.56);
    check(practice_event_version()==1&&practice_event_count()==0,"empty versioned events");
    check(!practice_shoot(0,0,1)&&practice_event_count()==0,"invalid shot has no cue sound");
    check(practice_shoot(0,1,.75)&&has(1,0),"accepted cue event");
    check(!practice_shoot(0,1,.75)&&practice_event_count()==1,"rejected duplicate is silent");
    settle();check(has(2,0)&&has(5,-1),"actual object contact and settled events");ordered();
    auto count=practice_event_count();for(int i=0;i<20;i++)practice_step();check(practice_event_count()==count,"idle ticks do not emit repeated settle");
    practice_clear_events();check(practice_event_count()==0&&practice_events_dropped()==0,"drain resets queue");
    empty();ball(0,1.2,.7);practice_shoot(1,0,.6);settle();check(has(3,0),"real cushion impact event");ordered();
    empty();ball(0,.12,.12);practice_shoot(-1,-1,.4);settle();check(has(4,0),"real cue pocket event before respot");ordered();
    // Queue pressure must never change simulation. Many independent shots without resetting the queue.
    std::array<double,80> final{};
    for(int drain=0;drain<2;drain++){
        empty();
        for(int shot=0;shot<90;shot++){
            for(int i=0;i<80;i++)state()[i]=0;ball(0,.635,.4);ball(1,.635,.56);
            check(practice_shoot(0,1,.75),"repeated sample accepted");
            for(int tick=0;tick<12000&&practice_moving();tick++){practice_step();if(drain)practice_clear_events();}
            check(!practice_moving()&&!practice_fault(),"event stress settles");
        }
        if(!drain){check(practice_event_count()==128&&practice_events_dropped()>0,"bounded overflow is reported");for(int i=0;i<80;i++)final[i]=state()[i];}
        else for(int i=0;i<80;i++)check(final[i]==state()[i],"observing/draining never affects physics");
    }
    practice_reset_config(3,2);check(practice_event_count()==0&&practice_events_dropped()==0,"reset discards previous events");
    std::puts("PASS events: accepted cue, real ball/cushion/pocket/settled, ordering, duplicate silence, bounded overflow, observation invariance");
}
