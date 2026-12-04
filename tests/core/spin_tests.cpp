#include "billiards/practice.h"
#include "billiards/match.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <vector>
namespace {
constexpr double R=.028575;
void check(bool ok,const char* message){if(!ok){std::fprintf(stderr,"FAIL %s\n",message);std::exit(1);}}
double* balls(){return const_cast<double*>(practice_state());}
double* omega(){return const_cast<double*>(practice_angular());}
void empty(){practice_reset_config(3,2);for(int i=0;i<80;++i)balls()[i]=0;}
void ball(int i,double x,double y){auto* b=balls()+i*5;b[0]=x;b[1]=y;b[4]=1;}
double energy(){double e=0;for(int i=0;i<16;++i)if(balls()[i*5+4]){
    e+=balls()[i*5+2]*balls()[i*5+2]+balls()[i*5+3]*balls()[i*5+3];
    for(int k=0;k<3;++k)e+=.4*R*R*omega()[i*3+k]*omega()[i*3+k];
}return e;}
void step(){const auto before=energy();practice_step();check(!practice_fault(),"no solver fault");check(energy()<=before+1e-9,"total translational + rotational energy must not increase");
    for(int i=0;i<80;++i)check(std::isfinite(balls()[i]),"finite balls");
    for(int i=0;i<48;++i)check(std::isfinite(omega()[i]),"finite angular state");
}
void settle(){for(int i=0;i<12000&&practice_moving();++i)step();check(!practice_moving(),"spin and motion settle in bounded time");}
double follow(double top){empty();ball(0,.635,.4);ball(1,.635,.56);check(practice_shoot_spin(0,1,.75,top,0),"spin shot accepted");
    for(int i=0;i<160;++i)step();check(practice_facts()->first_contact==1,"target hit first");const auto y=balls()[1];settle();return y;
}
double rail(double side){empty();ball(0,1.2,.7);check(practice_shoot_spin(1,0,.6,0,side),"side accepted");
    for(int i=0;i<12;++i)step();check(balls()[2]<0,"right rail reflects");const auto y=balls()[3];settle();return y;
}
}
int main(){
    const auto low=follow(-1),middle=follow(0),high=follow(1);
    check(low<.4,"draw pulls cue ball back behind shot origin");
    check(high>middle+.015&&middle>low+.015,"top/center/bottom produce ordered cue travel after contact");
    const auto left=rail(-1),right=rail(1);
    check(left>0&&right<0&&std::abs(left-right)>.1&&std::abs(left+right)<1e-10,"opposite side spin gives symmetric rail deflection");
    empty();ball(0,.2,.7);balls()[2]=1;
    for(int i=0;i<36;++i)step();
    check(std::abs(balls()[2]-5./7)<.003,"center strike slides toward 5/7 initial speed at natural roll");
    check(std::abs(balls()[2]-R*omega()[1])<1e-8&&practice_motion()[0]==2,"rolling constraint reached");settle();
    empty();ball(0,.6,.6);omega()[2]=12;check(practice_motion()[0]==3&&practice_moving(),"stationary spinner remains active");settle();
    check(balls()[0]==.6&&balls()[1]==.6,"pure side spin does not translate on cloth");
    practice_reset_version(1);check(!practice_shoot_spin(0,1,.5,1,0),"legacy physics refuses unsupported spin");
    check(practice_physics_version()==1&&!practice_reset_version(99)&&practice_physics_version()==1,"unsupported reset leaves version unchanged");
    match_reset();match_ready(0,1);match_ready(1,1);const auto version=match_meta()[8];
    check(match_shoot_spin(0,version,0,1,.8,1,1)==-4&&match_record_count()==2,"invalid tip disk does not record or advance version");
    check(match_shoot_spin(0,version,0,1,.8,std::numeric_limits<double>::quiet_NaN(),0)==-4,"NaN tip rejected");
    check(match_shoot_spin(0,version,0,1,.8,-.8,.6)==1,"combined spin accepted atomically");
    check(match_record_stride()==10&&match_records()[28]==-.8&&match_records()[29]==.6,"journal preserves tip coordinates");
    for(int i=0;i<25;++i)match_step();
    std::vector<double> state(practice_state(),practice_state()+80),spin(practice_angular(),practice_angular()+48);
    match_reset();match_ready(0,1);match_ready(1,1);match_shoot_spin(0,version,0,1,.8,-.8,.6);
    for(int i=0;i<25;++i)match_step();
    for(int i=0;i<80;++i)check(state[i]==practice_state()[i],"mid-shot replay positions reproduce");
    for(int i=0;i<48;++i)check(spin[i]==practice_angular()[i],"mid-shot replay angular velocities reproduce");
    for(int i=0;i<60;++i){practice_reset_config(3,2);const auto angle=i*.47,tip=i*.7;
        check(practice_shoot_spin(i%3==0?0:std::cos(angle),i%3==0?1:std::sin(angle),.05+.95*(i%9)/8,.9*std::cos(tip),.9*std::sin(tip)),"stress input");settle();}
    std::printf("PASS spin: draw %.6f center %.6f follow %.6f; rail %.6f/%.6f; sliding/rolling, energy, 60 samples, validation, journal\n",low,middle,high,left,right);
}
