#pragma once
#ifdef __cplusplus
extern "C" {
#endif
/* Internal extended pose contract. Existing practice_state() remains 16 x 5.
 * Physics 5/table 4 use centre-origin metre coordinates. State:
 * 0 stationary, 1 rolling, 2 sliding, 3 falling, 4 in pocket. Active means
 * collidable on the table, independently of the visibility of falling balls. */
typedef struct PracticePose {
    int id;
    double x, y, z;
    int active;
    double qx, qy, qz, qw;
    int state, pocket, pocket_path_idx;
} PracticePose;
const PracticePose* practice_poses(void);
/* Exactly sixteen ordered, settled poses. Failure leaves live state unchanged. */
int practice_restore_pose_settled(int physics, int table, const PracticePose* poses, int count);
double practice_step_seconds(void);
/* Normalized strength for the current synchronous PracticeObserver callback. */
double practice_last_event_strength(void);
#ifdef __cplusplus
}
#endif
