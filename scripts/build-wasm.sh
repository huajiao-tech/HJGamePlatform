#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
compiler="${WASI_SDK_PATH:?Set WASI_SDK_PATH to WASI SDK 27.0}/bin/clang++"
if [[ ! -x "$compiler" || "$(head -n 1 "$WASI_SDK_PATH/VERSION" 2>/dev/null)" != 27.0 ]]; then
    echo 'WASI_SDK_PATH must point to WASI SDK 27.0.' >&2
    exit 1
fi
output="${1:-$root/build/wasm/billiards-core.wasm}"
python3 "$root/scripts/generate-simulation-id.py" --check
mkdir -p "$(dirname "$output")"
exports=(practice_simulation_id practice_version practice_reset practice_state practice_shoot practice_shoot_spin
    practice_shoot_rule_spin practice_step practice_moving practice_fault practice_aim practice_angular practice_motion
    practice_event_version practice_event_count practice_events practice_clear_events practice_events_dropped
    practice_reset_version practice_physics_version practice_reset_config practice_table_version practice_table_geometry
    practice_step_seconds practice_restore_buffer practice_restore_settled practice_can_place
    match_version match_reset match_reset_version match_reset_config match_record_stride match_meta match_ready match_shoot
    match_shoot_spin match_place match_can_place match_resign match_step match_record_count match_records
    web_client_input web_client_poses web_client_restore web_prediction_start web_prediction_step
    web_prediction_frames web_prediction_frame_count web_prediction_steps web_prediction_duration)
link_args=()
for symbol in "${exports[@]}"; do link_args+=("-Wl,--export=$symbol"); done
"$compiler" -std=c++17 -O2 -DNDEBUG -fno-exceptions -ffp-contract=off -mexec-model=reactor \
    -Wl,--export-memory "${link_args[@]}" -I "$root/core/include" \
    "$root/core/src/"{practice,pose_physics,eight_ball,match,web_client}.cpp -o "$output"
