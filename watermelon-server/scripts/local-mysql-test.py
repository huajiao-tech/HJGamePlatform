#!/usr/bin/env python3
"""Own a disposable MySQL process/data directory and random TCP port; never touch a running DB."""
import argparse, json, os, secrets, shutil, socket, subprocess, tempfile, time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--mysql-bin',type=Path,required=True);p.add_argument('--serve',action='store_true');p.add_argument('--load-duration');p.add_argument('--players',type=int,default=20);p.add_argument('--room-size',type=int,default=2);p.add_argument('--profile-dir',type=Path);p.add_argument('--replay-binary',type=Path);p.add_argument('--replay-worker',type=Path);a=p.parse_args()
root=Path(__file__).resolve().parents[1];work=root/'work';work.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(prefix='mysql-',dir=work) as tmp, tempfile.TemporaryDirectory(prefix='wm-socket-',dir='/tmp') as sockdir:
 d=Path(tmp);data=d/'data';sock=Path(sockdir)/'mysql.sock';log=d/'mysql.log'
 runtime=d/'runtime'
 if not a.serve:
  subprocess.run(['python3',str(root/'scripts/build-runtime.py'),'--output',str(runtime)],check=True)
  subprocess.run([os.environ.get('WATERMELON_NODE','node'),str(root.parent/'cocos-watermelon/node_modules/typescript/bin/tsc'),'-p',str(root.parent/'cocos-watermelon/tsconfig.platform-client.json'),'--outDir',str(d/'client')],check=True)
  if os.environ.get('WATERMELON_WS_TRANSPORT')=='ws':
   transport=root.parent/'scripts/load/watermelon-client/node_modules/ws'
   if not transport.is_dir():raise RuntimeError('Install the locked scripts/load/watermelon-client test dependencies first')
   shutil.copytree(transport,d/'client/node_modules/ws')
 subprocess.run([str(a.mysql_bin/'mysqld'),'--no-defaults','--initialize-insecure',f'--datadir={data}'],stdout=subprocess.DEVNULL,stderr=log.open('w'),check=True)
 with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
 proc=subprocess.Popen([str(a.mysql_bin/'mysqld'),'--no-defaults',f'--datadir={data}',f'--socket={sock}',f'--port={port}','--bind-address=127.0.0.1','--mysqlx=0',f'--pid-file={d}/mysql.pid'],stdout=subprocess.DEVNULL,stderr=log.open('a'))
 try:
  for _ in range(100):
   if proc.poll() is not None:raise RuntimeError('Owned MySQL failed; see '+str(log))
   if subprocess.run([str(a.mysql_bin/'mysqladmin'),'--no-defaults',f'--socket={sock}','-uroot','ping'],capture_output=True).returncode==0:break
   time.sleep(.1)
  else:raise RuntimeError('MySQL startup timeout')
  name='watermelon_test_'+secrets.token_hex(6);dsnfile=d/'dsn';dsnfile.write_text(f'root@tcp(127.0.0.1:{port})/{name}');dsnfile.chmod(0o600)
  subprocess.run([str(a.mysql_bin/'mysql'),'--no-defaults',f'--socket={sock}','-uroot','-e','CREATE DATABASE '+name],check=True)
  control='game_control_test_'+secrets.token_hex(6);subprocess.run([str(a.mysql_bin/'mysql'),'--no-defaults',f'--socket={sock}','-uroot','-e','CREATE DATABASE '+control],check=True)
  control_dsn=d/'control-dsn';control_dsn.write_text(f'root@tcp(127.0.0.1:{port})/{control}');control_dsn.chmod(0o600)
  env=dict(os.environ,WATERMELON_TEST_CLIENT=str(d/'client'),GAME_CONTROL_TEST_DSN_FILE=str(control_dsn),WATERMELON_TEST_DSN_FILE=str(dsnfile),WATERMELON_REQUIRE_MYSQL='1',WATERMELON_TEST_WORKER=str(runtime/'worker.cjs'))
  if a.replay_binary:
   if a.replay_worker:env['WATERMELON_TEST_WORKER']=str(a.replay_worker.resolve())
   subprocess.run([str(a.replay_binary.resolve()),'-test.run='+os.environ.get('WATERMELON_REPLAY_TEST','^TestMySQLAuthorityReplay$'),'-test.v','-test.timeout=20m'],cwd=root.parent/'server',env=env,check=True)
  elif a.load_duration:
   profiling=[]
   if a.profile_dir:
    profile_dir=a.profile_dir.resolve();profile_dir.mkdir(parents=True,exist_ok=True)
    env['WATERMELON_TEST_CPU_PROFILE_DIR']=str(profile_dir)
    profiling=['-cpuprofile',str(profile_dir/'go.cpu'),'-o',str(profile_dir/'platform.test')]
   env.update(WATERMELON_LOAD_DURATION=a.load_duration,WATERMELON_LOAD_PLAYERS=str(a.players),WATERMELON_LOAD_ROOM_SIZE=str(a.room_size),WATERMELON_LOAD_REPORT=os.environ.get('WATERMELON_LOAD_REPORT',str(work/'capacity.json')))
   subprocess.run(['go','test',*profiling,'-tags=watermelon_load','-count=1','-timeout=125m','-run','^TestWatermelonV2Capacity$','-v','./internal/platform'],cwd=root.parent/'server',env=env,check=True)
  elif a.serve:
   config=d/'config.json';subprocess.run(['python3',str(root/'scripts/dev-config.py'),'--dsn-file',str(dsnfile),'--output',str(config)],check=True)
   subprocess.run(['go','run','./cmd/watermelon-dev-server','-config',str(config),'-bootstrap'],cwd=root.parent/'server',env=env,check=True)
  else:
   result=work/'test-results.jsonl'
   with result.open('w') as output:check=subprocess.run(['go','test','-json','-race','-count=1','./internal/watermelon/...','./cmd/watermelon-dev-server'],cwd=root.parent/'server',env=env,stdout=output)
   events=[json.loads(line) for line in result.read_text().splitlines() if line.startswith('{')]
   required={'TestDropUsesAdvanceCutoff','TestDropStillWaitsForBacklog','TestMySQLWebSocketLifecycle','TestCrashAndTimeoutRecoverFromCheckpoint','TestRosterPrivacyAndFailure','TestSingleNextRoundRestartAndSessions','TestDisconnectRecoveryAndMinimum','TestOnlineMembershipForHostAndNextRound','TestShortCredentialBoundaries','TestHeartbeatShortDisconnectPreservesSessionFence','TestExpiredHistoricalAttachCannotReviveMatch','TestHeartbeatLeaseExpiryCommitsTerminalState','TestHeartbeatExpiryCommitFailureRollsBack','TestPresentationWindowBoundsEightFullBoards','TestPresentationAtomicDropReplayAndNextRound','TestPresentationStepEventsAndMovingCheckpoint','TestPresentationCursorResetDeltaAndWindowGap','TestPresentationClientCannotUploadCheckpoint','TestPresentationVersionHandshakeFence','TestPresentationStateAgeAtSend'}
   required.update({'TestComboPromptWorkerBoundaryAndRestart','TestComboPromptWorkerExactBoundaryMergeStartsNewWave','TestComboPromptPresentationPersistsEffectType','TestComboPromptPendingWaveClearedOnTerminal','TestComboPromptCommitFailureAndReplay'})
   required.update({'TestPowerUpCommandShapes','TestPowerUpsAtomicReplayAndIdle','TestPowerUpsCatchupPrivacyAndVanishedTarget','TestPowerUpsExhaustionAndCommandCutoff','TestPowerUpWorkerCheckpointAndEvents','TestPowerUpWorkerExhaustionAndStrictAction','TestMySQLWebSocketLifecycle/powerup-actions','TestMySQLWebSocketLifecycle/business-primary-key-migration','TestMySQLWebSocketLifecycle/incremental-frame-storage'})
   required.update({'TestCatchupSlicesPreserveWholeCheckpointEventsAndFrames','TestLongCatchupReturnsSlotBeforeWholeBoardCompletes'})
   required.update({'TestV5WorkerHammerCancelAndRestart','TestV5StateRoundTripAndPrivateProjection','TestV5PresentationPreservesDeferredOperationID','TestV5PendingHammerTerminalRefundAtomic','TestV5ShakeProtectionOnlyNewAcceptedDropReleases'})
   passed={e.get('Test') for e in events if e.get('Action')=='pass'}
   if check.returncode or not required<=passed:raise RuntimeError('Test failure or missing/skipped required tests: '+str(required-passed)+'; see '+str(result))
   subprocess.run(['go','vet','-race','./internal/watermelon/...','./cmd/watermelon-dev-server'],cwd=root.parent/'server',env=env,check=True)
   subprocess.run(['go','test','-race','-count=1','-run',os.environ.get('GAME_CONTROL_TEST_RUN','^TestControlSQL(Watermelon|ReservedIDs)'),'./internal/platform'],cwd=root.parent/'server',env=env,check=True)
   print('MySQL integration, race, complete vet and required-test integrity passed:',result)
 except BaseException:
  if log.exists():shutil.copyfile(log,work/'mysql-failure.log')
  raise
 finally:
  proc.terminate()
  try:proc.wait(timeout=15)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
