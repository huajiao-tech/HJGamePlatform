#include "billiards/practice.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

namespace {
void check(bool ok,const char* why){if(!ok){std::fprintf(stderr,"FAIL dense contacts: %s\n",why);std::exit(1);}}
double* balls(){return const_cast<double*>(practice_state());}
double energy(){double e=0;const double r=practice_table_geometry()[3];
    for(int i=0;i<16;i++)if(balls()[5*i+4]){e+=balls()[5*i+2]*balls()[5*i+2]+balls()[5*i+3]*balls()[5*i+3];
        for(int k=0;k<3;k++)e+=.4*r*r*practice_angular()[3*i+k]*practice_angular()[3*i+k];}return e;
}
void step(){const double before=energy();practice_step();check(!practice_fault(),"no CCD/overlap/observer fault");check(energy()<=before+1e-8,"no added kinetic energy");}
void settle(){int ticks=0;while(practice_moving()&&ticks++<12000)step();check(!practice_moving(),"bounded settling");}
void empty(int version){check(practice_reset_config(version,version==4?3:2),"reset");for(int i=5;i<80;i++)balls()[i]=0;}
void speedTests(){
    for(double p:{.02,.1,.25,.5}){empty(4);check(practice_shoot(0,1,p),"light shot accepted");check(balls()[3]==p*3.8,"low-power speed retained exactly");}
    double previous=0;
    for(int i=2;i<=100;i++){empty(4);check(practice_shoot(0,1,i/100.),"power sweep accepted");check(balls()[3]>previous,"power curve strictly increases");previous=balls()[3];}
    check(std::abs(previous-6.5)<1e-12,"full ordinary shot reaches 6.5 m/s");
    empty(4);check(practice_shoot_spin(0,1,1,0,.4),"strong side-spin shot");
    check(std::abs(practice_angular()[2]-1.25*.4*6.5/.0381)<1e-10,"side spin follows actual speed");
    for(int version:{2,3}){empty(version);practice_shoot(0,1,1);check(balls()[3]==3.8,"historical ordinary speed retained");}
    empty(4);practice_shoot_rule_spin(0,1,1,0,0,1);check(balls()[3]==12,"break maximum retained");
}
void symmetricFan(){
    empty(4);const double d=2*.0381;
    balls()[0]=.635;balls()[1]=.8;balls()[3]=2;
    balls()[5]=.635-d/2;balls()[6]=.8+std::sqrt(3.)*(d+.000002)/2;balls()[9]=1;
    balls()[10]=.635+d/2;balls()[11]=balls()[6];balls()[14]=1;
    step();
    check(balls()[7]<-.2&&balls()[12]>.2,"simultaneous targets separate in both lateral directions");
    check(std::abs(balls()[8]-balls()[13])<.06,"near-simultaneous impact does not strongly favour one branch");
    settle();
    empty(4);balls()[0]=.635;balls()[1]=.8;balls()[3]=2;
    balls()[5]=.635-d/2;balls()[6]=.8+std::sqrt(3.)*(d+.000002)/2;balls()[9]=1;
    balls()[10]=.635+d/2;balls()[11]=balls()[6];balls()[14]=1;
    practice_set_observer([](double,int kind,int,int,void*){return kind==2?0:1;},nullptr);
    practice_step();check(practice_fault()==4,"simultaneous contact obeys observer cancellation");
    double cancelled[80];std::memcpy(cancelled,balls(),sizeof cancelled);practice_step();
    check(!std::memcmp(cancelled,balls(),sizeof cancelled),"cancelled cluster cannot continue mutating state");
    empty(4);balls()[0]=.635;balls()[1]=.8;balls()[3]=.02;
    balls()[5]=.635-d/2;balls()[6]=.8+std::sqrt(3.)*d/2;balls()[9]=1;
    balls()[10]=.635+(d+.000003)/2;balls()[11]=.8+std::sqrt(3.)*(d+.000003)/2;balls()[14]=1;
    double delayed=-1;
    practice_set_observer([](double,int kind,int,int,void* p){if(kind!=2)return 1;*static_cast<double*>(p)=std::hypot(balls()[12],balls()[13]);return 0;},&delayed);
    practice_step();check(practice_fault()==4&&delayed==0,"slow nearby future contact receives no premature impulse");
}
void spread(double power,double x,double y,double dx,double dy){
    practice_reset_config(4,3);check(practice_place_ball(0,x,y),"opening cue position accepted");
    double original[80];std::memcpy(original,balls(),sizeof original);
    check(practice_shoot_rule_spin(dx,dy,power,0,0,1),"dense break accepted");settle();
    int moved=0;
    for(int i=1;i<16;i++)if(!balls()[5*i+4]||std::hypot(balls()[5*i]-original[5*i],balls()[5*i+1]-original[5*i+1])>.25)moved++;
    check(moved>=9,"strong break moves at least nine target balls over 25 cm or into pockets");
    int maximum=0;bool seen[16]{};
    for(int i=1;i<16;i++)if(balls()[5*i+4]&&!seen[i]){int queue[16],head=0,tail=1;queue[0]=i;seen[i]=true;
        while(head<tail){int a=queue[head++];for(int j=1;j<16;j++)if(balls()[5*j+4]&&!seen[j]&&std::hypot(balls()[5*a]-balls()[5*j],balls()[5*a+1]-balls()[5*j+1])<2*.0381+.01){seen[j]=true;queue[tail++]=j;}}
        if(tail>maximum)maximum=tail;
    }
    check(maximum<=3,"strong reference break leaves no large near-contact ball cluster");
    double first[80];std::memcpy(first,balls(),sizeof first);
    practice_reset_config(4,3);practice_place_ball(0,x,y);practice_shoot_rule_spin(dx,dy,power,0,0,1);settle();
    check(!std::memcmp(first,balls(),sizeof first),"same input is bit-for-bit deterministic");
}
}
int main(){
    speedTests();symmetricFan();spread(1,.635,.635,0,1);
    spread(.7874649999916549,.6295163816129589,.3304793102705498,-.004317398875991676,.9999906799900417);
    std::puts("PASS strong ordinary curve/light-shot precision, legacy speeds, simultaneous fan, dense break spread, energy and determinism");
}
