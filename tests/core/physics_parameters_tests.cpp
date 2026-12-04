#include "billiards/practice.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

namespace {
constexpr double dt = 1.0 / 240;
double radius = .0381;
void check(bool ok, const char* why) {
    if (!ok) { std::fprintf(stderr, "FAIL pooltool parameters: %s\n", why); std::exit(1); }
}
void near(double actual, double expected, double tolerance, const char* why) {
    check(std::abs(actual - expected) <= tolerance, why);
}
double* balls() { return const_cast<double*>(practice_state()); }
double* spin() { return const_cast<double*>(practice_angular()); }
void empty(int version, double x = .2, double y = .7) {
    const int table = version == 4 ? 3 : 2;
    radius = version == 4 ? .0381 : .028575;
    check(practice_reset_config(version, table) == 1, "version accepted");
    for (int i = 0; i < 80; ++i) balls()[i] = 0;
    balls()[0] = x; balls()[1] = y; balls()[4] = 1;
}
double energy() {
    double value = 0;
    for (int i = 0; i < 16; ++i) if (balls()[5*i+4]) {
        value += balls()[5*i+2]*balls()[5*i+2] + balls()[5*i+3]*balls()[5*i+3];
        for (int k = 0; k < 3; ++k) value += .4*radius*radius*spin()[3*i+k]*spin()[3*i+k];
    }
    return value;
}
void step() {
    const double before = energy();
    practice_step();
    check(!practice_fault(), "no solver fault");
    check(energy() <= before + 1e-8, "total kinetic energy cannot increase");
    for (int i = 0; i < 80; ++i) check(std::isfinite(balls()[i]), "finite linear state");
    for (int i = 0; i < 48; ++i) check(std::isfinite(spin()[i]), "finite spin state");
}
void settle() {
    for (int i = 0; i < 12000 && practice_moving(); ++i) step();
    check(!practice_moving(), "settles within the Worker simulation budget");
}
struct Contact { int kind = 0; double vx = 0, vy = 0, otherVx = 0, otherVy = 0; };
int contact(double, int kind, int first, int other, void* context) {
    auto& out = *static_cast<Contact*>(context);
    if (!out.kind && (kind == 2 || kind == 3)) {
        out.kind = kind; out.vx = balls()[5*first+2]; out.vy = balls()[5*first+3];
        if (kind == 2) { out.otherVx = balls()[5*other+2]; out.otherVy = balls()[5*other+3]; }
    }
    return 1;
}
void contacts(int version, double rolling, double ballRestitution, double ballFriction,
              double cushionRestitution, double cushionFriction) {
    // Known rolling approach, one impact in this tick. Observe before post-step friction.
    const double incoming = 1 - rolling*dt/2;
    empty(version, .3);
    balls()[2] = 1; spin()[1] = 1/radius; spin()[2] = 100;
    balls()[5] = .3 + 2*radius + .001; balls()[6] = .7; balls()[9] = 1;
    Contact hit;
    practice_set_observer(contact, &hit); step(); practice_set_observer(nullptr, nullptr);
    check(hit.kind == 2, "ball impact detected");
    near(hit.otherVx - hit.vx, ballRestitution*incoming, 1e-10, "normal relative speed matches restitution");
    near(hit.otherVy, ballFriction*(1+ballRestitution)*incoming/2, 1e-10, "saturated ball friction transfers side spin");
    empty(version, 1.27-radius-.001);
    balls()[2] = 1; spin()[1] = 1/radius; spin()[2] = 100;
    hit = {};
    practice_set_observer(contact, &hit); step(); practice_set_observer(nullptr, nullptr);
    check(hit.kind == 3, "rail impact detected");
    near(hit.vx, -cushionRestitution*incoming, 1e-10, "rail normal restitution");
    near(hit.vy, -cushionFriction*(1+cushionRestitution)*incoming, 1e-10, "saturated rail friction changes rebound direction");
}
}

int main() {
    for (int version : {3, 4}) {
        const double rolling = version == 4 ? .0981 : .30;
        empty(version);
        balls()[2] = .4; spin()[1] = .4/radius;
        for (int i = 0; i < 120; ++i) step();
        near(balls()[2], .4-rolling*.5, 1e-10, "rolling speed follows analytical deceleration");
        near(balls()[0], .2+.4*.5-.5*rolling*.5*.5, 1e-9, "rolling position follows analytical distance");
        settle();
        near(balls()[0]-.2, .4*.4/(2*rolling), .001, "rolling stopping distance");
        empty(version);
        check(practice_shoot(1, 0, .1) == 1, "ordinary shot accepted");
        for (int i = 0; i < 13; ++i) step();
        near(balls()[2], .38-1.962*13*dt, 1e-10, "sliding deceleration retained");
        settle();
        near(balls()[0]-.2, version == 4 ? .39353 : .14081, .001, "ten-percent center shot distance");
        empty(version);
        spin()[2] = 20;
        for (int i = 0; i < 240; ++i) step();
        near(spin()[2], version == 4 ? 9.1 : 8, 1e-9, "pure spin decay");
        near(balls()[0], .2, 0, "pure side spin does not translate");
        settle();
        contacts(version, rolling, version == 4 ? .95 : .94, version == 4 ? .05 : .04,
                 version == 4 ? .85 : .82, version == 4 ? .2 : .18);
    }
    empty(4);
    double saved[80]; std::memcpy(saved, balls(), sizeof saved);
    check(!practice_reset_config(4, 2) && !practice_reset_config(5, 3) &&
          !std::memcmp(saved, balls(), sizeof saved) && practice_physics_version() == 4,
          "invalid configurations cannot replace physics 4");
    check(practice_restore_settled(4, 3, saved, 80) == 1, "physics 4 snapshot restoration");
    check(!practice_shoot_spin(1, 0, .5, 1, 1) && !practice_moving(), "invalid spin disk leaves settled state");
    check(practice_shoot_spin(1, 0, .2, .4, -.3) == 1, "replay input accepted");
    for (int i = 0; i < 72; ++i) step();
    double position[80], angular[48];
    std::memcpy(position, balls(), sizeof position); std::memcpy(angular, spin(), sizeof angular);
    empty(4); practice_shoot_spin(1, 0, .2, .4, -.3);
    for (int i = 0; i < 72; ++i) step();
    check(!std::memcmp(position, balls(), sizeof position) && !std::memcmp(angular, spin(), sizeof angular),
          "same build reproduces mid-shot position and spin");
    // Existing table3_tests.cpp retains 400 spin shots and 48 dense breaks on (4,3).
    std::puts("PASS pooltool parameters: analytical travel/decay, contact response, legacy physics 3, versions and replay");
}
