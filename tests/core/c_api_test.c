#include "billiards/c_api.h"
#include <string.h>
int main(void) {
    billiards_ball_position balls[16];
    if (billiards_initial_layout(NULL,16)!=-1) return 1;
    if (billiards_initial_layout(balls,15)!=-1) return 2;
    if (billiards_initial_layout(balls,16)!=0) return 3;
    if (strcmp(billiards_core_version(),"0.1.0-foundation")!=0) return 4;
    for(int i=0;i<16;++i) if(balls[i].id!=i) return 5;
    return 0;
}
