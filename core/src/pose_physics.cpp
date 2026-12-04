#include "billiards/pose_physics.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>

namespace billiards::pose_physics {
namespace {
constexpr double pi=3.14159265358979323846,g=9.81;
double sign(double x){return x==0?x:x<0?-1:1;}
double round5(double x){return sign(x)*std::floor(100000*(std::abs(x)+std::numeric_limits<double>::epsilon()))/100000;}
Vec add(Vec a,Vec b){return {a.x+b.x,a.y+b.y,a.z+b.z};}
Vec sub(Vec a,Vec b){return {a.x-b.x,a.y-b.y,a.z-b.z};}
Vec scale(Vec a,double s){return {a.x*s,a.y*s,a.z*s};}
Vec scaledAdd(Vec a,Vec b,double s){return {a.x+b.x*s,a.y+b.y*s,a.z+b.z*s};}
double dot(Vec a,Vec b){return a.x*b.x+a.y*b.y+a.z*b.z;}
double length(Vec a){return std::sqrt(a.x*a.x+a.y*a.y+a.z*a.z);}
Vec norm(Vec a){double n=length(a);return scale(a,1/(n?n:1));}
Vec trunc(Vec a){return {round5(a.x),round5(a.y),round5(a.z)};}
Vec upCross(Vec a){return {-a.y,a.x,0};}
bool finite(Vec a){return std::isfinite(a.x)&&std::isfinite(a.y)&&std::isfinite(a.z);}
Quat axisAngle(Vec a,double angle){double h=angle/2,s=std::sin(h);return {a.x*s,a.y*s,a.z*s,std::cos(h)};}
Vec applyQuat(Vec v,Quat q){
    double tx=2*(q.y*v.z-q.z*v.y),ty=2*(q.z*v.x-q.x*v.z),tz=2*(q.x*v.y-q.y*v.x);
    return {v.x+q.w*tx+q.y*tz-q.z*ty,v.y+q.w*ty+q.z*tx-q.x*tz,v.z+q.w*tz+q.x*ty-q.y*tx};
}
Vec rotate(Vec v,Vec axis,double angle){return applyQuat(v,axisAngle(axis,angle));}
Quat multiply(Quat a,Quat b){
    return {a.x*b.w+a.w*b.x+a.y*b.z-a.z*b.y,a.y*b.w+a.w*b.y+a.z*b.x-a.x*b.z,
        a.z*b.w+a.w*b.z+a.x*b.y-a.y*b.x,a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z};
}
Vec lerp(Vec a,Vec b,double t){return {a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t};}
double moveTowards(double a,double b,double delta){double d=b-a,n=std::abs(d),s=std::abs(delta);return d==0||n<=s?b:a+d/n*s;}
void stop(Ball& b){b.vel={};b.omega={};b.state=Stationary;}
struct Delta {Vec v,w;};
double zDecay(const Parameters& p,double wz){double mz=p.mu*p.m*g*2/3*p.rho;return mz/(p.m*radius*radius)*-2.5*sign(wz);}
Delta rolling(const Parameters& p,Vec w){
    double n=length({w.x,w.y,0});
    if(n==0)return {{},{0,0,zDecay(p,w.z)}};
    double mxy=7/(5*std::sqrt(2))*radius*p.mu*p.m*g;
    double a=5.0/7*mxy/(p.m*radius)/n,b=5.0/7*mxy/(p.m*radius*radius)/n;
    return {{-a*w.y,a*w.x,0},{-b*w.x,-b*w.y,zDecay(p,w.z)}};
}
Delta sliding(const Parameters& p,Vec v,Vec w){
    Vec sv=scaledAdd(v,upCross(w),radius);sv.z=0;
    Delta d{scale(norm(sv),-p.muS*g),scale(norm(upCross(sv)),2.5*p.muS*g/radius)};
    d.w.z=zDecay(p,w.z);return d;
}
Delta impulse(const Parameters& p,double x,double y,double z){
    double theta=std::asin((.1*radius)/radius),s=std::sin(theta),c=std::cos(theta),I=.4*p.m*radius*radius;
    return {{x/p.m,y/p.m,0},{-radius/I*y*s,radius/I*(x*s-z*c),radius/I*y*c}};
}
Delta bounce(const Parameters& p,Vec v,Vec originalW){
    Vec w={originalW.x*p.wX,originalW.y*p.wY,originalW.z*p.wZ};
    double theta=std::asin((.1*radius)/radius),s=std::sin(theta),c=std::cos(theta);
    Vec contact={v.x*s-v.z*c+radius*w.y,-v.y-radius*w.z*c+radius*w.x*s,0};
    double normal=v.x*c,A=3.5/p.m,B=1/p.m,P=(1+p.e)*(normal/B);
    Delta grip=impulse(p,-contact.x/A*s-P*c,contact.y/A,contact.x/A*c-P*s);
    double mu=.471-.241*std::atan2(std::abs(v.y),v.x),angle=std::atan2(v.y,v.x),ca=std::cos(angle),sa=std::sin(angle);
    Delta slip=impulse(p,-mu*P*ca*c-P*c,mu*P*sa,mu*P*ca*c-P*s);
    double blend=sign(v.y)==sign(originalW.z)?std::cos(std::atan2(v.y,v.x)):1;
    Delta result{lerp(slip.v,grip.v,blend),lerp(slip.w,grip.w,blend)};result.w.z*=p.deltaWZF;return result;
}
void bounceIn(Ball& b,double angle,const Parameters& p){
    Delta d=bounce(p,rotate(b.vel,{0,0,1},angle),rotate(b.omega,{0,0,1},angle));
    d.v=rotate(d.v,{0,0,1},-angle);d.w=rotate(d.w,{0,0,1},-angle);
    b.vel=add(b.vel,d.v);b.omega=add(b.omega,d.w);
}
Vec future(const Ball& b){return scaledAdd(b.pos,b.vel,stepSeconds);}
struct Pocket {int id;Vec pos;double r;Vec end;};
// Deliberate original enumeration order: LD, LU, RU, RD, L, R.
const Pocket pockets[]={
    {3,{-.504,-.984,0},.06,{.2,.2,-.4}},{0,{-.504,.984,0},.06,{.2,-.2,-.4}},
    {1,{.504,.984,0},.06,{-.2,-.2,-.4}},{2,{.504,-.984,0},.06,{-.2,.2,-.4}},
    {4,{-.537,0,0},.05,{.2,0,-.4}},{5,{.537,0,0},.05,{-.2,0,-.4}}
};
struct Segment {Vec a,b;};
std::array<Segment,12> makeKnuckles(){
    Vec ru=norm(sub({.442,.999,0},{.4,.955,0})),rc=norm(sub({.52,.048,0},{.477,.063,0}));
    auto mirror=[](Vec v,double x,double y){return Vec{v.x*x,v.y*y,v.z};};
    std::array<Segment,12> s{};
    const Vec starts[]={{-.477,-.877,0},{-.4,-.955,0},{-.4,.955,0},{-.477,.877,0},
        {.4,.955,0},{.477,.877,0},{.477,-.877,0},{.4,-.955,0},
        {-.477,.063,0},{-.477,-.063,0},{.477,.063,0},{.477,-.063,0}};
    const Vec dirs[]={mirror(ru,-1,-1),mirror(ru,-1,-1),mirror(ru,-1,1),mirror(ru,-1,1),ru,ru,
        mirror(ru,1,-1),mirror(ru,1,-1),mirror(rc,-1,1),mirror(rc,-1,-1),rc,mirror(rc,1,-1)};
    for(int i=0;i<12;++i)s[i]={starts[i],add(starts[i],dirs[i])};
    return s;
}
const auto knuckles=makeKnuckles();
Vec closest(Vec p,Vec a,Vec b){Vec u=sub(p,a),v=sub(b,a);double t=dot(u,v)/dot(v,v);return t<0?a:t>1?b:scaledAdd(a,v,t);}
bool bounceKnuckle(Ball& b){
    Vec f=future(b);
    if(round5(std::abs(f.x))<halfWidth-4*radius&&round5(std::abs(f.y))<halfHeight-4*radius)return false;
    for(const auto& s:knuckles){
        if(round5(length(sub(closest(f,s.a,s.b),f)))>round5(radius))continue;
        Vec n=trunc(norm(sub(b.pos,closest(b.pos,s.a,s.b))));double vn=dot(n,b.vel);
        if(round5(vn)<0){b.vel=scaledAdd(b.vel,n,-1.72*vn);b.omega=scale(b.omega,.5);b.vel=trunc(b.vel);return true;}
    }return false;
}
bool overlaps(Vec a,Vec b){double x=b.x-a.x,y=b.y-a.y;return round5(x*x+y*y)<round5((radius+radius)*(radius+radius));}
}

World::World(){reset();}
void World::setOrder(const std::vector<int>& ids){order=ids;pairs.clear();for(std::size_t i=0;i<ids.size();++i)for(std::size_t j=i+1;j<ids.size();++j)pairs.push_back({ids[i],ids[j]});}
void World::reset(){
    ticks=0;fault=0;parameters={};observer={};
    for(int i=0;i<16;++i){balls[i]={};balls[i].id=i;}
    balls[0].pos={0,-.5522,0};balls[1].pos={0,.4785,0};
    double x=radius+.00001,y=std::sqrt(3)*radius+.00001;
    auto offset=[&](int id,int parent,double dx,double dy){balls[id].pos=add(balls[parent].pos,{dx,dy,0});};
    offset(2,1,x,y);offset(9,1,-x,y);offset(3,2,x,y);offset(8,1,0,2*y);offset(10,9,-x,y);
    offset(4,3,x,y);offset(14,8,x,y);offset(7,8,-x,y);offset(11,10,-x,y);
    std::uint32_t seed=1;auto random=[&](){seed=1664525U*seed+1013904223U;return static_cast<double>(seed)/4294967296.0;};
    offset(12,4,x,y);balls[12].pos=add(balls[12].pos,{.001*random(),.001*random(),0});
    offset(6,4,-x,y);offset(15,7,x,y);offset(13,7,-x,y);
    offset(5,11,-x,y);balls[5].pos=add(balls[5].pos,{-.001*random(),.001*random(),0});
    const int solid[]={1,2,3,4,7,6,5},stripe[]={9,10,14,11,12,15,13};
    for(int i=0;i<5;++i){int a=static_cast<int>(std::floor(random()*7)),b=static_cast<int>(std::floor(random()*7));std::swap(balls[solid[a]].pos,balls[solid[b]].pos);a=static_cast<int>(std::floor(random()*7));b=static_cast<int>(std::floor(random()*7));std::swap(balls[stripe[a]].pos,balls[stripe[b]].pos);}
    setOrder({0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15});
}
void World::emit(int kind,int a,int b,double strength){if(observer)observer({kind,a,b,std::clamp(strength,0.0,1.0)});}
void World::strike(int id,double angle,double strength,double spinX,double spinY){
    Ball& b=balls[id];b.state=Sliding;b.vel=scale(rotate({1,0,0},{0,0,1},angle),strength*parameters.maxPower);
    double spinAngle=std::atan2(-spinX,spinY),spinLength=std::sqrt(spinX*spinX+spinY*spinY);
    double magnitude=2.5*length(b.vel)*(spinLength*radius)/(radius*radius);Vec axis=norm(b.vel);
    b.omega=scale(rotate(upCross(axis),axis,spinAngle),magnitude);ticks=0;
}
bool World::moving() const {for(int id:order)if(balls[id].moving())return true;return false;}
bool World::pair(Ball& a,Ball& b,bool stopping){
    if(!(a.moving()||b.moving())||!a.onTable()||!b.onTable())return true;
    double x=b.pos.x-a.pos.x,y=b.pos.y-a.pos.y,vx=b.vel.x-a.vel.x,vy=b.vel.y-a.vel.y;
    double A=vx*vx+vy*vy,B=2*(x*vx+y*vy),C=x*x+y*y-(radius+radius)*(radius+radius),time=0;
    Vec p1=a.pos,p2=b.pos;
    if(!(round5(C)<0)){
        double discriminant=B*B-4*A*C;if(round5(discriminant)<0)return true;
        time=(-B-std::sqrt(discriminant))/(2*A);
        if(!(round5(time)>=0&&round5(time)<=stepSeconds))return true;
        p1={a.pos.x+a.vel.x*time,a.pos.y+a.vel.y*time,0};p2={b.pos.x+b.vel.x*time,b.pos.y+b.vel.y*time,0};
    }else {p1.z=0;p2.z=0;}
    if(stopping){stop(a);stop(b);return false;}
    Vec n=trunc(norm(sub(p2,p1)));double av=dot(n,a.vel),bv=dot(n,b.vel);
    double da=round5((bv-av)*parameters.be),db=round5((av-bv)*parameters.be);
    a.vel=trunc(scaledAdd(a.vel,n,da));b.vel=trunc(scaledAdd(b.vel,n,db));a.state=b.state=Sliding;
    emit(2,a.id,b.id,std::max(length(a.vel),length(b.vel))/2.5);return false;
}
bool World::edges(Ball& b,bool stopping){
    if(!b.onTable())return true;
    Vec f=future(b);
    if(round5(std::abs(f.y)+2*radius)<halfHeight&&round5(std::abs(f.x)+2*radius)<halfWidth)return true;
    for(const Pocket& p:pockets)if(round5(length(sub(f,p.pos)))<round5(p.r)){
        b.vel.z=-g*stepSeconds;b.state=Falling;b.pocket=p.id;
        if(length(b.vel)<.5)b.vel=scale(norm(b.vel),.5);
        b.omega=scale(norm(b.omega),8);
        emit(4,b.id,p.id,1);return false;
    }
    double fy=round5(f.y),fx=round5(f.x);
    bool rail=false;
    if(((fy>.063&&fy<.877)||(fy>-.877&&fy<-.063))&&round5(std::abs(f.x)+radius)>halfWidth){bounceIn(b,f.x>0?0:pi,parameters);rail=true;}
    else if(fx>-.4&&fx<.4&&round5(std::abs(f.y)+radius)>halfHeight){bounceIn(b,f.y>0?-pi/2:pi/2,parameters);rail=true;}
    if(rail){
        if(stopping){stop(b);b.pos.x=std::clamp(b.pos.x,-halfWidth+radius,halfWidth-radius);b.pos.y=std::clamp(b.pos.y,-halfHeight+radius,halfHeight-radius);}
        else emit(3,b.id,-1,length(b.vel)/2.5);
    }
    bool knuckle=bounceKnuckle(b);
    if(knuckle){if(stopping){b.vel={};b.omega={};}else emit(3,b.id,-1,length(b.vel)/2.5);}
    return !rail&&!knuckle;
}
bool World::prepare(bool stopping){
    bool allPairs=true,allEdges=true;
    for(const auto& p:pairs){if(fault)return false;bool ok=pair(balls[p[0]],balls[p[1]],stopping);allPairs=allPairs&&ok;}
    for(int id:order){if(fault)return false;bool ok=edges(balls[id],stopping);allEdges=allEdges&&ok;}
    return allPairs&&allEdges;
}
void World::updateRotation(Ball& b){if(dot(b.omega,b.omega)!=0)b.rot=multiply(axisAngle(norm(b.omega),length(b.omega)*stepSeconds),b.rot);}
void World::updateFall(Ball& b){
    const Pocket* pp=nullptr;for(const auto& p:pockets)if(p.id==b.pocket)pp=&p;
    if(!pp){fault=1;return;}const Pocket& p=*pp;
    if(b.pathIndex==0){
        double bottom=-.2+p.pos.z;
        if(b.pos.z<=bottom){b.pos.z=bottom;++b.pathIndex;return;}
        b.pos.z+=b.vel.z*stepSeconds;b.vel.z+=-g*stepSeconds;b.pos.x+=b.vel.x*stepSeconds;b.pos.y+=b.vel.y*stepSeconds;
        double x=b.pos.x-p.pos.x,y=b.pos.y-p.pos.y,n=std::sqrt(x*x+y*y);
        double nx=x,ny=y;if(n>0){nx/=n;ny/=n;}double r=p.r-1.2*radius;
        if(n>r){double d=n-r;b.pos.x-=nx*d;b.pos.y-=ny*d;double vn=nx*b.vel.x+ny*b.vel.y;if(vn>0){b.vel.x-=nx*vn;b.vel.y-=ny*vn;}}
        return;
    }
    if(b.pathIndex==3){stop(b);b.state=InPocket;return;}
    Vec target=add(b.pathIndex==1?Vec{0,0,-.2}:p.end,p.pos);
    double speed=std::sqrt(b.vel.x*b.vel.x+b.vel.y*b.vel.y);speed=std::max(speed,.4);
    double x=moveTowards(b.pos.x,target.x,speed*stepSeconds),y=moveTowards(b.pos.y,target.y,speed*stepSeconds),z=moveTowards(b.pos.z,target.z,std::abs(b.vel.z*stepSeconds));
    if(z<target.z)z=target.z;
    b.pos={x,y,z};updateRotation(b);b.vel.z+=-g*stepSeconds;
    if(b.pos.x==target.x&&b.pos.y==target.y&&b.pos.z==target.z)++b.pathIndex;
}
void World::update(Ball& b){
    if(b.state==Falling){updateFall(b);return;}
    b.pos=add(b.pos,scale(b.vel,stepSeconds));
    if(!b.moving())return;
    bool roll=dot(b.vel,b.vel)!=0&&dot(b.omega,b.omega)!=0&&length(scaledAdd(b.vel,upCross(b.omega),radius))<.05;
    Delta d;
    if(roll){b.state=Rolling;double z=b.omega.z;b.omega=scale(upCross(b.vel),1/radius);b.omega.z=z;d=rolling(parameters,b.omega);}
    else {b.state=Sliding;d=sliding(parameters,b.vel,b.omega);}
    d.v=scale(d.v,stepSeconds);d.w=scale(d.w,stepSeconds);
    if(std::abs(d.w.z)>std::abs(b.omega.z))d.w.z=-b.omega.z;
    bool vZero=dot(add(b.vel,d.v),b.vel)<=0,wZero=dot(add(b.omega,d.w),b.omega)<=0;
    bool passes=b.state==Rolling?vZero||wZero:vZero&&wZero;
    double threshold=length(b.vel)<.01&&std::sqrt(b.omega.x*b.omega.x+b.omega.y*b.omega.y)<.01?.5:.12;
    if(passes&&std::abs(b.omega.z)<threshold)stop(b);
    else {b.vel=add(b.vel,d.v);b.omega=add(b.omega,d.w);}
    if(std::abs(b.omega.z)>parameters.maxWZ)b.omega.z=sign(b.omega.z)*parameters.maxWZ;
}
bool World::advance(){
    if(fault)return false;
    std::array<std::array<int,3>,16> before{};for(int id:order)before[id]={balls[id].state,balls[id].pocket,balls[id].pathIndex};
    unsigned loops=0;
    while(!prepare(false)){
        if(fault)return false;
        if(loops++>100){prepare(true);if(!prepare(false))prepare(true);}
        // Original recovery is preserved; this guard only rejects malformed,
        // non-convergent input instead of hanging the worker indefinitely.
        if(loops>1024){fault=1;return false;}
    }
    for(int id:order)update(balls[id]);
    for(int id:order)updateRotation(balls[id]);
    ++ticks;
    for(int id:order){const auto& b=balls[id];if(!finite(b.pos)||!finite(b.vel)||!finite(b.omega)||!std::isfinite(b.rot.x)||!std::isfinite(b.rot.y)||!std::isfinite(b.rot.z)||!std::isfinite(b.rot.w)){fault=1;return false;}}
    for(int id:order){const auto& b=balls[id];if(before[id]!=std::array<int,3>{b.state,b.pocket,b.pathIndex})emit(7,id,b.pocket,0);}
    return true;
}
bool World::canPlace(int id,double x,double y) const {
    if(id<0||id>15||!std::isfinite(x)||!std::isfinite(y)||x<-halfWidth+radius||x>halfWidth-radius||y<-halfHeight+radius||y>halfHeight-radius)return false;
    for(int i:order)if(i!=id&&balls[i].onTable()&&overlaps({x,y,0},balls[i].pos))return false;
    return true;
}
bool World::place(int id,double x,double y){if(moving()||!canPlace(id,x,y))return false;balls[id]={};balls[id].id=id;balls[id].pos={x,y,0};return true;}
bool World::respot(int id,double x,double y){
    if(place(id,x,y))return true;
    double angle=0,r=2*radius;
    for(int i=0;i<200;++i){if(place(id,x+r*std::cos(angle),y+r*std::sin(angle)))return true;angle+=pi/8;if(angle>=2*pi){angle-=2*pi;r+=radius/4;}}
    return false;
}
void writeGeometry(double* out){
    std::fill(out,out+128,0);out[0]=4;out[1]=2*halfWidth;out[2]=2*halfHeight;out[3]=radius;out[4]=18;out[5]=6;out[6]=4;out[7]=8;
    const Segment rails[]={{{-.4,-.955,0},{.4,-.955,0}},{{.477,-.877,0},{.477,-.063,0}},{{.477,.063,0},{.477,.877,0}},
        {{.4,.955,0},{-.4,.955,0}},{{-.477,.877,0},{-.477,.063,0}},{{-.477,-.063,0},{-.477,-.877,0}}};
    for(int i=0;i<18;++i){const auto& s=i<6?rails[i]:knuckles[i-6];double* v=out+8+4*i;v[0]=s.a.x;v[1]=s.a.y;v[2]=s.b.x;v[3]=s.b.y;}
    for(const auto& p:pockets){double* v=out+80+8*p.id;v[0]=p.pos.x;v[1]=p.pos.y;v[2]=v[3]=p.r;v[7]=p.id;}
}
}
