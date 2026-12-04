#include "billiards/match.h"
#include "billiards/practice.h"
#include <cassert>
#include <cmath>
#include <iostream>
namespace {
double energy(){double e=0;for(int i=0;i<16;i++)if(practice_state()[i*5+4]){for(int k=2;k<4;k++)e+=std::pow(practice_state()[i*5+k],2);for(int k=0;k<3;k++)e+=.4*.028575*.028575*std::pow(practice_angular()[i*3+k],2);}return e;}
void settle(){int n=0;while(match_meta()[0]==2&&n++<12000){double before=energy();match_step();assert(!practice_fault()&&energy()<=before+1e-8);for(int i=0;i<80;i++)assert(std::isfinite(practice_state()[i]));}assert(match_meta()[0]!=2&&match_meta()[0]!=5);}
void start(int version){assert(match_reset_config(version,2));match_ready(0,1);match_ready(1,1);}
}
int main(){
    start(2);assert(match_shoot(0,match_meta()[8],0,1,1)==1);assert(practice_state()[3]==3.8);settle();assert(match_meta()[5]==5&&match_meta()[0]==3);
    start(3);assert(match_shoot(0,match_meta()[8],0,1,1)==1);assert(practice_state()[3]==12);assert(practice_events()[7]==12);settle();
    assert(match_meta()[0]==1&&match_meta()[1]==1&&match_meta()[5]==0&&match_meta()[16]==0); // legal pass, no placement
    assert(match_shoot(1,match_meta()[8],0,1,.5)==1);assert(practice_state()[3]==.5*3.8);settle();
    start(3);assert(match_shoot(0,match_meta()[8],0,1,.02)==1);settle();assert(match_meta()[0]==3&&match_meta()[5]==1);
    for(int i=0;i<96;i++){
        start(3);const double angle=(i%9-4)*.025,tip=i*.61;
        assert(match_shoot_spin(0,match_meta()[8],std::sin(angle),std::cos(angle),.3+.7*(i%5)/4,.95*std::cos(tip),.95*std::sin(tip))==1);
        settle();
    }
    assert(!practice_reset_config(3,1));
    std::cout<<"PASS physics 3: legal full break/pass without placement; legacy break unchanged; ordinary speed, weak foul, 96 spin/energy/settling scenarios\n";
}
