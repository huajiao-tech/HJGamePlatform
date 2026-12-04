import { sys } from 'cc';
import { callNativeHost } from './NativeHost';

export type OperationLogEventName = 'session_start' | 'session_stop' | 'scene_ready' |
    'connection_state' | 'credential_renewal' | 'room_phase' | 'command_submit' |
    'command_retry' | 'command_ack' | 'command_reject' | 'match_result' | 'sdk_error' | 'shot_prediction' | 'trajectory_switch' | 'prediction_defect' | 'presentation_overflow';
export type OperationLogCommand = 'join' | 'leave' | 'ready' | 'start' | 'shot' |
    'place' | 'resign' | 'rematch' | 'end_match';
export interface OperationLogInput {
    event: OperationLogEventName;
    roomId?: string;
    matchId?: string;
    revision?: number;
    turnId?: number;
    seat?: number;
    operationId?: string;
    command?: OperationLogCommand;
    result?: string;
    reason?: string;
    params?: Record<string, unknown>;
}
export interface OperationLogEventV1 extends OperationLogInput {
    schema: 1;
    clientTimeMs: number;
}
export type OperationLogSink = (event: OperationLogInput) => void;

const events = new Set<OperationLogEventName>([
    'session_start', 'session_stop', 'scene_ready', 'connection_state',
    'credential_renewal', 'room_phase', 'command_submit', 'command_retry',
    'command_ack', 'command_reject', 'match_result', 'sdk_error', 'shot_prediction', 'trajectory_switch', 'prediction_defect', 'presentation_overflow',
]);
const commands = new Set<OperationLogCommand>([
    'join', 'leave', 'ready', 'start', 'shot', 'place', 'resign', 'rematch', 'end_match',
]);
const paramKeys = new Set([
    'ready', 'directionX', 'directionY', 'power', 'spinTop', 'spinSide', 'x', 'y',
    'attempt', 'state', 'phase', 'winnerSeat', 'outcome', 'presentationMs', 'errorM', 'frameGapMs', 'latencyMs', 'simulationId', 'errorPx', 'physicsHz', 'steps', 'computeMs', 'batches', 'batchP95Ms', 'batchP99Ms',
    'maxBatchMs', 'maxStepMs', 'startMs', 'physicsComputeMs', 'physicsBatchP95Ms', 'physicsBatchP99Ms', 'batchQuantileResolutionMs', 'simulatedSeconds', 'totalFrames', 'queuedFrames', 'settled', 'bufferMs', 'targetMs',
    'exhausted', 'debt', 'residentFrames', 'residentPeak', 'eventTimeErrorMs', 'eventMismatch', 'viewportWidth', 'viewportHeight', 'activeMismatchMask', 'authorityLatencyMs', 'frameP95Ms', 'frameP99Ms',
    'finalCompared', 'finalErrorM', 'finalErrorPx', 'finalActiveMismatchMask', 'durationErrorMs',
    ...Array.from({ length: 16 }, (_, id) => `ball${id}ErrorM`),
    ...Array.from({ length: 16 }, (_, id) => `ball${id}ErrorPx`),
]);
const idPattern = /^[a-zA-Z0-9_.-]{1,128}$/;
const safeText = /^[a-zA-Z0-9_.:-]{1,160}$/;

function finiteInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}
function finiteNumber(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return Math.round(value * 10000) / 10000;
}
function identifier(value: unknown): string | undefined {
    return typeof value === 'string' && idPattern.test(value) ? value : undefined;
}
function text(value: unknown): string | undefined {
    return typeof value === 'string' && safeText.test(value) ? value : undefined;
}
function params(value: unknown): Record<string, unknown> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
        const raw = (value as Record<string, unknown>)[key];
        if (!paramKeys.has(key)) continue;
        if (typeof raw === 'boolean') clean[key] = raw;
        else if (typeof raw === 'number') {
            const number = finiteNumber(raw); if (number !== undefined) clean[key] = number;
        } else {
            const string = text(raw); if (string !== undefined) clean[key] = string;
        }
    }
    return Object.keys(clean).length ? clean : undefined;
}

/** Builds the only payload permitted to cross into the host log directory. */
export function serializeOperationLog(input: OperationLogInput, now: () => number = Date.now): string | undefined {
    if (!input || !events.has(input.event)) return undefined;
    const clientTimeMs = finiteInteger(now());
    if (clientTimeMs === undefined || clientTimeMs < 0) return undefined;
    const event: OperationLogEventV1 = { schema: 1, clientTimeMs, event: input.event };
    const roomId = identifier(input.roomId); if (roomId) event.roomId = roomId;
    const matchId = identifier(input.matchId); if (matchId) event.matchId = matchId;
    const operationId = identifier(input.operationId); if (operationId) event.operationId = operationId;
    const revision = finiteInteger(input.revision); if (revision !== undefined && revision >= 0) event.revision = revision;
    const turnId = finiteInteger(input.turnId); if (turnId !== undefined && turnId >= 0) event.turnId = turnId;
    const seat = finiteInteger(input.seat); if (seat !== undefined && seat >= -1 && seat <= 1) event.seat = seat;
    if (input.command && commands.has(input.command)) event.command = input.command;
    const result = text(input.result); if (result) event.result = result;
    const reason = text(input.reason); if (reason) event.reason = reason;
    const safeParams = params(input.params); if (safeParams) event.params = safeParams;
    const line = JSON.stringify(event);
    return new TextEncoder().encode(line).byteLength <= 4096 ? line : undefined;
}

/** Native delivery is best-effort and can never enter the game failure path. */
export const writeNativeOperationLog: OperationLogSink = input => {
    if (!sys.isNative) return;
    try {
        const line = serializeOperationLog(input);
        if (line) {
            if (['shot_prediction', 'trajectory_switch', 'prediction_defect', 'presentation_overflow'].includes(input.event)) console.info('[BilliardsPrediction] ' + line);
            callNativeHost('operationLog', '(Ljava/lang/String;)V', line);
        }
    } catch {}
};
