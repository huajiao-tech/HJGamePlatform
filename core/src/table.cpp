#include "billiards/table.hpp"
#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace billiards {
namespace {
double dot(Vec2 a, Vec2 b) { return a.x*b.x + a.y*b.y; }
bool finite(Vec2 v) { return std::isfinite(v.x) && std::isfinite(v.y); }
}
Table Table::rack() {
    Table t{};
    t.balls[0] = {0, {width/2, height/4}};
    // Eight in the center, opposing groups at the back corners.
    constexpr std::array<int, 15> order{1, 9, 2, 10, 8, 3, 4, 11, 5, 12, 6, 13, 7, 14, 15};
    constexpr double gap = 0.000002;
    const double spacing = 2*radius + gap;
    int index = 0;
    for (int row=0; row<5; ++row) {
        for (int column=0; column<=row; ++column) {
            const int id = order[static_cast<size_t>(index++)];
            t.balls[static_cast<size_t>(id)] = {
                id, {width/2 + (column-row/2.0)*spacing,
                     height*0.70 + row*std::sqrt(3.0)*spacing/2}};
        }
    }
    return t;
}

bool valid(const Table& t) {
    std::array<bool,16> seen{};
    for (size_t i=0; i<t.balls.size(); ++i) {
        const auto& b=t.balls[i];
        if (b.id<0 || b.id>=16 || seen[static_cast<size_t>(b.id)] || !finite(b.position)) return false;
        seen[static_cast<size_t>(b.id)]=true;
        if (b.position.x<Table::radius || b.position.x>Table::width-Table::radius ||
            b.position.y<Table::radius || b.position.y>Table::height-Table::radius) return false;
        for (size_t j=0; j<i; ++j) {
            const Vec2 delta{b.position.x-t.balls[j].position.x, b.position.y-t.balls[j].position.y};
            if (dot(delta,delta)<4*Table::radius*Table::radius-1e-12) return false;
        }
    }
    return true;
}

AimHit aim(const Table& table, Vec2 origin, Vec2 direction) {
    const double length=std::hypot(direction.x,direction.y);
    if (!valid(table) || !finite(origin) || !finite(direction) ||
        !std::isfinite(length) || length<1e-12 ||
        origin.x<Table::radius || origin.x>Table::width-Table::radius ||
        origin.y<Table::radius || origin.y>Table::height-Table::radius)
        throw std::invalid_argument("invalid aim geometry");
    direction={direction.x/length,direction.y/length};
    double distance=std::numeric_limits<double>::infinity();
    if (direction.x>0) distance=std::min(distance,(Table::width-Table::radius-origin.x)/direction.x);
    if (direction.x<0) distance=std::min(distance,(Table::radius-origin.x)/direction.x);
    if (direction.y>0) distance=std::min(distance,(Table::height-Table::radius-origin.y)/direction.y);
    if (direction.y<0) distance=std::min(distance,(Table::radius-origin.y)/direction.y);
    int id=-1;
    for (const auto& ball:table.balls) {
        if (ball.id==0) continue;
        const Vec2 relative{origin.x-ball.position.x,origin.y-ball.position.y};
        const double projection=dot(relative,direction);
        const double c=dot(relative,relative)-4*Table::radius*Table::radius;
        if (c < -1e-12) throw std::invalid_argument("cue origin overlaps an object ball");
        const double discriminant=projection*projection-c;
        if (discriminant<0) continue;
        const double hit=-projection-std::sqrt(discriminant);
        if (hit>=0 && hit<distance) {distance=hit; id=ball.id;}
    }
    return {{origin.x+direction.x*distance,origin.y+direction.y*distance},distance,id};
}
} // namespace billiards
