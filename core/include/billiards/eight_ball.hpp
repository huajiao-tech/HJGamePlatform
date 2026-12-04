#pragma once
namespace billiards {
enum class Group : int { Open=0, Solid=1, Stripe=2 };
enum class Foul : int { None=0, NoContact=1, WrongFirst=2, Scratch=3, NoRail=4, IllegalBreak=5, Timeout=6 };
enum class Outcome : int { None=0, Pass=1, Continue=2, Foul=3, Win=4, Loss=5, Resign=6 };
struct EightBallState {
    int turn=0;
    Group groups[2]={Group::Open,Group::Open};
    bool breaking=true;
    int winner=-1;
    Foul foul=Foul::None;
    Outcome outcome=Outcome::None;
};
struct ShotFacts {
    int firstContact=-1;
    bool railAfterContact=false;
    unsigned objectRails=0;
    unsigned pocketMask=0;
    int pocketOrder[16]={};
    int pocketCount=0;
};
struct Ruling {
    EightBallState state;
    bool ballInHand=false;
    bool respotEight=false;
};
constexpr unsigned solidMask=0x00feU, stripeMask=0xfe00U;
Group ballGroup(int id);
int countGroup(unsigned activeMask,Group group);
// Input is the settled, ordered physics facts and the active mask BEFORE the shot.
// No scene objects, I/O, global state, or platform dependencies.
Ruling ruleEightBall(const EightBallState& before,unsigned activeBefore,const ShotFacts& facts);
}
