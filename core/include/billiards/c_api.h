#pragma once
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct billiards_ball_position {
    int id;
    double x;
    double y;
} billiards_ball_position;
const char* billiards_core_version(void);
/* Exactly 16 output entries required. Returns 0, or -1 on invalid output. */
int billiards_initial_layout(billiards_ball_position* out, size_t capacity);
#ifdef __cplusplus
}
#endif
