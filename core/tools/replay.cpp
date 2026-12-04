#include "billiards/match.h"
#include "billiards/practice.h"
#include <cmath>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <sstream>
int main(int argc,char** argv){
    try {
        if(argc!=2)throw std::runtime_error("expected replay text fixture");
        std::ifstream in(argv[1]);double finish;int count,physics=1,table=1,stride=8;bool modern=false;
        std::string header;std::getline(in,header);std::istringstream h(header);
        if(header.rfind("v3 ",0)==0){std::string tag;h>>tag>>physics>>table;modern=true;stride=10;}
        else if(header.rfind("v2 ",0)==0){std::string tag;h>>tag>>physics;modern=true;stride=10;}
        if(!(h>>finish>>count)||!std::isfinite(finish)||std::floor(finish)!=finish||finish<0||finish>12000000||count<0||count>4096)throw std::runtime_error("bad header");
        if(!match_reset_config(physics,table))throw std::runtime_error("unsupported physics/table");
        for(int i=0;i<count;i++){
            double op[10]{};for(int k=0;k<stride;++k)if(!(in>>op[k])||!std::isfinite(op[k]))throw std::runtime_error("truncated command");
            if(op[1]<match_meta()[18]||op[1]>finish||std::floor(op[1])!=op[1]||(op[2]!=0&&op[2]!=1))throw std::runtime_error("bad command tick/actor");
            if(op[0]==1&&op[4]!=0&&op[4]!=1)throw std::runtime_error("bad ready value");
            while(match_meta()[18]<op[1]){const auto phase=match_meta()[0];if(phase<1||phase>3)throw std::runtime_error("clock cannot advance");match_step();}
            if(match_meta()[18]!=op[1]||match_meta()[8]!=op[3])throw std::runtime_error("tick/version mismatch");
            const int actor=static_cast<int>(op[2]);int code=0;
            if(op[0]==1)code=match_ready(actor,static_cast<int>(op[4]));
            if(op[0]==2)code=match_shoot_spin(actor,op[3],op[4],op[5],op[6],op[8],op[9]);
            if(op[0]==3)code=match_place(actor,op[3],op[4],op[5]);
            if(op[0]==4)code=match_resign(actor,op[3]);
            if(code!=1||match_meta()[8]!=op[7])throw std::runtime_error("command rejected/version mismatch");
        }
        while(match_meta()[18]<finish){if(match_meta()[0]<1||match_meta()[0]>3)throw std::runtime_error("bad end tick");match_step();}
        double maxDiff=0;
        for(int i=0;i<(modern?148:100);i++){
            double expected;if(!(in>>expected))throw std::runtime_error("truncated expected state");
            const double actual=i<20?match_meta()[i]:i<100?practice_state()[i-20]:practice_angular()[i-100];
            const double difference=std::abs(actual-expected);if(difference>maxDiff)maxDiff=difference;
            if(!std::isfinite(expected)||!std::isfinite(actual)||difference>1e-8)throw std::runtime_error("final state differs");
        }
        if(!modern&&(match_meta()[0]!=4||match_meta()[6]!=4))throw std::runtime_error("not legal eight win");
        std::cout<<"PASS native replay of Wasm journal; winner="<<match_meta()[4]<<", shots="<<match_meta()[9]<<", max difference="<<maxDiff<<"\n";
    }catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}
}
