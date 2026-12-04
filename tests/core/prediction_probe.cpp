#include "billiards/prediction.hpp"
#include "billiards/practice.h"
#include "billiards/pocket_geometry.hpp"
#include <chrono>
#include <cstdio>
#include <cstring>
#include <thread>
using Clock=std::chrono::steady_clock;
void mix(uint64_t& hash,uint64_t value){for(int i=0;i<8;i++){hash^=(value>>(i*8))&255;hash*=1099511628211ULL;}}
void real(uint64_t& hash,double value){uint64_t bits;std::memcpy(&bits,&value,8);mix(hash,bits);}
int main(){
 std::printf("{\"simulationId\":\"%s\",\"shots\":[",practice_simulation_id());
 for(int example=0;example<6;example++){
  practice_reset_config(4,3);billiards::PredictionInput input;
  for(int i=0;i<80;i++)input.balls[i]=practice_state()[i];
  input.dy=1;input.power=example==2?.65:1;input.top=example==1?.4:0;input.side=example==1?-.3:0;input.rules.breaking=example!=2&&example!=4;
  if(example==5){input.balls[0]=.6295163816129589;input.balls[1]=.3304793102705498;input.dx=-.004317398875991676;input.dy=.9999906799900417;input.power=.7874649999916549;}
  if(example==3){input.dx=1;input.dy=0;input.power=.02;input.balls[8*5]=(billiards::pocket_geometry::W+billiards::pocket_geometry::SideOffset-billiards::pocket_geometry::SideRadius-.0002);input.balls[8*5+1]=1.27;input.balls[0]=(billiards::pocket_geometry::W+billiards::pocket_geometry::SideOffset-billiards::pocket_geometry::SideRadius-.0002)-(2*.0381+.0002);input.balls[1]=1.27;}
  const auto start=Clock::now();billiards::PredictionJob job(input);double first=-1,complete=-1,duration=-1;int count=0;uint64_t hash=14695981039346656037ULL;
  while(std::chrono::duration<double>(Clock::now()-start).count()<3){
   const auto batch=job.poll(64);const double elapsed=std::chrono::duration<double,std::milli>(Clock::now()-start).count();
   if(batch.status<0){std::fprintf(stderr,"prediction failed %d\n",batch.reason);return 1;}
   for(const auto&f:batch.frames){if(first<0)first=elapsed;count++;mix(hash,f.sequence);real(hash,f.time);mix(hash,f.kind);mix(hash,static_cast<uint64_t>(f.ball));mix(hash,static_cast<uint64_t>(f.other));for(double value:f.balls)real(hash,value);}
   if(batch.status==2){complete=elapsed;duration=batch.duration;break;}
   std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  if(complete<0)return 2;
  std::printf("%s{\"example\":%d,\"frames\":%d,\"duration\":%.17g,\"hash\":\"%016llx\",\"firstPrefixMs\":%.3f,\"completeMs\":%.3f}",example?",":"",example,count,duration,static_cast<unsigned long long>(hash),first,complete);
 }
 std::puts("]}");
}
