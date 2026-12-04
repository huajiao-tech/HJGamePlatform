#include "billiards/c_api.h"
#include "billiards/table.hpp"
extern "C" const char* billiards_core_version(void) { return "0.1.0-foundation"; }
extern "C" int billiards_initial_layout(billiards_ball_position* out, size_t capacity) {
    if (!out || capacity<16) return -1;
    const auto table=billiards::Table::rack();
    for (size_t i=0;i<16;++i) {
        const auto& b=table.balls[i];
        out[i]={b.id,b.position.x,b.position.y};
    }
    return 0;
}
