#!/usr/bin/env python3
import json, os, subprocess
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if os.environ.get('WATERMELON_REQUIRE_MYSQL')!='1' or not os.environ.get('WATERMELON_TEST_DSN_FILE'):raise SystemExit('owned MySQL and explicit private DSN required')
output=Path('/evidence/test-results.jsonl')
with output.open('w') as stream:r=subprocess.run(['go','test','-json','-race','-count=1','./internal/watermelon/...','./cmd/watermelon-dev-server'],cwd=root.parent/'server',stdout=stream)
events=[json.loads(s) for s in output.read_text().splitlines() if s.startswith('{')]
required={'TestDropUsesAdvanceCutoff','TestDropStillWaitsForBacklog','TestMySQLWebSocketLifecycle','TestCrashAndTimeoutRecoverFromCheckpoint','TestRosterPrivacyAndFailure','TestSingleNextRoundRestartAndSessions','TestDisconnectRecoveryAndMinimum','TestOnlineMembershipForHostAndNextRound','TestShortCredentialBoundaries','TestHeartbeatShortDisconnectPreservesSessionFence','TestExpiredHistoricalAttachCannotReviveMatch','TestHeartbeatLeaseExpiryCommitsTerminalState','TestHeartbeatExpiryCommitFailureRollsBack','TestPresentationWindowBoundsEightFullBoards','TestPresentationAtomicDropReplayAndNextRound','TestPresentationStepEventsAndMovingCheckpoint','TestPresentationCursorResetDeltaAndWindowGap','TestPresentationClientCannotUploadCheckpoint','TestPresentationVersionHandshakeFence','TestPresentationStateAgeAtSend'}
required.update({'TestComboPromptWorkerBoundaryAndRestart','TestComboPromptWorkerExactBoundaryMergeStartsNewWave','TestComboPromptPresentationPersistsEffectType','TestComboPromptPendingWaveClearedOnTerminal','TestComboPromptCommitFailureAndReplay'})
required.update({'TestPowerUpCommandShapes','TestPowerUpsAtomicReplayAndIdle','TestPowerUpsCatchupPrivacyAndVanishedTarget','TestPowerUpsExhaustionAndCommandCutoff','TestPowerUpWorkerCheckpointAndEvents','TestPowerUpWorkerExhaustionAndStrictAction','TestMySQLWebSocketLifecycle/powerup-actions'})
required.update({'TestV5WorkerHammerCancelAndRestart','TestV5StateRoundTripAndPrivateProjection','TestV5PresentationPreservesDeferredOperationID','TestV5PendingHammerTerminalRefundAtomic','TestV5ShakeProtectionOnlyNewAcceptedDropReleases'})
passed={e.get('Test') for e in events if e.get('Action')=='pass'}
if r.returncode or not required<=passed:raise SystemExit('test failure, skip or missing coverage: '+str(required-passed))
subprocess.run(['go','vet','-race','./internal/watermelon/...','./cmd/watermelon-dev-server'],cwd=root.parent/'server',check=True)
