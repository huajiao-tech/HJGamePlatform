// Read-only differential driver over the unchanged production C++ implementation.
#include "billiards/practice.h"
#include "billiards/eight_ball.hpp"
#include "billiards/match.h"
#include <iostream>
#include <vector>
#include <cstdio>
#include <iomanip>
static std::vector<double> trace;
static void append(const double* p,int n){trace.insert(trace.end(),p,p+n);}
static void capture(){
 append(practice_state(),80);append(practice_angular(),48);
 trace.push_back(practice_fault());trace.push_back(practice_moving());
 auto f=practice_facts();trace.push_back(f->first_contact);trace.push_back(f->rail_after_contact);trace.push_back(f->object_rails);trace.push_back(f->pocket_mask);trace.push_back(f->pocket_count);
 for(int i=0;i<16;i++)trace.push_back(f->pocket_order[i]);
 trace.push_back(practice_event_count());trace.push_back(practice_events_dropped());append(practice_events(),practice_event_count()*8);practice_clear_events();
}
int main(int argc,char** argv){
 if(argc>1&&std::string(argv[1])=="--rules"){
  int turn,g0,g1,breaking,winner,first,rail,objectRails,pockets,count;unsigned active;
  while(std::cin>>turn>>g0>>g1>>breaking>>winner>>active>>first>>rail>>objectRails>>pockets>>count){
   billiards::EightBallState r;r.turn=turn;r.groups[0]=static_cast<billiards::Group>(g0);r.groups[1]=static_cast<billiards::Group>(g1);r.breaking=breaking;r.winner=winner;
   billiards::ShotFacts f;f.firstContact=first;f.railAfterContact=rail;f.objectRails=objectRails;f.pocketMask=pockets;f.pocketCount=count;
   for(int i=0;i<16;++i)std::cin>>f.pocketOrder[i];
   auto o=billiards::ruleEightBall(r,active,f);std::cout<<o.state.turn<<' '<<int(o.state.groups[0])<<' '<<int(o.state.groups[1])<<' '<<o.state.breaking<<' '<<o.state.winner<<' '<<int(o.state.foul)<<' '<<int(o.state.outcome)<<' '<<o.ballInHand<<' '<<o.respotEight<<'\n';
  }return 0;
 }
 if(argc>1&&std::string(argv[1])=="--match"){
  std::cout<<std::setprecision(17);int op;double a,b,c,d,e,f,g;
  while(std::cin>>op>>a>>b>>c>>d>>e>>f>>g){
   int result=0;
   switch(op){case 0:result=match_reset_config(a,b);break;case 1:result=match_ready(a,b);break;case 2:result=match_shoot_spin(a,b,c,d,e,f,g);break;case 3:result=match_place(a,b,c,d);break;case 4:for(int i=0;i<a;i++)match_step();break;case 5:result=match_resign(a,b);break;case 6:result=match_can_place(a,b);break;default:return 3;}
   std::cout<<result;auto m=match_meta();for(int i=0;i<20;i++)std::cout<<' '<<m[i];for(int i=0;i<80;i++)std::cout<<' '<<practice_state()[i];for(int i=0;i<48;i++)std::cout<<' '<<practice_angular()[i];
   std::cout<<' '<<match_record_count();for(int i=0;i<10*match_record_count();i++)std::cout<<' '<<match_records()[i];std::cout<<'\n';
  }return 0;
 }

 int physics,table,breaking,restore;double dx,dy,power,top,side;double balls[80];
 while(std::cin>>physics>>table>>breaking>>restore>>dx>>dy>>power>>top>>side){
  for(double& b:balls)if(!(std::cin>>b))return 2;
  trace.clear();int accepted=restore?practice_restore_settled(physics,table,balls,80):practice_reset_config(physics,table);
  trace.push_back(accepted);append(practice_table_geometry(),128);append(practice_aim(dx,dy),4);
  trace.push_back(practice_shoot_rule_spin(dx,dy,power,top,side,breaking));capture();
  for(int step=0;practice_moving()&&!practice_fault()&&step<12000;++step){practice_step();capture();}
  auto f=practice_facts();billiards::ShotFacts facts;facts.firstContact=f->first_contact;facts.railAfterContact=f->rail_after_contact;facts.objectRails=f->object_rails;facts.pocketMask=f->pocket_mask;facts.pocketCount=f->pocket_count;
  for(int i=0;i<16;++i)facts.pocketOrder[i]=f->pocket_order[i];
  billiards::EightBallState rules;rules.breaking=breaking;unsigned active=0;for(int i=0;i<16;++i)if(!restore||balls[5*i+4])active|=1U<<i;
  auto r=billiards::ruleEightBall(rules,active,facts);trace.insert(trace.end(),{double(r.state.turn),double(r.state.groups[0]),double(r.state.groups[1]),double(r.state.winner),double(r.state.foul),double(r.state.outcome),double(r.ballInHand),double(r.respotEight)});
  uint32_t n=trace.size();std::fwrite(&n,sizeof(n),1,stdout);std::fwrite(trace.data(),sizeof(double),trace.size(),stdout);std::fflush(stdout);
 }
}
