#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include "billiards/pose_physics.hpp"
#include "billiards/simulation_id.h"
#ifndef __wasm__
#include "billiards/simulation_context.hpp"
#endif
#include "billiards/pocket_geometry.hpp"
#include "billiards/physics_parameters.hpp"
#include <cmath>
namespace pg=billiards::pocket_geometry;

namespace {
constexpr double W=1.27, H=2.54, Pocket=.064;
constexpr int eventCapacity=128;
struct PhysicsState {
    double R=.028575,D=2*R;
    const pg::Geometry* geometry=&pg::legacy;
    double balls[80]{},hit[4]{},angular[48]{},motion[16]{},tableGeometry[128]{},staging[80]{};
    int physicsVersion=3,tableVersion=2;
    double eventRows[eventCapacity*8]{};
    int eventCount=0,eventDropped=0;
    unsigned eventSequence=0,shotTicks=0;
    int fault=0;
    PracticeObserver observer=nullptr;
    void* observerContext=nullptr;
    PracticeFacts facts{};
    billiards::pose_physics::World poseWorld;
    PracticePose poses[16]{}, stepStartPoses[16]{};
    bool presentingPrevious=false,criticalStep=false;
    int pockets[16]{};
    double lastStrength=0;
};
PhysicsState defaultState;
#ifdef __wasm__
PhysicsState* currentState=&defaultState;
#else
thread_local PhysicsState* currentState=&defaultState;
#endif
PhysicsState& activePhysics(){return *currentState;}
void event(int type,int ball,int other,double x,double y,double strength,double time){
    activePhysics().lastStrength=strength;
    ++activePhysics().eventSequence;
    if(activePhysics().eventCount==eventCapacity){if(activePhysics().eventDropped<2147483647)++activePhysics().eventDropped;return;}
    auto* e=activePhysics().eventRows+8*activePhysics().eventCount++;
    e[0]=activePhysics().eventSequence;e[1]=time;e[2]=type;e[3]=ball;e[4]=other;e[5]=x;e[6]=y;e[7]=strength;
}
bool observe(double time,int kind,int ball,int other){
    if(activePhysics().observer&&!activePhysics().observer(time,kind,ball,other,activePhysics().observerContext)){activePhysics().fault=4;return false;}return true;
}
double root(double x) { return __builtin_sqrt(x); }
double absval(double x) { return x<0?-x:x; }
bool isFiniteValue(double x) { return __builtin_isfinite(x); }
double min(double a,double b) { return a<b?a:b; }
// Solid sphere I/m = 2R²/5. Slip at cloth is v + omega x (0,0,-activePhysics().R).
void cloth(double dt) {
    const auto& parameters=billiards::physics_parameters::forVersion(activePhysics().physicsVersion);
    const double sliding=parameters.slidingDeceleration, rolling=parameters.rollingDeceleration, spinDecay=parameters.spinDeceleration;
    for(int i=0;i<16;++i) {
        auto* b=activePhysics().balls+5*i;auto* o=activePhysics().angular+3*i;if(!b[4])continue;
        const double ux=b[2]-activePhysics().R*o[1],uy=b[3]+activePhysics().R*o[0],slip=root(ux*ux+uy*uy);
        double rest=dt;
        if(slip>1e-9) {
            const double time=min(dt,slip/(3.5*sliding));
            const double jx=-sliding*time*ux/slip,jy=-sliding*time*uy/slip;
            b[2]+=jx;b[3]+=jy;o[0]+=2.5*jy/activePhysics().R;o[1]-=2.5*jx/activePhysics().R;
            rest-=time;
        }
        if(rest>0) {
            const double speed=root(b[2]*b[2]+b[3]*b[3]);
            const double next=speed-rolling*rest;
            if(next<.006)b[2]=b[3]=0;
            else {b[2]*=next/speed;b[3]*=next/speed;}
            o[0]=-b[3]/activePhysics().R;o[1]=b[2]/activePhysics().R;
        }
        const double spin=absval(o[2])-spinDecay*dt;
        o[2]=spin<=0?0:(o[2]<0?-spin:spin);
    }
}
void cushion(double* b,double* o,int axis) {
    const auto& parameters=billiards::physics_parameters::forVersion(activePhysics().physicsVersion);
    const double nx=axis==0?(b[2]>0?-1.:1.):0.;
    const double ny=axis==1?(b[3]>0?-1.:1.):0.;
    const double tx=-ny,ty=nx;
    const double normal=-(1+parameters.cushionRestitution)*(b[2]*nx+b[3]*ny);
    const double slip=b[2]*tx+b[3]*ty-activePhysics().R*o[2];
    // Coulomb tangent impulse bounded by normal impulse; no added energy.
    const double bound=parameters.cushionFriction*normal;
    double jt=-slip/3.5;if(jt>bound)jt=bound;if(jt<-bound)jt=-bound;
    b[2]+=normal*nx+jt*tx;b[3]+=normal*ny+jt*ty;o[2]-=2.5*jt/activePhysics().R;
}
void angled_cushion(double* b,double* o,double nx,double ny) {
    const auto& parameters=billiards::physics_parameters::forVersion(activePhysics().physicsVersion);
    const double tx=-ny,ty=nx,normal=-(1+parameters.cushionRestitution)*(b[2]*nx+b[3]*ny);
    if(normal<=0)return;
    const double slip=b[2]*tx+b[3]*ty-activePhysics().R*o[2],bound=parameters.cushionFriction*normal;
    double jt=-slip/3.5;if(jt>bound)jt=bound;if(jt<-bound)jt=-bound;
    b[2]+=normal*nx+jt*tx;b[3]+=normal*ny+jt*ty;o[2]-=2.5*jt/activePhysics().R;
}
// Resolve a fan of already-approaching, almost simultaneous impacts together.
// Resting neighbours are deliberately excluded: treating the entire rack as a
// rigid contact island would reflect the cue without opening the rack.
bool simultaneous_contacts(int first,int second,double time) {
    if(activePhysics().physicsVersion!=4)return false;
    struct Contact {int a,b;double nx,ny,speed,impulse;};
    Contact contacts[120];int count=0;
    constexpr double gap=.000004; // Covers the rack's 2 micrometre clearance.
    for(int i=0;i<16;++i)for(int j=i+1;j<16;++j){
        const auto* a=activePhysics().balls+5*i;const auto* b=activePhysics().balls+5*j;
        if(!a[4]||!b[4])continue;
        double nx=b[0]-a[0],ny=b[1]-a[1],length=root(nx*nx+ny*ny);
        if(length<1e-12||length>activePhysics().D+gap)continue;
        nx/=length;ny/=length;
        const double speed=(a[2]-b[2])*nx+(a[3]-b[3])*ny;
        if(speed>1e-7&&(length<=activePhysics().D||(length-activePhysics().D)/speed<=.000008))
            contacts[count++]={i,j,nx,ny,speed,0};
    }
    bool connected[16]{};connected[first]=connected[second]=true;
    for(int pass=0;pass<16;++pass)for(int i=0;i<count;++i){
        const auto& c=contacts[i];if(connected[c.a]||connected[c.b])connected[c.a]=connected[c.b]=true;
    }
    int kept=0;for(int i=0;i<count;++i)if(connected[contacts[i].a])contacts[kept++]=contacts[i];
    count=kept;if(count<2)return false;
    double saved[32],before=0,scale=1;
    for(int i=0;i<16;++i){const auto* b=activePhysics().balls+5*i;saved[2*i]=b[2];saved[2*i+1]=b[3];before+=b[2]*b[2]+b[3]*b[3];}
    const auto& parameters=billiards::physics_parameters::forVersion(4);
    const double restitution=2*parameters.ballImpulseScale-1;
    for(int i=0;i<count;++i)if(contacts[i].speed>scale)scale=contacts[i].speed;
    bool converged=false;
    for(int pass=0;pass<128;++pass){
        for(int i=0;i<count;++i){auto& c=contacts[i];auto* a=activePhysics().balls+5*c.a;auto* b=activePhysics().balls+5*c.b;
            const double separation=(b[2]-a[2])*c.nx+(b[3]-a[3])*c.ny;
            double next=c.impulse+(restitution*c.speed-separation)/2;if(next<0)next=0;
            const double delta=next-c.impulse;c.impulse=next;
            a[2]-=delta*c.nx;a[3]-=delta*c.ny;b[2]+=delta*c.nx;b[3]+=delta*c.ny;
        }
        double error=0;
        for(int i=0;i<count;++i){const auto& c=contacts[i];const auto* a=activePhysics().balls+5*c.a;const auto* b=activePhysics().balls+5*c.b;
            double residual=restitution*c.speed-((b[2]-a[2])*c.nx+(b[3]-a[3])*c.ny);
            residual=c.impulse>1e-12?absval(residual):residual;
            if(residual>error)error=residual;
        }
        if(error<=1e-11*scale){converged=true;break;}
    }
    double after=0;for(int i=0;i<16;++i){const auto* b=activePhysics().balls+5*i;after+=b[2]*b[2]+b[3]*b[3];}
    if(!converged||!isFiniteValue(after)||after>before+1e-10){
        for(int i=0;i<16;++i){auto* b=activePhysics().balls+5*i;b[2]=saved[2*i];b[3]=saved[2*i+1];}
        return false; // No event or position mutation before accepting the solve.
    }
    for(int i=0;i<count;++i){const auto& c=contacts[i];if(c.impulse<=1e-12)continue;
        auto* a=activePhysics().balls+5*c.a;auto* b=activePhysics().balls+5*c.b;
        event(2,c.a,c.b,(a[0]+b[0])/2,(a[1]+b[1])/2,c.speed,time);
        if(c.a==0&&activePhysics().facts.first_contact<0)activePhysics().facts.first_contact=c.b;
        auto* o=activePhysics().angular+3*c.a;auto* q=activePhysics().angular+3*c.b;
        const double tx=-c.ny,ty=c.nx,slip=(a[2]-b[2])*tx+(a[3]-b[3])*ty+activePhysics().R*(o[2]+q[2]);
        const double bound=parameters.ballFriction*c.impulse;
        double jt=slip/7;if(jt>bound)jt=bound;if(jt<-bound)jt=-bound;
        a[2]-=jt*tx;a[3]-=jt*ty;b[2]+=jt*tx;b[3]+=jt*ty;
        o[2]-=2.5*jt/activePhysics().R;q[2]-=2.5*jt/activePhysics().R;
        const double length=root((b[0]-a[0])*(b[0]-a[0])+(b[1]-a[1])*(b[1]-a[1]));
        const double correction=(activePhysics().D-length+1e-10)/2;
        if(correction>0){a[0]-=c.nx*correction;a[1]-=c.ny*correction;b[0]+=c.nx*correction;b[1]+=c.ny*correction;}
        if(!observe(time,2,c.a,c.b))return true;
    }
    return true;
}
// Entry time of relative activePhysics().motion into a circle, shared by aim and simulation.
double entry(double x,double y,double vx,double vy,double radius) {
    const double a=vx*vx+vy*vy, b=x*vx+y*vy, c=x*x+y*y-radius*radius;
    if (a<1e-20 || b>=0) return 1e9;
    if (c<=0) return 0;
    const double disc=b*b-a*c;
    return disc<0?1e9:c/(-b+root(disc));
}
void rotateLegacy(int id, double dt) {
    auto& p = activePhysics();
    const auto* w = p.angular + id*3;
    auto& q = p.poses[id];
    if (w[0] == 0 && w[1] == 0 && w[2] == 0) return;
    const double a=w[0]*dt/2, b=w[1]*dt/2, c=w[2]*dt/2;
    const double x=q.qx + a*q.qw + b*q.qz - c*q.qy;
    const double y=q.qy + b*q.qw + c*q.qx - a*q.qz;
    const double z=q.qz + c*q.qw + a*q.qy - b*q.qx;
    const double d=q.qw - a*q.qx - b*q.qy - c*q.qz;
    const double length=root(x*x+y*y+z*z+d*d);
    q.qx=x/length; q.qy=y/length; q.qz=z/length; q.qw=d/length;
}
void advance(double dt) {
    for(int i=0;i<16;++i) { auto* b=activePhysics().balls+5*i; if(b[4]) {
        b[0]+=b[2]*dt;b[1]+=b[3]*dt;
        if(activePhysics().physicsVersion==4)rotateLegacy(i,dt);
    } }
}
void capture_ball(int id,double time,int pocket) {
    activePhysics().pockets[id]=pocket;
    auto* b=activePhysics().balls+5*id;
    event(4,id,-1,b[0],b[1],root(b[2]*b[2]+b[3]*b[3]),time);
    b[4]=0;b[2]=b[3]=0;for(int j=0;j<3;++j)activePhysics().angular[id*3+j]=0;activePhysics().facts.pocket_mask|=1U<<id;
    if(activePhysics().facts.pocket_count<16)activePhysics().facts.pocket_order[activePhysics().facts.pocket_count++]=id;
}
bool capture_stopped_balls(double time) {
    if(activePhysics().physicsVersion!=4||activePhysics().tableVersion!=3)return true;
    // Ascending ids make simultaneous supplemental captures deterministic.
    for(int i=0;i<16;++i){const auto* b=activePhysics().balls+5*i;
        if(!b[4]||b[2]!=0||b[3]!=0)continue;
        const int pocket=pg::restingPocket(b[0],b[1],*activePhysics().geometry);
        if(pocket<0)continue;
        capture_ball(i,time,pocket);
        if(!observe(time,4,i,pocket))return false;
    }
    return true;
}
void restore_cue() {
    if(activePhysics().balls[4]) return;
    for(int row=0;row<30;++row) for(int col=0;col<15;++col) {
        const double x=col==0?W/2:activePhysics().R+.012+(col-1)*.085;
        const double y=H/4+row*.061<H-activePhysics().R?H/4+row*.061:activePhysics().R+.02;
        if(x>W-activePhysics().R) continue;
        bool clear=true;
        for(int j=1;j<16;++j) { auto* b=activePhysics().balls+j*5;
            if(b[4] && (b[0]-x)*(b[0]-x)+(b[1]-y)*(b[1]-y)<(activePhysics().D+.003)*(activePhysics().D+.003)) clear=false;
        }
        if(clear) {activePhysics().balls[0]=x;activePhysics().balls[1]=y;activePhysics().balls[2]=activePhysics().balls[3]=0;activePhysics().angular[0]=activePhysics().angular[1]=activePhysics().angular[2]=0;activePhysics().balls[4]=1;return;}
    }
    activePhysics().fault=2;
}
void syncPoseWorld(){
    auto& p=activePhysics();
    for(int id=0;id<16;++id){const auto& b=p.poseWorld.balls[id];auto* v=p.balls+id*5;auto* w=p.angular+id*3;
        v[0]=b.pos.x;v[1]=b.pos.y;v[2]=b.vel.x;v[3]=b.vel.y;v[4]=b.onTable()?1:0;
        w[0]=b.omega.x;w[1]=b.omega.y;w[2]=b.omega.z;p.motion[id]=b.state;
        p.poses[id]={id,b.pos.x,b.pos.y,b.pos.z,b.onTable()?1:0,b.rot.x,b.rot.y,b.rot.z,b.rot.w,b.state,b.pocket,b.pathIndex};
    }
}
void onPosePhysicsEvent(const billiards::pose_physics::Event& e){
    auto& p=activePhysics();
    if(e.kind>=2&&e.kind<=4&&!p.criticalStep){
        p.criticalStep=true;p.presentingPrevious=true;p.lastStrength=0;
        const bool accepted=observe(p.shotTicks*.005,7,-1,-1);p.presentingPrevious=false;
        if(!accepted)p.poseWorld.fault=4;
    }
    syncPoseWorld();
    const double t=(p.shotTicks+1)*billiards::pose_physics::stepSeconds;
    if(e.kind==2&&p.facts.first_contact<0){if(e.ball==0)p.facts.first_contact=e.other;else if(e.other==0)p.facts.first_contact=e.ball;}
    if(e.kind==3&&p.facts.first_contact>=0){p.facts.rail_after_contact=1;if(e.ball>0)p.facts.object_rails|=1U<<e.ball;}
    if(e.kind==4&&!(p.facts.pocket_mask&(1U<<e.ball))){p.facts.pocket_mask|=1U<<e.ball;if(p.facts.pocket_count<16)p.facts.pocket_order[p.facts.pocket_count++]=e.ball;}
    if(e.kind>=1&&e.kind<=5)event(e.kind,e.ball,e.other,p.balls[e.ball*5],p.balls[e.ball*5+1],e.strength,t);
    p.lastStrength=e.strength;
    if(!observe(t,e.kind,e.ball,e.other))p.poseWorld.fault=4;
}
}
extern "C" {
const PracticePose* practice_poses() {
    auto& p=activePhysics();
    if(p.physicsVersion==5){
        if(p.presentingPrevious)return p.stepStartPoses;
        syncPoseWorld();
    } else {
        for(int id=0;id<16;++id){
            auto& pose=p.poses[id];
            const auto* b=p.balls+5*id;
            const auto* w=p.angular+3*id;
            pose.id=id; pose.x=b[0]-W/2; pose.y=b[1]-H/2;
            pose.active=b[4]!=0; pose.z=pose.active?0:-.4;
            const double slipX=b[2]-p.R*w[1],slipY=b[3]+p.R*w[0];
            pose.state=!pose.active?4:slipX*slipX+slipY*slipY>1e-16?2:
                b[2]!=0||b[3]!=0||w[2]!=0?1:0;
            pose.pocket=pose.active?-1:p.pockets[id];
            pose.pocket_path_idx=pose.active?0:3;
        }
    }
    return p.poses;
}
double practice_step_seconds(){return activePhysics().physicsVersion==5?.005:1.0/240;}
double practice_last_event_strength(){return activePhysics().lastStrength;}
int practice_restore_pose_settled(int physics,int table,const PracticePose* poses,int count){
    if(!poses||count!=16)return 0;
    if(physics==4&&table==3){
        PracticePose input[16];
        double planar[80]{};
        for(int id=0;id<16;++id){
            const auto& p=poses[id];
            const double norm=root(p.qx*p.qx+p.qy*p.qy+p.qz*p.qz+p.qw*p.qw);
            if(p.id!=id||!isFiniteValue(p.x)||!isFiniteValue(p.y)||!isFiniteValue(p.z)||
                !isFiniteValue(norm)||absval(norm-1)>1e-4||p.x< -2||p.x>2||p.y< -2||p.y>2||
                (p.active?(p.active!=1||p.state!=0||p.z!=0||p.pocket!=-1||p.pocket_path_idx!=0):
                    (p.state!=4||p.z!=-.4||p.pocket<0||p.pocket>5||p.pocket_path_idx!=3)))return 0;
            input[id]=p;
            planar[id*5]=p.x+W/2;planar[id*5+1]=p.y+H/2;planar[id*5+4]=p.active;
        }
        if(!practice_restore_settled(physics,table,planar,80))return 0;
        for(int id=0;id<16;++id){activePhysics().poses[id]=input[id];activePhysics().pockets[id]=input[id].pocket;}
        return 1;
    }
    if(physics!=5||table!=4)return 0;
    auto next=activePhysics().poseWorld;
    for(int i=0;i<16;i++){
        const auto& p=poses[i];
        const double values[]={p.x,p.y,p.z,p.qx,p.qy,p.qz,p.qw};for(double v:values)if(!isFiniteValue(v))return 0;
        double norm=root(p.qx*p.qx+p.qy*p.qy+p.qz*p.qz+p.qw*p.qw);
        if(p.id!=i || absval(p.x)>2 || absval(p.y)>2 || p.z< -1 || p.z>.1 || absval(norm-1)>1e-4 || (p.state!=0&&p.state!=4) || p.active!=(p.state==0) || p.pocket< -1 || p.pocket>5 || p.pocket_path_idx<0 || p.pocket_path_idx>3)return 0;
        if(p.active&&(p.z!=0||p.pocket!=-1||p.pocket_path_idx!=0))return 0;
        if(!p.active&&p.pocket<0)return 0;
        auto& b=next.balls[i];b={};b.id=i;b.pos={p.x,p.y,p.z};b.rot={p.qx,p.qy,p.qz,p.qw};b.state=p.state;b.pocket=p.pocket;b.pathIndex=p.pocket_path_idx;
    }
    for(int i=0;i<16;i++)for(int j=0;j<i;j++)if(poses[i].active&&poses[j].active){
        double x=poses[i].x-poses[j].x,y=poses[i].y-poses[j].y;
        if(x*x+y*y<4*billiards::pose_physics::radius*billiards::pose_physics::radius-1e-5)return 0;
    }
    if(!practice_reset_config(5,4))return 0;
    next.ticks=0;next.fault=0;next.observer=onPosePhysicsEvent;activePhysics().poseWorld=std::move(next);syncPoseWorld();return 1;
}
void practice_set_observer(PracticeObserver value,void* context){activePhysics().observer=value;activePhysics().observerContext=context;}
const PracticeFacts* practice_facts() {return &activePhysics().facts;}
int practice_event_version(){return 1;}
int practice_event_count(){return activePhysics().eventCount;}
const double* practice_events(){return activePhysics().eventRows;}
int practice_events_dropped(){return activePhysics().eventDropped;}
void practice_clear_events(){activePhysics().eventCount=activePhysics().eventDropped=0;}
int practice_can_place(int id,double x,double y) {
    if(activePhysics().physicsVersion==5)return activePhysics().poseWorld.canPlace(id,x,y)?1:0;
    if(id<0||id>15||!isFiniteValue(x)||!isFiniteValue(y)||x<activePhysics().R||x>W-activePhysics().R||y<activePhysics().R||y>H-activePhysics().R)return 0;
    if(activePhysics().tableVersion>=2){for(int edge=0;edge<18;++edge)if(pg::distance2(activePhysics().geometry->edges[edge],x,y)<(activePhysics().R+.00001)*(activePhysics().R+.00001))return 0;}
    else for(int px=0;px<2;++px)for(int py=0;py<3;++py)
        if((x-px*W)*(x-px*W)+(y-py*H/2)*(y-py*H/2)<(Pocket+.001)*(Pocket+.001))return 0;
    for(int i=0;i<16;++i){const auto* b=activePhysics().balls+i*5;
        if(i!=id&&b[4]&&(b[0]-x)*(b[0]-x)+(b[1]-y)*(b[1]-y)<(activePhysics().D+.00001)*(activePhysics().D+.00001))return 0;
    }
    return 1;
}
int practice_place_ball(int id,double x,double y) {
    if(activePhysics().physicsVersion==5){if(!activePhysics().poseWorld.place(id,x,y))return 0;syncPoseWorld();return 1;}
    if(practice_moving()||!practice_can_place(id,x,y))return 0;
    auto* b=activePhysics().balls+5*id;b[0]=x;b[1]=y;b[2]=b[3]=0;b[4]=1;for(int j=0;j<3;++j)activePhysics().angular[id*3+j]=0;return 1;
}
int practice_respot(int id,double x,double y) {
    if(activePhysics().physicsVersion==5){if(!activePhysics().poseWorld.respot(id,x,y))return 0;syncPoseWorld();return 1;}
    if(practice_place_ball(id,x,y))return 1;
    for(int i=1;i<44;++i)if(practice_place_ball(id,x,y+i*(activePhysics().D+.001)))return 1;
    for(int i=1;i<44;++i)if(practice_place_ball(id,x,y-i*(activePhysics().D+.001)))return 1;
    for(int row=0;row<40;++row)for(int col=0;col<20;++col)
        if(practice_place_ball(id,activePhysics().R+.005+col*(activePhysics().D+.005),activePhysics().R+.005+row*(activePhysics().D+.005)))return 1;
    return 0;
}
int practice_version() { return 2; }
const char* practice_simulation_id(){return BILLIARDS_SIMULATION_ID;}
int practice_physics_version() {return activePhysics().physicsVersion;}
int practice_table_version(){return activePhysics().tableVersion;}
const double* practice_table_geometry(){
    if(activePhysics().physicsVersion==5){billiards::pose_physics::writeGeometry(activePhysics().tableGeometry);return activePhysics().tableGeometry;}
    for(double& v:activePhysics().tableGeometry)v=0;
    activePhysics().tableGeometry[0]=activePhysics().tableVersion;activePhysics().tableGeometry[1]=W;activePhysics().tableGeometry[2]=H;activePhysics().tableGeometry[3]=activePhysics().R;
    const int count=activePhysics().tableVersion>=2?18:4;activePhysics().tableGeometry[4]=count;activePhysics().tableGeometry[5]=6;activePhysics().tableGeometry[6]=4;activePhysics().tableGeometry[7]=8;
    const pg::Segment old[]={{0,0,W,0},{W,0,W,H},{W,H,0,H},{0,H,0,0}};
    for(int i=0;i<count;i++){const auto& s=activePhysics().tableVersion>=2?activePhysics().geometry->edges[i]:old[i];auto* v=activePhysics().tableGeometry+8+4*i;v[0]=s.ax;v[1]=s.ay;v[2]=s.bx;v[3]=s.by;}
    for(int i=0;i<6;i++){auto* v=activePhysics().tableGeometry+8+4*count+8*i;const auto& p=activePhysics().geometry->wells[i];
        if(activePhysics().tableVersion>=2){v[0]=p.x;v[1]=p.y;v[2]=p.rx;v[3]=p.ry;v[4]=p.nx;v[5]=p.ny;v[6]=p.k;}
        else {v[0]=(i%2)*W;v[1]=(i/2)*H/2;v[2]=v[3]=Pocket;}
        v[7]=i;
    }return activePhysics().tableGeometry;
}
const double* practice_angular() {return activePhysics().angular;}
const double* practice_motion() {
    if(activePhysics().physicsVersion==5)return activePhysics().motion;
    for(int i=0;i<16;++i){const auto* b=activePhysics().balls+5*i;const auto* o=activePhysics().angular+3*i;
        const double ux=b[2]-activePhysics().R*o[1],uy=b[3]+activePhysics().R*o[0];
        activePhysics().motion[i]=!b[4]?4:activePhysics().physicsVersion>=2&&ux*ux+uy*uy>1e-16?1:b[2]!=0||b[3]!=0?2:o[2]!=0?3:0;
    }
    return activePhysics().motion;
}
const double* practice_state() { return activePhysics().balls; }
int practice_fault() { return activePhysics().fault; }
int practice_moving() {
    if(activePhysics().physicsVersion==5)return activePhysics().poseWorld.moving()?1:0;
    for(int i=0;i<16;++i) if(activePhysics().balls[i*5+4] && (activePhysics().balls[i*5+2]!=0 || activePhysics().balls[i*5+3]!=0 || (activePhysics().physicsVersion>=2 && (activePhysics().angular[i*3]!=0 || activePhysics().angular[i*3+1]!=0 || activePhysics().angular[i*3+2]!=0)))) return 1;
    return 0;
}
void practice_reset() {practice_reset_config(5,4);}
int practice_reset_version(int physics) {return practice_reset_config(physics,1);}
int practice_reset_config(int physics,int table) {
    if(physics==5&&table==4){
        auto& p=activePhysics();p.observer=nullptr;p.observerContext=nullptr;p.physicsVersion=5;p.tableVersion=4;p.R=billiards::pose_physics::radius;p.D=2*p.R;
        p.fault=0;p.eventCount=p.eventDropped=0;p.eventSequence=p.shotTicks=0;p.facts={};p.facts.first_contact=-1;p.lastStrength=0;
        p.poseWorld.reset();p.poseWorld.observer=onPosePhysicsEvent;syncPoseWorld();return 1;
    }
    if(!pg::supports(physics,table))return 0;
    activePhysics().observer=nullptr;activePhysics().observerContext=nullptr;activePhysics().tableVersion=table;activePhysics().physicsVersion=physics;
    activePhysics().geometry=&pg::forTable(table);activePhysics().R=activePhysics().geometry->radius;activePhysics().D=2*activePhysics().R;activePhysics().eventCount=activePhysics().eventDropped=0;activePhysics().eventSequence=activePhysics().shotTicks=0;for(double& v:activePhysics().angular)v=0;
    for(double& v:activePhysics().balls) v=0;
    for(int id=0;id<16;++id){activePhysics().poses[id]={};activePhysics().poses[id].qw=1;activePhysics().pockets[id]=0;}
    activePhysics().facts={};activePhysics().facts.first_contact=-1;
    activePhysics().fault=0;activePhysics().balls[0]=W/2;activePhysics().balls[1]=H/4;activePhysics().balls[4]=1;
    constexpr int order[]={1,9,2,10,8,3,4,11,5,12,6,13,7,14,15};
    int k=0;
    for(int row=0;row<5;++row) for(int col=0;col<=row;++col) {
        auto* b=activePhysics().balls+5*order[k++];
        b[0]=W/2+(col-row/2.0)*(activePhysics().D+.000002);
        b[1]=H*.70+row*root(3)*(activePhysics().D+.000002)/2;b[4]=1;
    }
    return 1;
}
int practice_restore_settled(int physics,int table,const double* state,int count){
    // The old 80-number ABI cannot represent a physics-5 quaternion or pocket
    // path. Exact restore is deliberately required for the new calculation.
    if(physics==5||table==4)return 0;
    if(!state||count!=80||!pg::supports(physics,table))return 0;
    for(int i=0;i<80;i++)if(!isFiniteValue(state[i]))return 0;
    // An authoritative ball-in-hand checkpoint has a pocketed cue ball. The
    // host renders the preview from the requested placement and restores the
    // active cue only when the server accepts that placement.
    if(state[4]!=0&&state[4]!=1)return 0;
    const auto* restoreGeometry=&pg::forTable(table);
    const double restoreRadius=restoreGeometry->radius,restoreDiameter=2*restoreRadius;
    for(int i=0;i<16;i++){
        const auto* b=state+i*5;
        if((b[4]!=0&&b[4]!=1)||b[2]!=0||b[3]!=0||b[0]<-.12||b[0]>W+.12||b[1]<-.12||b[1]>H+.12)return 0;
        if(!b[4])continue;
        if(table==1){if(b[0]<restoreRadius-1e-7||b[0]>W-restoreRadius+1e-7||b[1]<restoreRadius-1e-7||b[1]>H-restoreRadius+1e-7)return 0;}
        else {
            bool region=b[0]>=0&&b[0]<=W&&b[1]>=0&&b[1]<=H;
            for(int pocket=0;pocket<6;pocket++){if(pg::captured(pocket,b[0],b[1],*restoreGeometry))return 0;region=region||pg::gate(pocket,b[0],b[1],*restoreGeometry);}
            if(!region)return 0;
            for(int edge=0;edge<18;++edge)if(pg::distance2(restoreGeometry->edges[edge],b[0],b[1])<restoreRadius*restoreRadius-1e-8)return 0;
        }
        for(int j=0;j<i;j++){const auto* c=state+j*5;if(c[4]&&(b[0]-c[0])*(b[0]-c[0])+(b[1]-c[1])*(b[1]-c[1])<restoreDiameter*restoreDiameter-1e-8)return 0;}
    }
    // Copy before reset also permits restoring the core's own borrowed array.
    double copy[80];for(int i=0;i<80;i++)copy[i]=state[i];
    practice_reset_config(physics,table);for(int i=0;i<80;i++)activePhysics().balls[i]=copy[i];return 1;
}
double* practice_restore_buffer(){return activePhysics().staging;}
int practice_shoot(double dx,double dy,double power) {return practice_shoot_spin(dx,dy,power,0,0);}
int practice_shoot_spin(double dx,double dy,double power,double top,double side) {
    return practice_shoot_rule_spin(dx,dy,power,top,side,0);
}
int practice_shoot_rule_spin(double dx,double dy,double power,double top,double side,int breaking) {
    if(breaking!=0&&breaking!=1)return 0;
    if(!isFiniteValue(top)||!isFiniteValue(side)||top*top+side*side>1.000000001 ||
       (activePhysics().physicsVersion==1&&(top!=0||side!=0)))return 0;
    if(activePhysics().fault || practice_moving() || !activePhysics().balls[4] || !isFiniteValue(dx) || !isFiniteValue(dy) ||
       !isFiniteValue(power) || power<.02 || power>1 || absval(dx)>1e6 || absval(dy)>1e6) return 0;
    const double n=root(dx*dx+dy*dy);
    if(n<1e-10) return 0;
    activePhysics().facts={};activePhysics().facts.first_contact=-1;
    if(activePhysics().physicsVersion==5){
        auto& p=activePhysics();p.shotTicks=0;p.lastStrength=power;
        // The Worker writes the pre-strike SAMPLE; CUE observes the struck state.
        p.poseWorld.strike(0,std::atan2(dy,dx),power,-side*.2,top*.3);syncPoseWorld();
        event(1,0,-1,p.balls[0],p.balls[1],power,0);
        return observe(0,1,0,-1)?1:0;
    }
    double speed=power*(activePhysics().physicsVersion>=3&&breaking?12.0:3.8);
    if(activePhysics().physicsVersion==4&&!breaking&&power>.5){const double strong=power-.5;speed+=10.8*strong*strong;}
    if(activePhysics().physicsVersion==4||(activePhysics().physicsVersion>=3&&breaking)){activePhysics().balls[2]=dx/n*speed;activePhysics().balls[3]=dy/n*speed;}
    else {activePhysics().balls[2]=dx/n*power*3.8;activePhysics().balls[3]=dy/n*power*3.8;} // Preserve legacy floating-point order.
    // Normalized tip disk spans 0.5 radius (no jump/massé/squirt model).
    activePhysics().angular[0]=-1.25*top*activePhysics().balls[3]/activePhysics().R;activePhysics().angular[1]=1.25*top*activePhysics().balls[2]/activePhysics().R;
    activePhysics().angular[2]=activePhysics().physicsVersion==4||(activePhysics().physicsVersion>=3&&breaking)?1.25*side*speed/activePhysics().R:1.25*side*power*3.8/activePhysics().R;activePhysics().shotTicks=0;
    event(1,0,-1,activePhysics().balls[0],activePhysics().balls[1],speed,0);return observe(0,1,0,-1)?1:0;
}
const double* practice_aim(double dx,double dy) {
    const double n=root(dx*dx+dy*dy);
    activePhysics().hit[0]=activePhysics().balls[0];activePhysics().hit[1]=activePhysics().balls[1];activePhysics().hit[2]=0;activePhysics().hit[3]=-1;
    if(!isFiniteValue(n) || n<1e-10 || !activePhysics().balls[4]) return activePhysics().hit;
    dx/=n;dy/=n;double t=1e9;int id=-1;
    if(activePhysics().physicsVersion==5){
        const double x=activePhysics().balls[0],y=activePhysics().balls[1],hx=billiards::pose_physics::halfWidth-activePhysics().R,hy=billiards::pose_physics::halfHeight-activePhysics().R;
        if(dx>0)t=min(t,(hx-x)/dx);
        if(dx<0)t=min(t,(-hx-x)/dx);
        if(dy>0)t=min(t,(hy-y)/dy);
        if(dy<0)t=min(t,(-hy-y)/dy);
    }
    else if(activePhysics().tableVersion>=2){const auto wall=pg::sweep(activePhysics().balls[0],activePhysics().balls[1],dx,dy,t,*activePhysics().geometry);t=wall.time;}
    else {
        if(dx>0)t=min(t,(W-activePhysics().R-activePhysics().balls[0])/dx);
        if(dx<0)t=min(t,(activePhysics().R-activePhysics().balls[0])/dx);
        if(dy>0)t=min(t,(H-activePhysics().R-activePhysics().balls[1])/dy);
        if(dy<0)t=min(t,(activePhysics().R-activePhysics().balls[1])/dy);
    }
    for(int j=1;j<16;++j) { const auto* b=activePhysics().balls+5*j;if(!b[4])continue;
        const double v=entry(activePhysics().balls[0]-b[0],activePhysics().balls[1]-b[1],dx,dy,activePhysics().D);
        if(v<t) {t=v;id=j;}
    }
    activePhysics().hit[0]+=dx*t;activePhysics().hit[1]+=dy*t;activePhysics().hit[2]=t;activePhysics().hit[3]=id;return activePhysics().hit;
}
void practice_step() {
    if(activePhysics().fault) return;
    if(activePhysics().physicsVersion==5){
        auto& p=activePhysics();bool hadMotion=p.poseWorld.moving();
        syncPoseWorld();for(int i=0;i<16;i++)p.stepStartPoses[i]=p.poses[i];p.criticalStep=false;
        if(!p.poseWorld.advance()){p.fault=p.poseWorld.fault;return;}
        ++p.shotTicks;syncPoseWorld();const double time=p.shotTicks*billiards::pose_physics::stepSeconds;
        bool detail=p.criticalStep;for(const auto& b:p.poseWorld.balls)if(b.state==2||b.state==3)detail=true;
        if(detail){p.lastStrength=0;if(!observe(time,7,-1,-1))return;}
        if(hadMotion&&p.shotTicks%4==0){p.lastStrength=0;if(!observe(time,0,-1,-1))return;}
        if(hadMotion&&!p.poseWorld.moving()){
            if(!p.poseWorld.balls[0].onTable()){
                if(!p.poseWorld.respot(0,0,-.5522)){p.fault=2;return;}
                syncPoseWorld();p.lastStrength=0;if(!observe(time,6,0,-1))return;
            }
            event(5,-1,-1,0,0,0,time);observe(time,5,-1,-1);
        }
        return;
    }
    constexpr double dt=1.0/240;
    const bool hadMotion=practice_moving()!=0;
    if(activePhysics().physicsVersion>=2)cloth(dt/2);
    if(!capture_stopped_balls(activePhysics().shotTicks*dt))return;
    double remaining=dt;
    for(int iteration=0;remaining>1e-10 && iteration<96;++iteration) {
        double soon=remaining;int kind=-1,first=-1,second=-1;double wallNx=0,wallNy=0;
        auto consider=[&](double t,int type,int i,int j) {
            const bool circular=activePhysics().geometry->unifiedDrop;
            if(t>=-1e-10&&t<=remaining&&(t<=soon||(circular&&type==2&&t<=soon+1e-10))){
                if(circular&&absval(t-soon)<=1e-10&&kind==2&&(type!=2||i>first||(i==first&&j>second)))return false;
                soon=t<0?0:t;kind=type;first=i;second=j;return true;
            }
            return false;
        };
        for(int i=0;i<16;++i) {const auto* b=activePhysics().balls+i*5;if(!b[4])continue;
            if(activePhysics().tableVersion>=2){
                const double limit=activePhysics().geometry->unifiedDrop?min(remaining,soon+1e-10):soon;
                const auto wall=pg::sweep(b[0],b[1],b[2],b[3],limit,*activePhysics().geometry);
                if(wall.segment>=0||wall.pocket>=0){
                    const bool accepted=consider(wall.time,wall.pocket>=0?2:3,i,wall.pocket>=0?wall.pocket:wall.segment);
                    if(accepted||!activePhysics().geometry->unifiedDrop){wallNx=wall.nx;wallNy=wall.ny;}
                }
            }else {
            if(b[2]>0)consider((W-activePhysics().R-b[0])/b[2],0,i,0);
            if(b[2]<0)consider((activePhysics().R-b[0])/b[2],0,i,0);
            if(b[3]>0)consider((H-activePhysics().R-b[1])/b[3],0,i,1);
            if(b[3]<0)consider((activePhysics().R-b[1])/b[3],0,i,1);
            }
            for(int j=i+1;j<16;++j) {const auto* c=activePhysics().balls+j*5;if(!c[4])continue;
                consider(entry(b[0]-c[0],b[1]-c[1],b[2]-c[2],b[3]-c[3],activePhysics().D),1,i,j);
            }
            // Pocket capture wins ties against a cushion collision.
            if(activePhysics().tableVersion==1)for(int px=0;px<2;++px)for(int py=0;py<3;++py)
                consider(entry(b[0]-px*W,b[1]-py*H/2,b[2],b[3],Pocket),2,i,0);
        }
        advance(soon);remaining-=soon;
        if(kind<0) break;
        auto* b=activePhysics().balls+5*first;
        if(kind==1&&simultaneous_contacts(first,second,activePhysics().shotTicks*dt+dt-remaining)){
            if(activePhysics().fault)return;
            if(iteration==95&&remaining>1e-10){activePhysics().fault=1;return;}
            continue;
        }
        if(kind==0) {
            event(3,first,second,b[0],b[1],absval(b[2+second]),activePhysics().shotTicks*dt+dt-remaining);
            if(activePhysics().physicsVersion>=2)cushion(b,activePhysics().angular+3*first,second);else b[2+second]*=-.82;
            if(activePhysics().facts.first_contact>=0){activePhysics().facts.rail_after_contact=1;if(first)activePhysics().facts.object_rails|=1U<<first;}
        }
        if(kind==3){
            const double speed=-(b[2]*wallNx+b[3]*wallNy);
            if(speed>0){event(3,first,second,b[0],b[1],speed,activePhysics().shotTicks*dt+dt-remaining);angled_cushion(b,activePhysics().angular+3*first,wallNx,wallNy);
                if(activePhysics().facts.first_contact>=0){activePhysics().facts.rail_after_contact=1;if(first)activePhysics().facts.object_rails|=1U<<first;}}
            pg::separate(second,b[0],b[1],wallNx,wallNy,*activePhysics().geometry);
        }
        if(kind==2) {
            capture_ball(first,activePhysics().shotTicks*dt+dt-remaining,second);
        }
        if(kind==1) {
            auto* c=activePhysics().balls+5*second;
            double nx=c[0]-b[0],ny=c[1]-b[1];const double length=root(nx*nx+ny*ny);
            if(length<1e-12) {activePhysics().fault=3;return;}
            nx/=length;ny/=length;
            const double velocity=(b[2]-c[2])*nx+(b[3]-c[3])*ny;
            if(velocity>0) {
                event(2,first,second,(b[0]+c[0])/2,(b[1]+c[1])/2,velocity,activePhysics().shotTicks*dt+dt-remaining);
                if(first==0 && activePhysics().facts.first_contact<0)activePhysics().facts.first_contact=second;
                const auto& parameters=billiards::physics_parameters::forVersion(activePhysics().physicsVersion);
                const double impulse=parameters.ballImpulseScale*velocity;
                b[2]-=impulse*nx;b[3]-=impulse*ny;c[2]+=impulse*nx;c[3]+=impulse*ny;
                if(activePhysics().physicsVersion>=2){
                    auto* o=activePhysics().angular+3*first;auto* q=activePhysics().angular+3*second;
                    const double tx=-ny,ty=nx,slip=(b[2]-c[2])*tx+(b[3]-c[3])*ty+activePhysics().R*(o[2]+q[2]);
                    const double bound=parameters.ballFriction*impulse;
                    double jt=slip/7;if(jt>bound)jt=bound;if(jt<-bound)jt=-bound;
                    b[2]-=jt*tx;b[3]-=jt*ty;c[2]+=jt*tx;c[3]+=jt*ty;
                    o[2]-=2.5*jt/activePhysics().R;q[2]-=2.5*jt/activePhysics().R;
                }
            }
            const double correction=(activePhysics().D-length+1e-10)/2;
            if(correction>0) {b[0]-=nx*correction;b[1]-=ny*correction;c[0]+=nx*correction;c[1]+=ny*correction;}
        }
        if(!observe(activePhysics().shotTicks*dt+dt-remaining,kind==1?2:kind==2?4:3,first,second))return;
        if(iteration==95 && remaining>1e-10) {activePhysics().fault=1;return;}
    }
    if(activePhysics().physicsVersion>=2)cloth(dt/2);
    else for(int i=0;i<16;++i) {auto* b=activePhysics().balls+i*5;if(!b[4])continue;
        const double speed=root(b[2]*b[2]+b[3]*b[3]);
        const double next=speed-.30*dt;
        if(next<.006) b[2]=b[3]=0;
        else {b[2]*=next/speed;b[3]*=next/speed;}
    }
    if(!capture_stopped_balls((activePhysics().shotTicks+1)*dt))return;
    ++activePhysics().shotTicks;
    if(!practice_moving()){if(hadMotion)event(5,-1,-1,0,0,0,activePhysics().shotTicks*dt);restore_cue();}
    if(hadMotion&&!activePhysics().fault)observe(activePhysics().shotTicks*dt,practice_moving()?0:5,-1,-1);
}
}

#ifndef __wasm__
namespace billiards {
struct SimulationContext::Impl { PhysicsState state; };
namespace {
struct BindContext {
    PhysicsState* previous;
    explicit BindContext(PhysicsState& next):previous(currentState){currentState=&next;}
    ~BindContext(){currentState=previous;}
};
}
SimulationContext::SimulationContext():impl_(new Impl){}
SimulationContext::~SimulationContext()=default;
bool SimulationContext::restore(int version,int table,const std::array<double,80>& input){BindContext bind(impl_->state);return practice_restore_settled(version,table,input.data(),80)==1;}
bool SimulationContext::reset(int version,int table){BindContext bind(impl_->state);return practice_reset_config(version,table)==1;}
bool SimulationContext::restorePoses(int version,int table,const std::array<PracticePose,16>& input){
    BindContext bind(impl_->state);return practice_restore_pose_settled(version,table,input.data(),16)==1;
}
std::array<PracticePose,16> SimulationContext::poses() const {
    BindContext bind(impl_->state);
    const auto* poses=practice_poses();
    std::array<PracticePose,16> out{};
    for(int id=0;id<16;++id)out[id]=poses[id];
    return out;
}
bool SimulationContext::shoot(double dx,double dy,double power,double top,double side,bool breaking){BindContext bind(impl_->state);return practice_shoot_rule_spin(dx,dy,power,top,side,breaking?1:0)==1;}
void SimulationContext::step(){BindContext bind(impl_->state);practice_step();}
bool SimulationContext::moving() const {BindContext bind(impl_->state);return practice_moving()!=0;}
int SimulationContext::fault() const {return impl_->state.fault;}
std::array<double,80> SimulationContext::state() const {std::array<double,80> out{};for(int i=0;i<80;++i)out[i]=impl_->state.balls[i];return out;}
PracticeFacts SimulationContext::facts() const {return impl_->state.facts;}
void SimulationContext::observe(PracticeObserver callback,void* context){BindContext bind(impl_->state);practice_set_observer(callback,context);}
bool SimulationContext::respot(int id,double x,double y){BindContext bind(impl_->state);return practice_respot(id,x,y)==1;}
}
#endif
