#include "billiards/table.hpp"
#include <iomanip>
#include <iostream>
int main() {
    const auto table=billiards::Table::rack();
    std::cout<<std::setprecision(12)<<"{\"width\":"<<table.width<<",\"height\":"<<table.height
             <<",\"radius\":"<<table.radius<<",\"balls\":[";
    bool first=true;
    for (const auto& b:table.balls) {
        if (!first) std::cout<<',';
        first=false;
        std::cout<<"{\"id\":"<<b.id<<",\"x\":"<<b.position.x<<",\"y\":"<<b.position.y<<'}';
    }
    std::cout<<"]}\n";
}
