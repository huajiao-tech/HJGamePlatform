#include "billiards/prediction.hpp"
#include "billiards/simulation_context.hpp"
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <thread>

namespace {
void check(bool value,const char* why){if(!value){std::fprintf(stderr,"FAIL prediction: %s\n",why);std::exit(1);}}
std::array<double,80> defaultState(){std::array<double,80> out{};for(int i=0;i<80;++i)out[i]=practice_state()[i];return out;}
int capture(double time,int kind,int ball,int other,void* context){
    if(kind==0&&std::llround(time*240)%4!=0)return 1;
    auto& frames=*static_cast<std::vector<billiards::PredictionFrame>*>(context);
    billiards::PredictionFrame frame{static_cast<uint32_t>(frames.size()+1),time,kind,ball,other,{}};
    for(int i=0;i<16;++i){frame.balls[i*3]=practice_state()[i*5];frame.balls[i*3+1]=practice_state()[i*5+1];frame.balls[i*3+2]=practice_state()[i*5+4];}
    frames.push_back(frame);return 1;
}
std::vector<billiards::PredictionFrame> drain(billiards::PredictionJob& job){
    std::vector<billiards::PredictionFrame> frames;const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(3);
    while(std::chrono::steady_clock::now()<until){
        auto batch=job.poll(7);frames.insert(frames.end(),batch.frames.begin(),batch.frames.end());
        check(batch.status>0,"successful prediction");
        if(batch.status==2){check(batch.duration==frames.back().time,"same endpoint duration");return frames;}
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    check(false,"bounded prediction completion");return {};
}
}
int main(){
    practice_reset_config(4,3);const auto initial=defaultState();
    billiards::SimulationContext first,second;
    check(first.restore(4,3,initial)&&second.restore(4,3,initial),"two contexts restore");
    check(first.shoot(0,1,1,0,0,true),"isolated break");first.step();
    check(second.state()==initial&&defaultState()==initial,"contexts and default do not mutate each other");
    check(second.shoot(1,0,.1,0,0,false),"second independent shot");second.step();
    check(first.state()!=second.state(),"independent evolution");
    for(int spin=0;spin<3;++spin){
        billiards::PredictionInput input;input.balls=initial;input.dy=1;input.power=spin==2?.65:1;
        input.top=spin==1?.4:0;input.side=spin==1?-.3:0;input.rules.breaking=spin!=2;
        billiards::PredictionJob predicted(input),parallel(input);
        std::vector<billiards::PredictionFrame> authority;
        practice_restore_settled(4,3,initial.data(),80);practice_set_observer(capture,&authority);
        check(practice_shoot_rule_spin(input.dx,input.dy,input.power,input.top,input.side,input.rules.breaking),"default authority shot");
        for(int step=0;step<12000&&practice_moving();++step){practice_step();check(!practice_fault(),"authority physics");}
        check(!practice_moving(),"authority settles");practice_set_observer(nullptr,nullptr);
        const auto frames=drain(predicted),other=drain(parallel);
        check(frames.size()==authority.size()&&other.size()==frames.size(),"complete equal frame counts");
        for(size_t i=0;i<frames.size();++i){const auto& a=authority[i];const auto& b=frames[i];const auto& c=other[i];
            check(a.time==b.time&&a.kind==b.kind&&a.ball==b.ball&&a.other==b.other&&a.balls==b.balls,"prediction equals authoritative observer");
            check(c.time==b.time&&c.balls==b.balls,"concurrent job deterministic");
        }
    }
    billiards::PredictionInput input;input.balls=initial;input.dy=1;input.power=1;
    billiards::PredictionJob cancelled(input);cancelled.cancel();check(cancelled.poll().status==-2,"cancel immediate");
    double rules[]={0,0,0,1,-1,0,0},shot[]={0,1,1,0,0},buffer[4+53*64];
    check(prediction_start(initial.data(),80,rules,shot,"wrong-id")==0,"identity mismatch");
    const auto generation=prediction_start(initial.data(),80,rules,shot,practice_simulation_id());check(generation!=0,"native start");
    check(prediction_poll(generation+1,buffer,static_cast<int>(sizeof(buffer)/sizeof(double)))==0,"stale generation suppressed");
    prediction_cancel(generation);check(prediction_poll(generation,buffer,3396)==0,"native cancel clears handle");
    std::puts("PASS prediction contexts, default/parallel isolation, complete authority equality, prefixes, cancellation and identity/generation fences");
}
