#include "billiards/prediction.hpp"
#include "billiards/simulation_context.hpp"
#include "billiards/simulation_id.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>

namespace billiards {
struct PredictionJob::State {
    std::atomic<bool> cancelled{false};
    std::mutex mutex;
    std::deque<PredictionFrame> frames;
    int status=1,reason=0;
    uint32_t sequence=0;
    double duration=-1,settledTime=-1;
    std::chrono::steady_clock::time_point deadline;
    bool nativeDemo=false;
    bool append(double time,int kind,int ball,int other,const PracticePose* initial=nullptr) {
        if(cancelled.load())return fail(5);
        if(std::chrono::steady_clock::now()>=deadline)return fail(2);
        if(kind==0 && std::llround(time*240)%4!=0)return true;
        std::lock_guard<std::mutex> lock(mutex);
        if(sequence>=4096){status=-1;reason=3;return false;}
        PredictionFrame frame{++sequence,time,kind,ball,other,{}};
        if(nativeDemo){
            const auto* poses=initial?initial:practice_poses();
            std::copy_n(poses,16,frame.poses.begin());
            frame.strength=kind==0?0:std::clamp(practice_last_event_strength(),0.0,1.0);
        }else{
            const double* poses=practice_state();
            for(int id=0;id<16;++id){frame.balls[id*3]=poses[id*5];frame.balls[id*3+1]=poses[id*5+1];frame.balls[id*3+2]=poses[id*5+4];}
        }
        frames.push_back(frame);if(kind==5)settledTime=time;return true;
    }
    bool fail(int why){std::lock_guard<std::mutex> lock(mutex);status=why==5?-2:-1;reason=why;return false;}
    static int observe(double time,int kind,int ball,int other,void* context){return static_cast<State*>(context)->append(time,kind,ball,other)?1:0;}
    void run(PredictionInput input) {
        deadline=std::chrono::steady_clock::now()+std::chrono::seconds(2);
        SimulationContext physics;
        nativeDemo=input.nativeDemo;
        const auto& r=input.rules;
        const auto active=[&](int id){return nativeDemo?input.poses[id].active!=0:input.balls[id*5+4]!=0;};
        if(r.turn<0||r.turn>1||r.winner!=-1||static_cast<int>(r.groups[0])<0||static_cast<int>(r.groups[0])>2||
           static_cast<int>(r.groups[1])<0||static_cast<int>(r.groups[1])>2||!active(8)||
           !(nativeDemo?physics.restorePoses(4,3,input.poses):physics.restore(4,3,input.balls))){fail(1);return;}
        unsigned beforeMask=0;for(int i=0;i<16;++i)if(active(i))beforeMask|=1U<<i;
        const int g0=static_cast<int>(r.groups[0]),g1=static_cast<int>(r.groups[1]);
        if(!((g0==0&&g1==0)||(g0+g1==3&&g0>0&&g1>0)) ||
           (r.breaking&&(g0!=0||g1!=0||beforeMask!=65535))){fail(1);return;}
        if(nativeDemo){
            const auto initial=physics.poses();
            if(!append(0,0,-1,-1,initial.data()))return;
        }
        physics.observe(observe,this);
        if(!physics.shoot(input.dx,input.dy,input.power,input.top,input.side,r.breaking)){fail(1);return;}
        int steps=0;
        while(physics.moving()&&steps<12000){
            for(int batch=0;batch<4&&physics.moving()&&steps<12000;++batch){
                physics.step();++steps;
                if(physics.fault()){std::lock_guard<std::mutex> lock(mutex);if(status==1){status=-1;reason=4;}return;}
            }
            if(cancelled.load()){fail(5);return;}
        }
        if(physics.moving()){fail(2);return;}
        if(settledTime<0){fail(4);return;}
        const double end=settledTime;
        const auto f=physics.facts();ShotFacts facts;
        facts.firstContact=f.first_contact;facts.railAfterContact=f.rail_after_contact!=0;facts.objectRails=f.object_rails;
        facts.pocketMask=f.pocket_mask;facts.pocketCount=f.pocket_count;
        for(int i=0;i<f.pocket_count;++i)facts.pocketOrder[i]=f.pocket_order[i];
        const auto ruling=ruleEightBall(r,beforeMask,facts);
        if(ruling.respotEight){
            if(!physics.respot(8,1.27/2,2.54*.70)){fail(6);return;}
            // Observer reads the bound context; use a context-owned callback for this endpoint.
            const auto poses=physics.state();
            std::lock_guard<std::mutex> lock(mutex);
            if(sequence>=4096){status=-1;reason=3;return;}
            PredictionFrame frame{++sequence,end,6,8,-1,{}};
            if(nativeDemo)frame.poses=physics.poses();
            else for(int i=0;i<16;++i){frame.balls[i*3]=poses[i*5];frame.balls[i*3+1]=poses[i*5+1];frame.balls[i*3+2]=poses[i*5+4];}
            frames.push_back(frame);
        }
        std::lock_guard<std::mutex> lock(mutex);duration=end;status=cancelled.load()?-2:2;
    }
};
PredictionJob::PredictionJob(const PredictionInput& input):state_(std::make_shared<State>()) {
    auto state=state_;
    std::thread([state,input]{try{state->run(input);}catch(...){state->fail(4);}}).detach();
}
PredictionJob::~PredictionJob(){cancel();}
void PredictionJob::cancel(){state_->cancelled.store(true);}
PredictionBatch PredictionJob::poll(size_t maximum){
    PredictionBatch batch;std::lock_guard<std::mutex> lock(state_->mutex);
    if(state_->cancelled.load()){batch.status=-2;batch.reason=5;return batch;}
    batch.reason=state_->reason;batch.duration=state_->duration;
    while(!state_->frames.empty()&&batch.frames.size()<maximum){batch.frames.push_back(state_->frames.front());state_->frames.pop_front();}
    batch.status=state_->status==2&&!state_->frames.empty()?1:state_->status;
    return batch;
}
}
namespace {
std::mutex ownerMutex;
std::unique_ptr<billiards::PredictionJob> currentJob;
uint32_t currentGeneration=0;
}
namespace {
bool readInput(billiards::PredictionInput& input,const double* rules,const double* shot){
    if(!rules||!shot)return false;
    for(int i=0;i<7;++i)if(!std::isfinite(rules[i])||std::floor(rules[i])!=rules[i])return false;
    for(int i=0;i<5;++i)if(!std::isfinite(shot[i]))return false;
    if(rules[0]<0||rules[0]>1||rules[1]<0||rules[1]>2||rules[2]<0||rules[2]>2||rules[3]<0||rules[3]>1||rules[4]!=-1||rules[5]<0||rules[5]>6||rules[6]<0||rules[6]>6)return false;
    input.rules.turn=static_cast<int>(rules[0]);input.rules.groups[0]=static_cast<billiards::Group>(static_cast<int>(rules[1]));
    input.rules.groups[1]=static_cast<billiards::Group>(static_cast<int>(rules[2]));input.rules.breaking=rules[3]!=0;input.rules.winner=-1;
    input.dx=shot[0];input.dy=shot[1];input.power=shot[2];input.top=shot[3];input.side=shot[4];
    return true;
}
uint32_t start(const billiards::PredictionInput& input){
    std::lock_guard<std::mutex> lock(ownerMutex);
    try{currentJob.reset(new billiards::PredictionJob(input));}catch(...){return 0;}
    if(++currentGeneration==0)++currentGeneration;
    return currentGeneration;
}
}
extern "C" {
uint32_t prediction_start(const double* balls,int count,const double* rules,const double* shot,const char* identity){
    if(!balls||count!=80||!identity||std::strcmp(identity,practice_simulation_id()))return 0;
    for(int i=0;i<80;++i)if(!std::isfinite(balls[i]))return 0;
    billiards::PredictionInput input;
    if(!readInput(input,rules,shot))return 0;
    std::copy_n(balls,80,input.balls.begin());
    return start(input);
}
uint32_t prediction_native_demo_start(const PracticePose* poses,const double* rules,const double* shot,const char* identity){
    if(!poses||!identity||std::strcmp(identity,BILLIARDS_NATIVE_DEMO_SIMULATION_ID))return 0;
    billiards::PredictionInput input;
    if(!readInput(input,rules,shot))return 0;
    input.nativeDemo=true;
    std::copy_n(poses,16,input.poses.begin());
    return start(input);
}
int prediction_poll(uint32_t generation,double* out,int capacity){
    if(!out||capacity<4)return 0;
    std::lock_guard<std::mutex> lock(ownerMutex);if(!currentJob||generation!=currentGeneration)return 0;
    const auto batch=currentJob->poll(static_cast<size_t>((capacity-4)/53));
    out[0]=batch.status;out[1]=batch.duration;out[2]=batch.reason;out[3]=batch.frames.size();
    int cursor=4;
    for(const auto& frame:batch.frames){out[cursor++]=frame.sequence;out[cursor++]=frame.time;out[cursor++]=frame.kind;out[cursor++]=frame.ball;out[cursor++]=frame.other;for(double value:frame.balls)out[cursor++]=value;}
    return cursor;
}
int prediction_native_demo_poll(uint32_t generation,double* out,int capacity){
    constexpr int stride=7+16*12;
    if(!out||capacity<4+stride)return 0;
    std::lock_guard<std::mutex> lock(ownerMutex);
    if(!currentJob||generation!=currentGeneration)return 0;
    const auto batch=currentJob->poll(static_cast<std::size_t>((capacity-4)/stride));
    out[0]=batch.status;out[1]=batch.duration;out[2]=batch.reason;out[3]=batch.frames.size();
    auto q=[](double value){return std::floor(value*1e5+.5)/1e5;};
    int cursor=4;
    for(const auto& f:batch.frames){
        const double header[]={static_cast<double>(f.sequence),f.time,static_cast<double>(f.kind),
            static_cast<double>(f.ball),static_cast<double>(f.other),f.strength,std::ceil(f.time*240-1e-9)};
        for(double v:header)out[cursor++]=v;
        for(const auto& p:f.poses){
            const double row[]={static_cast<double>(p.id),q(p.x),q(p.y),q(p.z),static_cast<double>(p.active),
                q(p.qx),q(p.qy),q(p.qz),q(p.qw),static_cast<double>(p.state),static_cast<double>(p.pocket),
                static_cast<double>(p.pocket_path_idx)};
            for(double v:row)out[cursor++]=v;
        }
    }
    return cursor;
}
void prediction_cancel(uint32_t generation){std::lock_guard<std::mutex> lock(ownerMutex);if(currentJob&&(generation==0||generation==currentGeneration))currentJob.reset();}
}
