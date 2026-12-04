#include "billiards/practice.h"
#include "billiards/pocket_geometry.hpp"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace {
namespace pg = billiards::pocket_geometry;
void check(bool ok, const char* message) {
    if (!ok) { std::fprintf(stderr, "FAIL resting pocket: %s\n", message); std::exit(1); }
}
double* balls() { return const_cast<double*>(practice_state()); }
double* spin() { return const_cast<double*>(practice_angular()); }
std::array<double, 80> snapshot() {
    std::array<double, 80> result{};
    for (int i = 0; i < 80; ++i) result[i] = balls()[i];
    return result;
}
void empty(int physics = 4, int table = 3) {
    check(practice_reset_config(physics, table) == 1, "supported fixture version");
    for (int i = 0; i < 80; ++i) balls()[i] = 0;
    balls()[0] = .635; balls()[1] = .5; balls()[4] = 1;
}
void put(int id, double x, double y) {
    balls()[5 * id] = x; balls()[5 * id + 1] = y; balls()[5 * id + 4] = 1;
}
void stop(int id) {
    balls()[5 * id + 2] = balls()[5 * id + 3] = 0;
    for (int k = 0; k < 3; ++k) spin()[3 * id + k] = 0;
}
void begin() {
    check(practice_shoot(1, 0, .02) == 1, "begin a fresh shot");
    // Isolate a target ball's final roll; Worker tests exercise real cue contact.
    stop(0);
}
void roll(int id, double vx, double vy) {
    balls()[5 * id + 2] = vx; balls()[5 * id + 3] = vy;
    const double radius = practice_table_geometry()[3];
    spin()[3 * id] = -vy / radius; spin()[3 * id + 1] = vx / radius;
}
void fixture(int pocket, int id = 1) {
    const auto& well = pg::modernPockets[pocket];
    put(id, well.x-well.nx*(well.rx+.0002), well.y-well.ny*(well.rx+.0002));
    check(!pg::captured(pocket, balls()[5*id], balls()[5*id+1], pg::modern), "fixture starts before the shared drop boundary");
    for (const auto& edge : pg::modernSegments)
        check(pg::distance2(edge, balls()[5*id], balls()[5*id+1]) >= pg::NewR * pg::NewR, "fixture clears solid jaws");
}
void settle() {
    for (int tick = 0; tick < 12000 && practice_moving(); ++tick) {
        practice_step(); check(!practice_fault(), "solver succeeds");
    }
    check(!practice_moving(), "settles in the existing budget");
}
int pockets(int id) {
    int count = 0;
    for (int i = 0; i < practice_event_count(); ++i) {
        const auto* e = practice_events() + i * 8;
        if (e[2] == 4 && e[3] == id) ++count;
    }
    return count;
}
struct Trace { double time = -1, pocketTime = -1, settledTime = -1; int pocket = 0, settled = 0; bool cancel = false; };
int observe(double time, int kind, int id, int, void* data) {
    auto& trace = *static_cast<Trace*>(data);
    check(time >= trace.time, "observer time is monotonic"); trace.time = time;
    if (kind == 4) {
        check(trace.settled == 0 && !balls()[id * 5 + 4], "inactive pocket precedes settled");
        ++trace.pocket; trace.pocketTime = time;
        if (trace.cancel) return 0;
    }
    if (kind == 5) { ++trace.settled; trace.settledTime = time; }
    return 1;
}
}
int main() {
    // Regression: six centres from the old black-well/plane disagreement.
    for(int pocket=0;pocket<6;++pocket){
        const double u=pg::ReferenceUnit,x=pocket==2?-3*u:pocket==3?pg::W+3*u:pocket%2?pg::W-2.5*u:2.5*u;
        const double y=pocket<2?2.5*u:pocket<4?pg::H/2:pg::H-2.5*u;
        check(pg::restingPocket(x,y,pg::modern)==pocket,"black centre cannot remain a hanging ball");
        const auto hit=pg::sweep(x,y,0,0,1./240,pg::modern);
        check(hit.pocket==pocket&&hit.time==0,"zero-speed interior is captured immediately");
    }
    // Across the full speed range, unsupported lip crossings must pocket once,
    // including shallow approaches that used to travel down a long channel.
    for (int pocket=0;pocket<6;++pocket) for(double speed:{.01,.05,.2,1.,3.,6.,12.,100.}) for(double angle:{-.16,0.,.16}) {
        const auto& p=pg::modernPockets[pocket];
        const double nx=p.nx*std::cos(angle)-p.ny*std::sin(angle),ny=p.nx*std::sin(angle)+p.ny*std::cos(angle);
        const double distance=speed<.2?.0001:speed<1?.02:.18;
        empty();put(1,p.x-nx*(p.rx+distance),p.y-ny*(p.rx+distance));
        const auto initial=snapshot();check(practice_restore_settled(4,3,initial.data(),80),"approach is a valid authoritative snapshot");
        begin();roll(1,nx*speed,ny*speed);
        double last=1.4*speed*speed;
        for(int tick=0;tick<12000&&practice_moving();++tick){
            practice_step();check(!practice_fault(),"six-lip speed/angle matrix has no solver fault");
            double energy=0;for(int id=0;id<16;++id)if(balls()[id*5+4]){
                energy+=std::pow(balls()[id*5+2],2)+std::pow(balls()[id*5+3],2);
                for(int k=0;k<3;++k)energy+=.4*pg::NewR*pg::NewR*std::pow(spin()[id*3+k],2);
            }
            check(energy<=last+1e-8,"pocket lips add no energy");last=energy;
        }
        check(!practice_moving()&&!balls()[9]&&pockets(1)==1,"144 fast/slow/angled approaches pocket exactly once");
    }
    const std::array<std::array<double,2>,6> ends{{
        {{-pg::CornerEndOut,pg::CornerEndAlong}},{{pg::W+pg::CornerEndOut,pg::CornerEndAlong}},
        {{-pg::NewDepth,pg::H/2+pg::NewThroat}},{{pg::W+pg::NewDepth,pg::H/2+pg::NewThroat}},
        {{-pg::CornerEndOut,pg::H-pg::CornerEndAlong}},{{pg::W+pg::CornerEndOut,pg::H-pg::CornerEndAlong}}
    }};
    for(int pocket=0;pocket<6;++pocket){
        const auto& p=pg::modernPockets[pocket];const auto& e=ends[pocket];
        const double d=std::hypot(p.x-e[0],p.y-e[1]),dx=(p.x-e[0])/d,dy=(p.y-e[1])/d;
        const double x=e[0]+dx*pg::NewR,y=e[1]+dy*pg::NewR;
        check(pg::captured(pocket,x,y,pg::modern)&&pg::restingPocket(x,y,pg::modern)==pocket,"centre inside black well overrides jaw support");
        empty();put(1,x,y);auto dropped=snapshot();
        check(!practice_restore_settled(4,3,dropped.data(),80),"active ball inside well cannot restore");
        dropped[9]=0;check(practice_restore_settled(4,3,dropped.data(),80),"inactive pocketed ball restores");
    }
    for (int pocket = 0; pocket < 6; ++pocket) {
        const auto& p=pg::modernPockets[pocket];
        const double x=p.x-p.nx*p.rx,y=p.y-p.ny*p.rx;
        check(pg::captured(pocket,x-p.nx*.5e-9,y-p.ny*.5e-9,pg::modern),
              "CCD, restore and stop share sub-nanometre circle tolerance");
        check(!pg::captured(pocket,x-p.nx*2e-9,y-p.ny*2e-9,pg::modern),
              "a point beyond circle tolerance remains supported by the table");
        empty(); fixture(pocket); Trace trace;
        practice_set_observer(observe, &trace); begin();
        const auto& well = pg::modernPockets[pocket];
        roll(1, .01 * well.nx, .01 * well.ny); settle();
        check(!balls()[9] && pockets(1) == 1, "slow target crosses each of six short pocket lips exactly once");
        check(practice_facts()->pocket_mask == 2 && practice_facts()->pocket_count == 1 &&
              practice_facts()->pocket_order[0] == 1, "authoritative pocket facts preserved");
        check(trace.pocket == 1 && trace.settled == 1, "observer sees pocket then settled");
        for (int i = 0; i < 3; ++i) practice_step();
        check(pockets(1) == 1, "extra ticks cannot duplicate a pocket");
        const auto final = snapshot();
        check(practice_restore_settled(4, 3, final.data(), 80) == 1 && snapshot() == final,
              "unchanged SDK restore accepts post-pocket snapshot");
    }
    // Defensive stop recovery uses the same region, including a tangential
    // last motion that has no outward sweep-plane crossing in that step.
    for (bool firstHalf : {false, true}) {
        empty(); fixture(2); Trace trace; practice_set_observer(observe, &trace); begin();
        roll(1,-.01,0);practice_step();
        balls()[5]=-pg::SideDrop-.0001;
        roll(1,0,firstHalf?.0061:.0063);settle();
        check(trace.pocket==1&&trace.settled==1,"both friction halves recover one pocket");
        check(trace.pocketTime<=trace.settledTime,"mouth entry is never delayed until after settled");
    }
    const double inner=-pg::SideOffset+pg::SideRadius;
    check(pg::restingPocket(inner,pg::H/2,pg::modern)==2,"exact drop boundary");
    check(pg::restingPocket(inner+.5e-9,pg::H/2,pg::modern)==2,"metre tolerance accepted");
    check(pg::restingPocket(inner+2e-9,pg::H/2,pg::modern)==-1,"outside drop boundary rejected");
    check(pg::restingPocket(-.003,pg::H/2+.06,pg::modern)==-1,"centre outside well is not swallowed");
    check(pg::restingPocket(.635,1.27,pg::modern)==-1,"ordinary cloth never captured");
    // Merely overlapping the visible mouth must not swallow a supported ball.
    empty(); put(1, -.003, pg::H / 2); begin(); roll(1, -.01, 0); settle();
    check(balls()[9] && pockets(1) == 0, "partial well overlap is not an automatic pocket");
    // The new rule must not sweep old stationary shelf balls into another player's score.
    empty(); fixture(3); begin(); practice_step();
    check(balls()[9] && pockets(1) == 0, "stationary pre-existing shelf ball remains");
    check(practice_shoot(1, 0, .02) == 1, "unrelated subsequent shot"); settle();
    check(balls()[9] && pockets(1) == 0, "unrelated shot does not credit historical pocket");
    // A ball moved on a prior shot/restored snapshot is not considered moved now.
    for (int mode = 0; mode < 3; ++mode) {
        empty(); fixture(3); begin(); roll(1, .01, 0); practice_step(); stop(1);
        const auto saved = snapshot();
        if (mode == 0) begin();
        if (mode == 1) check(practice_restore_settled(4, 3, saved.data(), 80), "restore shelf checkpoint");
        if (mode == 2) { empty(); fixture(3); }
        practice_step();
        check(balls()[9], "shot, restore and reset clear displacement bookkeeping");
    }
    // Both pockets stop on one tick: deterministic order, one event per ball.
    empty(); fixture(2, 9); fixture(3, 1); begin(); roll(9, -.01, 0); roll(1, .01, 0); settle();
    check(practice_facts()->pocket_count == 2 && practice_facts()->pocket_order[0] == 1 &&
          practice_facts()->pocket_order[1] == 9, "same-time stops use ascending ball id");
    // Cue scratch uses the same pocket fact and existing end-of-shot respot.
    empty(); fixture(3, 0); begin(); roll(0, .01, 0); settle();
    check((practice_facts()->pocket_mask & 1U) && pockets(0) == 1 && balls()[4] == 1,
          "cue pocket is recorded then respotted normally");
    empty(); fixture(3, 8); begin(); roll(8, .01, 0); settle();
    check((practice_facts()->pocket_mask & (1U << 8)) && pockets(8) == 1, "black ball uses normal facts");
    // Observer cancellation on the supplemental POCKET must stop before SETTLED.
    empty(); fixture(3); Trace cancelled; cancelled.cancel = true;
    practice_set_observer(observe, &cancelled); begin(); roll(1, .01, 0);
    for (int i = 0; i < 12000 && practice_moving() && !practice_fault(); ++i) practice_step();
    check(practice_fault() == 4 && cancelled.pocket == 1 && cancelled.settled == 0,
          "observer abort is propagated without false success");
    const auto aborted = snapshot(); practice_step();
    check(snapshot() == aborted, "aborted simulation cannot continue");
    // Table 2's historical hanging-ball behavior stays unchanged.
    for (int physics : {2, 3}) {
        empty(physics, 2); put(1, pg::W + .047, pg::H / 2); begin(); roll(1, .01, 0); settle();
        check(balls()[9] && pockets(1) == 0, "legacy table remains unchanged");
    }
    std::puts("PASS resting pockets: six wells, boundaries, facts, timeline, restore, history, cancellation and legacy");
}
