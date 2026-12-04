#include "billiards/table.hpp"
#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>

void require(bool value,const char* message) {if(!value) throw std::runtime_error(message);}
int main() {
    try {
        auto t=billiards::Table::rack();
        require(billiards::valid(t),"rack must contain 16 non-overlapping bounded balls");
        require(std::abs(t.balls[8].position.x-t.width/2)<1e-12,"eight centered");
        const auto origin=t.balls[0].position;
        auto h=billiards::aim(t,origin,{0,1});
        require(h.ball_id==1,"break aim hits apex first");
        require(std::abs(h.cue_center.y-(t.balls[1].position.y-2*t.radius))<1e-9,"cue center stops two radii from object");
        h=billiards::aim(t,origin,{-1,0});
        require(h.ball_id==-1 && std::abs(h.cue_center.x-t.radius)<1e-12,"left cushion boundary");
        const auto scaled=billiards::aim(t,origin,{0,100});
        require(scaled.ball_id==1,"aim direction magnitude invariant");
        bool invalid=false;
        try {billiards::aim(t,origin,{0,0});} catch(const std::invalid_argument&) {invalid=true;}
        require(invalid,"zero direction rejected");
        invalid=false;
        try {billiards::aim(t,origin,{std::numeric_limits<double>::infinity(),0});} catch(const std::invalid_argument&) {invalid=true;}
        require(invalid,"nonfinite direction rejected");
        t.balls[2].position=t.balls[1].position;
        require(!billiards::valid(t),"overlapping rack rejected");
        t=billiards::Table::rack();t.balls[2].id=1;
        require(!billiards::valid(t),"duplicate IDs rejected");
        std::cout<<"PASS: rack and aim geometry; shot physics is not implemented\n";
        return 0;
    } catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
}
