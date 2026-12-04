#pragma once
#ifdef __cplusplus
extern "C" {
#endif
/* Local 1v1 API v2. Phase: waiting=0, aim=1, moving=2, place=3, over=4, fault=5.
 * Commands return 1 accepted; -1 phase, -2 actor, -3 version, -4 parameter,
 * -5 physics fault, -6 full journal. Only accepted operations mutate state.
 * meta[20]: phase, turn, group0, group1, winner, foul, outcome, break, version,
 * shots, readyMask, activeMask, remaining0, remaining1, remainingSeconds,
 * firstContact, lastPocketMask, respottedEight, tick, lastActor.
 * Journal rows[10]: opcode, tick, actor, expectedVersion, a,b,c, resultingVersion, top, side.
 * Opcodes ready=1 (a boolean), shoot=2 (dx,dy,power), place=3 (x,y), resign=4.
 * Timeout is derived from fixed ticks and does not add a command row. */
int match_version(void);
void match_reset(void);
int match_reset_version(int physics);
int match_reset_config(int physics,int table);
int match_record_stride(void);
int match_shoot_spin(int actor,double version,double dx,double dy,double power,double top,double side);
const double* match_meta(void);
int match_ready(int actor,int ready);
int match_shoot(int actor,double version,double dx,double dy,double power);
int match_place(int actor,double version,double x,double y);
int match_can_place(double x,double y);
int match_resign(int actor,double version);
void match_step(void); /* exactly 1/240 s; call even when aiming to advance local clock */
int match_record_count(void);
const double* match_records(void);
#ifdef __cplusplus
}
#endif
