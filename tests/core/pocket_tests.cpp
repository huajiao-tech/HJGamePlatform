#include "billiards/practice.h"
#include "billiards/pocket_geometry.hpp"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
namespace {
namespace pg=billiards::pocket_geometry;
void check(bool ok,const char* message){if(!ok){std::fprintf(stderr,"FAIL %s\n",message);std::exit(1);}}
double* balls(){return const_cast<double*>(practice_state());}
void empty(double x,double y){practice_reset_config(3,2);for(int i=0;i<80;i++)balls()[i]=0;balls()[0]=x;balls()[1]=y;balls()[4]=1;}
double energy(){double e=0;for(int i=0;i<16;i++)if(balls()[5*i+4]){e+=balls()[5*i+2]*balls()[5*i+2]+balls()[5*i+3]*balls()[5*i+3];for(int k=0;k<3;k++)e+=.4*pg::R*pg::R*practice_angular()[3*i+k]*practice_angular()[3*i+k];}return e;}
void step(){const auto e=energy();practice_step();check(!practice_fault(),"no collision budget/solver fault");check(energy()<=e+1e-8,"jaw contacts cannot add energy");
    for(int i=0;i<16;i++)if(balls()[5*i+4]){
        const auto x=balls()[5*i],y=balls()[5*i+1];
        check(std::isfinite(x)&&std::isfinite(y)&&x>-.12&&x<pg::W+.12&&y>-.12&&y<pg::H+.12,"active ball cannot escape the table/pocket shelf");
        for(const auto& s:pg::segments)check(pg::distance2(s,x,y)>=pg::R*pg::R-1e-8,"no penetration of solid cushion/jaw");
    }
}
void settle(){for(int i=0;i<12000&&practice_moving();i++)step();check(!practice_moving(),"finite settling");}
int count(int kind){int n=0;for(int i=0;i<practice_event_count();i++)if(practice_events()[i*8+2]==kind)n++;return n;}
void aimContact(double x,double y,double dx,double dy,int kind){
    empty(x,y);const auto* a=practice_aim(dx,dy);const double ax=a[0],ay=a[1];
    check(practice_shoot(dx,dy,.65),"accepted approach");
    bool found=false;for(int tick=0;tick<12000&&practice_moving();tick++){
        step();
        for(int i=0;i<practice_event_count();i++){
            const auto* e=practice_events()+8*i;if(e[2]==3||e[2]==4){
                check(e[2]==kind,"first physical boundary type");check(std::hypot(e[5]-ax,e[6]-ay)<1e-8,"aim ends at actual first boundary contact");found=true;break;
            }
        }
        if(found)break;
    }
    check(found,"boundary reached");settle();
}
}
int main(){
    practice_reset_config(3,2);check(practice_table_version()==2&&practice_physics_version()==3,"default table 2 with spin");
    const auto* geometry=practice_table_geometry();check(geometry[4]==18&&geometry[5]==6,"shared 6 rails/12 jaws/6 pockets");
    check(!practice_reset_config(1,2)&&practice_table_version()==2,"unsupported pair leaves configuration unchanged");
    practice_reset_version(2);check(practice_table_version()==1,"legacy reset preserves old table");practice_reset_config(3,2);
    for(int side=0;side<2;side++){
        const double x=side?1.02:.25,dx=side?1:-1;
        empty(x,1.27);practice_shoot(dx,0,.4);settle();check(count(4)==1&&count(3)==0,"center side-pocket shot passes open mouth without phantom rail");
        empty(x,1.33);practice_shoot(dx,0,.4);settle();check(count(3)>0&&count(4)==0,"off-center shot catches rounded side jaw and stays out");
    }
    for(int x=0;x<2;x++)for(int y=0;y<2;y++){
        empty(x?1.11:.16,y?2.38:.16);practice_shoot(x?1:-1,y?1:-1,.5);settle();
        check(count(4)==1&&count(3)==0,"all four center corner approaches pot without phantom rail");
        for(int i=0;i<practice_event_count();i++){const auto* e=practice_events()+i*8;if(e[2]==4){
            const double localX=x?1.27-e[5]:e[5],localY=y?2.54-e[6]:e[6];check(std::abs(localX+localY+.025)<1e-8,"corner pot occurs at shelf drop plane, not old capture circle");
        }}
    }
    aimContact(.25,1.27,-1,0,4);aimContact(.25,1.33,-1,0,3);aimContact(.16,.16,-1,-1,4);aimContact(.6,.6,1,0,3);
    empty(.12,.12);practice_shoot(-.3,-1,.65);settle();check(count(3)>0,"thin corner approach hits bevel/cap");
    empty(.3,1.27);balls()[5]=.12;balls()[6]=1.27;balls()[9]=1;check(practice_aim(-1,0)[3]==1,"object ball occludes pocket ray");
    check(!practice_can_place(0,.01,1.27)&&!practice_can_place(0,.028575,1.34),"free ball rejects outside shelf and cushion contact clearance");
    // Approach every pocket at varied directions, speeds, and spin. Bounds/energy are independent invariants.
    int samples=0;
    for(int pocket=0;pocket<6;pocket++)for(int i=0;i<35;i++){
        const double centerY=pocket<2?.16:pocket<4?1.27:2.38;
        const double x=pocket%2?1.11:.16,y=centerY+(pocket<2?i*.001:pocket<4?(i-17)*.006:-i*.001);
        empty(x,y);const double angle=(i-17)*.023;
        const double tx=pocket%2?1.27:0,ty=pocket<2?0:pocket<4?1.27:2.54;
        const double base=std::atan2(ty-y,tx-x)+angle;
        check(practice_shoot_spin(std::cos(base),std::sin(base),.08+.92*(i%7)/6,.6*std::cos(i),.6*std::sin(i)),"pocket stress accepted");settle();samples++;
    }
    empty(.30,1.27);balls()[5]=.12;balls()[6]=1.27;balls()[9]=1;
    practice_shoot(-1,0,.65);settle();check((practice_facts()->pocket_mask&(1U<<1))&&! (practice_facts()->pocket_mask&1),"object transfers into side pocket while cue remains on cloth");
    empty(.20,.20);balls()[5]=.08;balls()[6]=.08;balls()[9]=1;balls()[10]=.035;balls()[11]=.12;balls()[14]=1;
    practice_shoot_spin(-1,-1,.8,-.7,.5);settle();check(practice_facts()->pocket_mask&(1U<<1),"cluster near corner resolves ball and jaw contacts without escaping");
    unsigned seed=41029;auto random=[&](){seed=seed*1664525U+1013904223U;return static_cast<double>(seed)/4294967296.;};
    for(int sample=0;sample<600;sample++){
        const int pocket=sample%6;const double inset=.030+.30*random();
        const double x=pocket%2?pg::W-inset:inset;
        const double y=pocket<2?.030+.30*random():pocket<4?pg::H/2+(random()-.5)*.24:pg::H-.030-.30*random();
        empty(x,y);check(practice_can_place(0,x,y),"random pocket approach starts legally on cloth");
        const double angle=random()*6.283185307179586,tip=random()*6.283185307179586;
        practice_shoot_spin(std::cos(angle),std::sin(angle),.02+.98*random(),.99*std::cos(tip),.99*std::sin(tip));settle();
    }
    // A high-speed needle shot must collide continuously, even crossing a jaw within one tick.
    empty(.20,1.33);balls()[2]=-100;for(int i=0;i<10;i++)step();check(count(3)>0,"CCD catches high-speed jaw");settle();
    std::printf("PASS pocket table: six open mouths, jaw rejection, shelf capture, aim/contact parity, placement, %d spin approaches, 600 seeded varied approaches, no escape/penetration/energy gain, high-speed CCD\n",samples);
}
