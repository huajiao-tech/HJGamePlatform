#pragma once
#ifdef __cplusplus
extern "C" {
#endif
/* Local practice ABI, version 2. Single instance. SI units; state is 16 x
 * (x, y, vx, vy, active). Angular velocity is separate, in rad/s. Rules are in match.h. */
typedef struct PracticeFacts {
    int first_contact;
    int rail_after_contact;
    unsigned object_rails;
    unsigned pocket_mask;
    int pocket_order[16];
    int pocket_count;
} PracticeFacts;
const PracticeFacts* practice_facts(void);
int practice_can_place(int id,double x,double y);
int practice_place_ball(int id,double x,double y);
int practice_respot(int id,double x,double y);
int practice_version(void);
const char* practice_simulation_id(void);
void practice_reset(void); /* New sessions use physics 5/table 4; extended poses are in practice_pose.h. */
int practice_reset_version(int physics); /* Historical shortcut: physics 1/2 with table 1. */
int practice_physics_version(void);
/* Context-bound synchronous observer for Worker and native prediction. Read borrowed state immediately; never mutate/reenter.
 * kind 0=end step, 1=cue, 2=ball, 3=cushion, 4=pocket, 5=settled (after cue respot), 6=rule respot, 7=presentation detail anchor.
 * Return 0 to abort with fault=4; reset detaches. No queue or silently dropped frames. */
typedef int (*PracticeObserver)(double time,int kind,int ball,int other,void* context);
void practice_set_observer(PracticeObserver observer,void* context);
/* Atomic restore of a trusted settled snapshot: 80 doubles x,y,0,0,active; cue active.
 * Failure leaves state/configuration/observer unchanged; success clears facts and observer. */
int practice_restore_settled(int physics,int table,const double* state,int count);
// SDK staging area: writing here does not mutate live geometry until restore succeeds.
double* practice_restore_buffer();
int practice_table_version(void);
int practice_reset_config(int physics,int table); /* Supported: (1,1), (2,1), (2,2). */
/* 128 doubles: header[8] version,W,H,R,segmentCount,pocketCount,segmentStride,pocketStride;
 * segments[4]=ax,ay,bx,by; pockets[8]=cx,cy,rx,ry,outwardNx,outwardNy,planeK,index. */
const double* practice_table_geometry(void);
/* Observational bounded event queue (does not affect physics/replay state).
 * Row[8]: sequence, shot time seconds, type, ball, other, x, y, strength m/s.
 * Types: cue=1, ball=2, cushion=3, pocket=4, settled=5. */
int practice_event_version(void);
int practice_event_count(void);
const double* practice_events(void);
int practice_events_dropped(void);
void practice_clear_events(void);
const double* practice_angular(void); /* 16 x (wx,wy,wz). */
const double* practice_motion(void); /* 0 rest, 1 slide, 2 roll, 3 spin, 4 pocket. */
// Shared match/Worker entry: breaking comes from trusted rule state, never client input.
int practice_shoot_rule_spin(double dx,double dy,double power,double top,double side,int breaking);
int practice_shoot_spin(double dx,double dy,double power,double top,double side);
const double* practice_state(void);
int practice_shoot(double dx, double dy, double power);
void practice_step(void); /* 5ms in physics 5; historical versions use 1/240s. */
int practice_moving(void);
int practice_fault(void); /* 1 CCD budget, 2 cue respot, 3 overlap, 4 observer abort; reset required. */
const double* practice_aim(double dx, double dy); /* x,y,distance,ball ID */
#ifdef __cplusplus
}
#endif
