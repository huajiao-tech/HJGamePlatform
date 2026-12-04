#include "billiards/practice.h"
#include "billiards/table.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
void check(bool ok,const char* message) { if(!ok) {std::fprintf(stderr,"FAIL: %s\n",message);std::exit(1);} }
double* state() {return const_cast<double*>(practice_state());}
void empty() {practice_reset_version(1);for(int i=0;i<80;++i)state()[i]=0;}
void ball(int id,double x,double y,double vx=0,double vy=0) {auto* b=state()+id*5;b[0]=x;b[1]=y;b[2]=vx;b[3]=vy;b[4]=1;}
double energy() {double e=0;for(int i=0;i<16;++i){auto* b=state()+5*i;if(b[4])e+=b[2]*b[2]+b[3]*b[3];}return e;}
void settle() {
    for(int k=0;k<12000 && practice_moving();++k) {
        const double before=energy();practice_step();check(!practice_fault(),"solver budget");
        check(energy()<=before+1e-9,"no energy gain");
        for(int i=0;i<80;++i)check(std::isfinite(state()[i]),"finite state");
    }
    check(!practice_moving(),"bounded settling");
}
int main() {
    practice_reset_version(1);const auto rack=billiards::Table::rack();
    for(int i=0;i<16;++i) {check(std::abs(state()[i*5]-rack.balls[i].position.x)<1e-12,"rack x parity");check(std::abs(state()[i*5+1]-rack.balls[i].position.y)<1e-12,"rack y parity");}
    check(!practice_shoot(0,0,.5),"zero vector rejected");
    check(!practice_shoot(0,1,1.1),"power rejected");
    check(!practice_shoot(std::numeric_limits<double>::quiet_NaN(),1,.5),"NaN rejected");
    check(practice_shoot(0,1,1),"break accepted");check(!practice_shoot(0,1,1),"moving shot rejected");settle();
    empty();ball(0,.4,1);ball(1,.6,1);
    const auto* aim=practice_aim(1,0);check(aim[3]==1 && std::abs(aim[2]-(.2-2*.028575))<1e-12,"aim first contact");
    check(practice_shoot(1,0,.3),"head on accepted");for(int k=0;k<40;++k)practice_step();
    check(state()[7]>.7 && state()[2]<.1,"head on velocity transfer");settle();
    empty();ball(0,1.20,.9,3,0);for(int k=0;k<5;++k)practice_step();check(state()[2]<0,"cushion rebound");settle();
    empty();ball(0,.15,1.27,-3,0);for(int k=0;k<30;++k)practice_step();check(state()[4]==1 && state()[0]>.3,"scratch restored after stop");
    empty();ball(0,.6,.4);ball(1,.1,1.27,-3,0);for(int k=0;k<20;++k)practice_step();check(state()[9]==0,"side pocket capture");
    empty();ball(0,.4,1,100,0);ball(1,.7,1);practice_step();check(state()[7]>90,"CCD high speed no tunneling");
    empty();ball(0,.4,1,3,0);ball(1,.6,1.05);for(int k=0;k<30;++k)practice_step();check(state()[8]>0,"thin collision deflects");settle();
    empty();ball(0,.6,.6,.0061,0);practice_step();check(!practice_moving(),"low speed stop");
    for(int j=0;j<40;++j) {practice_reset_version(1);check(practice_shoot(std::sin(j*.13),std::cos(j*.13),.15+.85*(j%7)/6),"sample accepted");settle();}
    std::puts("PASS practice: rack, validation, aim, break, head-on, thin, rail, pockets, scratch, CCD, stop, 40 replays");
}
