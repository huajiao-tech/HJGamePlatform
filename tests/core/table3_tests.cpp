#include "billiards/practice.h"
#include "billiards/match.h"
#include "billiards/pocket_geometry.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <utility>
#include <initializer_list>
namespace {
namespace pg=billiards::pocket_geometry;
void check(bool ok,const char* why){if(!ok){std::fprintf(stderr,"FAIL table3: %s\n",why);std::exit(1);}}
double* balls(){return const_cast<double*>(practice_state());}
void reset(){check(practice_reset_config(4,3)==1,"new version supported");}
void empty(double x,double y){reset();for(int i=0;i<80;i++)balls()[i]=0;balls()[0]=x;balls()[1]=y;balls()[4]=1;}
double energy(){double e=0;for(int i=0;i<16;i++)if(balls()[5*i+4]){e+=balls()[5*i+2]*balls()[5*i+2]+balls()[5*i+3]*balls()[5*i+3];for(int k=0;k<3;k++)e+=.4*pg::NewR*pg::NewR*std::pow(practice_angular()[3*i+k],2);}return e;}
void step(){const double e=energy();practice_step();check(!practice_fault(),"finite collision solver");check(energy()<=e+1e-8,"contacts cannot add energy");
 for(int i=0;i<16;i++)if(balls()[5*i+4]){const auto x=balls()[5*i],y=balls()[5*i+1];check(std::isfinite(x)&&std::isfinite(y)&&x>-.15&&x<pg::W+.15&&y>-.15&&y<pg::H+.15,"no table escape");
 for(const auto& edge:pg::modernSegments)check(pg::distance2(edge,x,y)>=pg::NewR*pg::NewR-1e-8,"no solid jaw penetration");}}
void settle(){for(int i=0;i<12000&&practice_moving();i++)step();check(!practice_moving(),"settles within budget");}
int events(int kind){int count=0;for(int i=0;i<practice_event_count();i++)if(practice_events()[8*i+2]==kind)count++;return count;}
}
int main(){
 reset();const auto* g=practice_table_geometry();check(g[0]==3&&g[3]==.0381&&g[4]==18&&g[5]==6,"one authoritative geometry");
 check(std::abs(2*g[3]/g[1]-.06)<1e-12,"six-percent ball");
 for(int i=0;i<6;i++)check(std::abs(2*g[80+8*i+2]/g[1]-(i==2||i==3?31./290.:35./290.))<1e-12,"reference well size");
 check(std::abs(g[80]/pg::ReferenceUnit+7)<1e-12&&std::abs(g[96]/pg::ReferenceUnit+17)<1e-12,"reference corner/side well offsets");
 for(int i=0;i<16;i++)for(int j=i+1;j<16;j++)check(std::hypot(balls()[5*i]-balls()[5*j],balls()[5*i+1]-balls()[5*j+1])>2*pg::NewR,"rack non-overlap");
 double saved[80];std::memcpy(saved,balls(),sizeof saved);
 for(auto pair: {std::pair<int,int>{3,3},{4,2},{4,1},{99,3},{4,99}})check(!practice_reset_config(pair.first,pair.second)&&practice_table_version()==3&&!std::memcmp(saved,balls(),sizeof saved),"invalid reset is atomic");
 check(practice_reset_config(3,2)==1&&practice_table_geometry()[3]==.028575,"old radius retained");
 check(!practice_restore_settled(4,3,practice_state(),80)&&practice_table_version()==2,"old dense rack cannot be reinterpreted as big balls");
 for(int pocket=0;pocket<6;pocket++){
  const double x=pocket%2?pg::W-.24:.24,y=pocket<2?.24:pocket<4?pg::H/2:pg::H-.24;
  const double dx=pocket%2?1:-1,dy=pocket<2?-1:pocket<4?0:1;
  empty(x,y);const auto* a=practice_aim(dx,dy);const double ax=a[0],ay=a[1];practice_shoot(dx,dy,.6);settle();
  check(events(4)==1&&events(3)==0,"all six center approaches enter open mouths");
  for(int i=0;i<practice_event_count();i++){const auto* e=practice_events()+i*8;if(e[2]==4)check(std::hypot(e[5]-ax,e[6]-ay)<1e-8,"aim endpoint equals actual pocket event");}
 }
 empty(.35,1.27+.085);practice_shoot(-1,0,.6);settle();check(events(3)>0&&events(4)==0,"off-center side shot catches jaw");
 empty(.635,.4);balls()[5]=.635;balls()[6]=1;balls()[9]=1;
 check(practice_aim(0,1)[3]==1&&std::abs(practice_aim(0,1)[1]-(1-2*pg::NewR))<1e-12,"aim uses new collision diameter");
 check(!practice_can_place(0,.635,1-.07)&&practice_can_place(0,.635,1-.08),"free ball uses new separation");
 practice_shoot(0,1,.5);settle();check(events(2)>0,"big balls really collide");
 unsigned seed=731;auto random=[&](){seed=1664525U*seed+1013904223U;return double(seed)/4294967296.;};
 int samples=0;
 while(samples<400){const double x=.04+random()*1.19,y=.04+random()*2.46;empty(x,y);if(!practice_can_place(0,x,y))continue;
  const double a=random()*6.28318530718,t=random()*6.28318530718;practice_shoot_spin(std::cos(a),std::sin(a),.02+.98*random(),.95*std::cos(t),.95*std::sin(t));settle();samples++;}
 empty(.25,1.36);balls()[2]=-100;for(int i=0;i<10;i++)step();check(events(3)>0,"high-speed CCD catches jaw");settle();
 check(match_reset_config(4,3)==1,"new match version");match_ready(0,1);match_ready(1,1);
 check(match_shoot(0,match_meta()[8],0,1,1)==1&&practice_state()[3]==12,"break speed unchanged");
 for(int i=0;i<12000&&match_meta()[0]==2;i++){match_step();check(!practice_fault(),"full rack break solver");}
 check(match_meta()[0]==1&&match_meta()[5]==0,"full center break is legal");
 for(int sample=0;sample<48;sample++){
  match_reset_config(4,3);match_ready(0,1);match_ready(1,1);
  const double a=(sample%9-4)*.025,t=sample*.61;
  check(match_shoot_spin(0,match_meta()[8],std::sin(a),std::cos(a),.3+.7*(sample%5)/4,.95*std::cos(t),.95*std::sin(t))==1,"spin break accepted");
  for(int tick=0;tick<12000&&match_meta()[0]==2;tick++){const double e=energy();match_step();check(!practice_fault()&&energy()<=e+1e-8,"dense spin break stable");}
  check(match_meta()[0]!=2&&match_meta()[0]!=5,"dense spin break settles");
 }
 std::puts("PASS table3: geometry/rack/atomic versions, six mouths, jaw rejection, actual aim/contact, placement, 400 spin samples, CCD, full break and 48 dense spin breaks");
}
