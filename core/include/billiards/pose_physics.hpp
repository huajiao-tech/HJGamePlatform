#pragma once
#include <array>
#include <functional>
#include <vector>

namespace billiards::pose_physics {
constexpr double radius = .028575, stepSeconds = .005;
constexpr double halfWidth = .477, halfHeight = .955;
struct Vec { double x=0,y=0,z=0; };
struct Quat { double x=0,y=0,z=0,w=1; };
enum State { Stationary=0, Rolling=1, Sliding=2, Falling=3, InPocket=4 };
struct Ball {
    int id=0;
    Vec pos{},vel{},omega{};
    Quat rot{};
    int state=Stationary,pocket=-1,pathIndex=0;
    bool onTable() const { return state!=Falling&&state!=InPocket; }
    bool moving() const { return state==Rolling||state==Sliding||state==Falling; }
};
struct Parameters {
    double mu=.019,muS=.22,rho=.03,m=.156,e=.86,maxPower=5,be=1;
    double maxSpinX=.2,maxSpinY=.3,wX=1,wY=1,wZ=.85,maxWZ=55,deltaWZF=.9;
};
struct Event { int kind,ball,other; double strength; };
void writeGeometry(double* output128);
/* A pure, self-contained 200 Hz context. No clock, rendering, rules or gift modifiers. */
class World {
public:
    Parameters parameters{};
    std::array<Ball,16> balls{};
    std::vector<int> order;
    std::vector<std::array<int,2>> pairs;
    std::function<void(const Event&)> observer;
    unsigned ticks=0;
    int fault=0;
    World();
    void reset();
    void setOrder(const std::vector<int>& ids);
    void strike(int id,double angle,double strength,double spinX,double spinY);
    bool advance();
    bool moving() const;
    bool canPlace(int id,double x,double y) const;
    bool place(int id,double x,double y);
    bool respot(int id,double x,double y);
private:
    void emit(int kind,int a,int b,double strength);
    bool prepare(bool stop);
    bool pair(Ball& a,Ball& b,bool stop);
    bool edges(Ball& b,bool stop);
    void update(Ball& b);
    void updateRotation(Ball& b);
    void updateFall(Ball& b);
};
}
