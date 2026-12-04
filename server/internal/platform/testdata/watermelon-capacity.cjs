// Explicit owned-fixture capacity exercise. No SDK, physics, or authority-state mutation.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {AuthRenewalWindow} = require('./watermelon-auth-window.cjs');
const {monitorEventLoopDelay} = require('node:perf_hooks');
const {observeWebSocket} = require('./watermelon-wire.cjs');
const {transportFor} = require('./watermelon-transport.cjs');

// Adapt Node's HTTP transport at the same seam used by Cocos discovery.
class DiscoveryRequest {
  open(method, url) { this.method = method; this.url = url; this.headers = {}; }
  setRequestHeader(name, value) { this.headers[name] = value; }
  send(body) {
    const controller = this.controller = new AbortController();
    const timeout = setTimeout(() => {
      this.ontimeout?.();
      controller.abort();
    }, this.timeout);
    fetch(this.url, {method: this.method, body, headers: this.headers, signal: controller.signal})
      .then(async response => {
        this.status = response.status;
        this.responseText = await response.text();
        if (!controller.signal.aborted) this.onload?.();
      })
      .catch(() => { if (!controller.signal.aborted) this.onerror?.(); })
      .finally(() => clearTimeout(timeout));
  }
  abort() { this.controller?.abort(); this.onabort?.(); }
}


function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}
function distribution(values) {
  return { count: values.length, p50: quantile(values, .5), p95: quantile(values, .95),
    p99: quantile(values, .99), max: values.length ? values.reduce((a,b) => Math.max(a,b), -Infinity) : null };
}
function dropX(checkpoint, definitions, width = 584) {
  const radius = definitions[checkpoint.currentLevel].radius;
  const candidates = Array.from({length: 17}, (_, i) => radius + (width - 2 * radius) * i / 16);
  // Spread legal drops over the lowest available surface. This is an input
  // policy, not a predicted/seeded authority board or a modification of physics.
  return candidates.reduce((best, x) => landingSurface(checkpoint,definitions,x) < landingSurface(checkpoint,definitions,best) ? x : best, candidates[checkpoint.drops % candidates.length]);
}
function landingSurface(checkpoint,definitions,x) {
  const radius=definitions[checkpoint.currentLevel].radius;
  return checkpoint.fruits.reduce((top, fruit) => {
    const reach = radius + definitions[fruit.level].radius, dx = Math.abs(x - fruit.x);
    return dx < reach ? Math.max(top, fruit.y + Math.sqrt(reach * reach - dx * dx)) : top;
  }, radius);
}
function phaseFor(now, burstUntil, high) { return now < burstUntil ? 'simultaneous_shake' : high ? 'high_fruit' : 'accumulation'; }
function crowdedDrop(checkpoint,definitions,width=584,spawn=706) {
  return landingSurface(checkpoint,definitions,dropX(checkpoint,definitions,width))>spawn-2*definitions[checkpoint.currentLevel].radius;
}
function dropInterval(checkpoint,definitions) {
  return checkpoint.fruits.length>=40 || crowdedDrop(checkpoint,definitions) ? 90000 : 650;
}
function recoveryRemoval(checkpoint,definitions,width=584) {
  if(checkpoint.removeRemaining<=0 || checkpoint.pendingRemoval ||
    checkpoint.ticks<checkpoint.shakeUntilTick)return null;
  const escaped=checkpoint.fruits.find(f=>f.x<0||f.x>width);
  if(escaped)return escaped.id;
  if(!crowdedDrop(checkpoint,definitions,width))return null;
  return checkpoint.fruits.reduce((top,f)=>!top||f.y+definitions[f.level].radius>top.y+definitions[top.level].radius?f:top,null)?.id??null;
}
function coverageAccepted(coverage,waves,players,rooms,observerCounts,expectedWaves) {
  return coverage.fullRosterSampleRatio>=.95 && coverage.roomsWithHighFruit===rooms && coverage.highFruitPlayerSeconds>=60 &&
    expectedWaves>0 && waves.length===expectedWaves && waves.every(w=>w.submitted===players&&w.ack.count===players&&w.authorityShakeObservedPlayers===players) &&
    waves.some(w=>w.highFruitPlayers>=Math.ceil(players/2)) && observerCounts.every(n=>n>0);
}

const actionKinds = ['drop', 'shake', 'remove_fruit'];
const actionKey = (match, target, action) => JSON.stringify([match, target, action.actionSeq, action.tick, action.kind]);
const baselineKey = (match, target) => JSON.stringify([match, target]);

function watchRows(sentActions, cutoff) {
  return Array.from(sentActions.values()).filter(op => op.ackedMonoMs<=cutoff).flatMap(op => op.viewers.map(({viewer, subscriptionId}) => {
    const {roomId, matchId, target, actionSeq, tick, kind, phase, wave, operationId, sentAtMs, sentMonoMs} = op;
    const evidence = viewer.watchActions.get(op.key);
    const inWindow = sample => sample && sample.mono >= sentMonoMs && sample.mono <= cutoff;
    const received = inWindow(evidence?.received) ? evidence.received : null;
    const applied = received && inWindow(evidence?.applied) && evidence.applied.mono >= received.mono ? evidence.applied : null;
    const baseline = viewer.watchBaselines.get(baselineKey(matchId, target))?.find(item => inWindow(item) && item.sequence >= actionSeq);
    const status = !subscriptionId ? 'not_watching_at_send' : applied ? 'applied' : baseline ? 'baseline_covered' :
      received ? 'timed_out_before_apply' : 'timed_out_before_receive';
    return {roomId, matchId, target, watcher:viewer.uid, actionSeq, tick, kind, phase, wave, operationId, status,
      sentAtMs, sentMonoMs, receivedAtMs:received?.wall??null, receivedMonoMs:received?.mono??null,
      appliedAtMs:applied?.wall??null, appliedMonoMs:applied?.mono??null, baselineAtMs:baseline?.wall??null,
      baselineActionSeq:baseline?.sequence??null, followupMs:cutoff-sentMonoMs,
      sendToReceiveMs:received ? received.mono-sentMonoMs : null, receiveToApplyMs:applied ? applied.mono-received.mono : null,
      elapsedMs:applied ? applied.mono-sentMonoMs : null, recoveredSubscription:!!(subscriptionId && received && received.subscriptionId!==subscriptionId)};
  }));
}

function watchSummary(rows, observers) {
  const eligible = rows.filter(row => row.status!=='not_watching_at_send');
  const counts = values => ({
    expected:values.length, received:values.filter(row => row.receivedMonoMs!==null).length,
    applied:values.filter(row => row.status==='applied').length,
    baselineCovered:values.filter(row => row.status==='baseline_covered').length,
    timedOutBeforeReceive:values.filter(row => row.status==='timed_out_before_receive').length,
    timedOutBeforeApply:values.filter(row => row.status==='timed_out_before_apply').length,
  });
  return {...counts(eligible), notWatchingAtSend:rows.length-eligible.length,
    observedWatchers:new Set(eligible.filter(row => row.status==='applied').map(row => JSON.stringify([row.roomId,row.watcher]))).size,
    byObserver:observers.map(({roomId,watcher}) => {
      const matching = rows.filter(row => row.roomId===roomId && row.watcher===watcher);
      const watched = matching.filter(row => row.status!=='not_watching_at_send');
      return {roomId,watcher,...counts(watched),notWatchingAtSend:matching.length-watched.length};
    }),
    sendToReceive:distribution(eligible.map(row => row.sendToReceiveMs).filter(Number.isFinite)),
    receiveToApply:distribution(eligible.map(row => row.receiveToApplyMs).filter(Number.isFinite)),
    sendToApply:distribution(eligible.map(row => row.elapsedMs).filter(Number.isFinite))};
}

async function run(c, synchronize = async () => {}) {
  if (!Array.isArray(c.rooms) || !c.rooms.length || !Number.isFinite(c.durationMs) || c.durationMs < 1000 || c.durationMs > 1800000)
    throw Error('Invalid owned capacity input');
  const watchDrainMs = c.watchDrainMs ?? (c.durationMs >= 360000 ? 60000 : 8000);
  if (!Number.isSafeInteger(watchDrainMs) || watchDrainMs < 1000 || watchDrainMs > 60000) throw Error('Invalid watch drain');
  const {NetworkSession} = require(path.join(c.client, 'network/NetworkSession'));
  const {platformNetwork} = require(path.join(c.client, 'network/PlatformWire'));
  const {ClientBoard} = require(path.join(c.client, 'network/ClientBoard'));
  const {FRUITS} = require(path.join(c.client, 'core/config'));
  const NativeWebSocket=global.WebSocket;
  const transport=transportFor(process.env.WATERMELON_WS_TRANSPORT||'native',c.client,NativeWebSocket,require,process.env.WATERMELON_WS_COMPRESSION||'auto');
  const wire=observeWebSocket(transport.WebSocket,new Map(c.rooms.flatMap(r=>[...r.players,...r.spectators||[]]).map(p=>[p.id,p.uid])),undefined,
    {transport:transport.name,socketStats:true,decodedMessages:true});
  const originalXHR = global.XMLHttpRequest;
  global.WebSocket = wire.WebSocket;
  global.XMLHttpRequest = DiscoveryRequest;
  const sessions = [], players = [], observers = [], pending = new Map(), errors = {}, phases = {}, waves = [];
  const checkpointAcks = [], checkpointErrors = {}, sentActions = new Map();
  let unresolvedCheckpoints = 0;
  const commands = {drop: [], shake: [], remove_fruit: []}, stateAge = [], spectatorAge = [], arrivals = [], fruitSamples = [], rawAcks = [],rejections=[];
  let measuring = false, draining = false, phase = 'setup', began = 0, measurementEnded = null, burstUntil = 0, nextWave = 0, lastSample = 0, nextProgress = 0;
  let pump, fatal, wireBytesBefore = 0, resetCount = 0, sequenceGaps = 0, spectatorMessages = 0;
  let fullRosterSamples = 0, rosterSamples = 0, minPlaying = Infinity, maxHighBoards = 0;
  const perRoomHigh = new Map(), seenAcks = new Set(), authTransitions = {};
  const eventLoop = monitorEventLoopDelay({resolution:10});
  let clientCPUBefore;
  const emit = value => process.stderr.write(JSON.stringify(value) + '\n');
  const bump = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
  const observerID = observer => ({roomId:observer.room.id,watcher:observer.uid});
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 30000;
    while (!predicate()) {
      if (fatal) throw fatal;
      if (Date.now() > deadline) throw Error('Timed out: ' + label);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const make = (identity, room, observer) => {
    if(!Number.isSafeInteger(identity.refreshAfterMs)||identity.refreshAfterMs<=0)throw Error('Missing server refresh schedule');
    const profile = platformNetwork({hostContract: 2, environment: 'test', appId: c.appId || '10000001', mgId: '20000003',
      module: 'watermelon', endpoint: c.endpoint, roomId: room.id, sessionId: identity.id, token: identity.ticket,
      expectedUserId: identity.uid, clientId: identity.clientId, generation: 1});
    const storage = new Map();
    const s = new NetworkSession({platform: profile, server: c.endpoint.replace(/^ws/, 'http').replace('/v2/ws', ''),
      allowLoopbackHttp: true, userId: identity.uid, nickname: identity.uid},
      {getItem: k => storage.get(k) || null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k)});
    const rec = {s, room, observer, uid: identity.uid, lastSequence: null, match: '', lastArrival: 0, lastDrop: 0,
      highSamples: 0, messages: 0, lastShakeSeq: 0, shakeStarts: [], auth: new AuthRenewalWindow(), refreshAt: Date.now()+identity.refreshAfterMs,
      refreshStage:'not_due',refreshHTTPStatus:null};
    if (observer) {
      rec.watchActions = new Map();
      rec.watchBaselines = new Map();
    }
    rec.watchID = '';
    rec.checkpoint = null;
    rec.checkpointDueAt = 0;
    function discardCheckpoint() {
      if (rec.checkpoint?.measured) unresolvedCheckpoints++;
      rec.checkpoint = null;
      rec.checkpointDueAt = 0;
    }
    function newBoard() {
      rec.board = new ClientBoard(observer);
      if (observer) {
        const apply = rec.board.apply.bind(rec.board);
        rec.board.apply = (action, operationId) => {
          const applied = apply(action, operationId);
          if (applied && measuring && s.watch) {
            const key = actionKey(rec.board.matchId, s.watch.targetUserId, action);
            const record = rec.watchActions.get(key);
            if (record && !record.applied) record.applied = {wall:Date.now(),mono:performance.now()};
          }
          return applied;
        };
      }
      rec.board.onGap = () => { sequenceGaps++; s.sync(observer ? 'watch_replay_gap' : 'player_replay_gap'); };
      rec.board.onReset = () => {
        if (!measuring) return;
        resetCount++;
        const p = rec.watchFrame;
        if (observer && p?.board.state) {
          const key = baselineKey(p.matchId,p.targetUserId);
          if (!rec.watchBaselines.has(key)) rec.watchBaselines.set(key, []);
          rec.watchBaselines.get(key).push({wall:Date.now(),mono:performance.now(),sequence:p.board.includedActionSeq});
        }
      };
    }
    newBoard();
    s.onChange = () => {
      if (!s.ready && !(observer && s.retainingWatch)) {
        rec.board.requireBaseline();
        // A sent checkpoint may still be acknowledged after same-socket renewal.
        // Keep its measurement on the existing match until the next baseline.
        return;
      }
      const update = observer ? s.watch?.clientBoard : s.clientSelf;
      if (!update) return;
      if (observer && rec.watchID !== s.watch.subscriptionId || rec.board.matchId && rec.board.matchId !== update.matchId) {
        discardCheckpoint();
        newBoard();
      }
      if (observer) rec.watchID = s.watch.subscriptionId;
      if (update.reset && rec.board.awaitingBaseline && rec.checkpoint && update.board.stateSeq >= rec.checkpoint.value.stateSeq) {
        // A checkpoint watermark proves persistence without an observed ACK.
        discardCheckpoint();
      }
      rec.board.accept(update, observer ? undefined : s.pendingClientAction);
    };
    if (!observer) {
      s.prepareAction = (kind, args) => rec.board.describe(kind, args);
      s.onActionSubmitted = command => rec.board.submit(command);
      s.onCheckpointAck = seq => {
        const report = rec.checkpoint;
        if (!report || report.value.stateSeq !== seq) return;
        if (report.measured) checkpointAcks.push({
          uid: rec.uid, roomId: room.id, matchId: rec.board.matchId, stateSeq: seq,
          attempts: report.attempts, elapsedMs: performance.now() - report.firstSent,
        });
        rec.board.checkpointAcknowledged(seq);
        rec.checkpoint = null;
        rec.checkpointDueAt = report.lastSent + 1000;
      };
      s.onCheckpointRejected = code => {
        checkpointErrors[code] = (checkpointErrors[code] || 0) + 1;
        if (code === 'temporarily_unavailable') return;
        discardCheckpoint();
        rec.board.requireBaseline();
        s.sync('checkpoint_rejected');
      };
    }
    rec.advance = now => {
      if (s.ready || observer && s.retainingWatch) rec.board.advance();
      if (observer || !s.ready || s.busy || !rec.board.core || rec.board.status !== 'playing' ||
          rec.board.awaitingBaseline || !rec.board.hasAppliedActions) return;
      if (!rec.checkpoint) {
        if (rec.board.stateSeq && rec.board.core.phase !== 'over' && now < rec.checkpointDueAt) return;
        rec.checkpoint = {value: {stateSeq: rec.board.stateSeq + 1, includedActionSeq: rec.board.appliedSeq,
          tick: rec.board.core.ticks, state: rec.board.core.save()}, attempts: 0, lastSent: 0};
      }
      const report = rec.checkpoint;
      if (now - report.lastSent < 1000 || !s.reportCheckpoint(rec.board.matchId, report.value)) return;
      report.lastSent = now;
      if (++report.attempts === 1) {
        report.firstSent = performance.now();
        report.measured = measuring && !draining;
      }
    };
    const send = s.send.bind(s);
    s.send = (kind, data = {}) => {
      const cmd = data.command;
      if (measuring && !draining && kind === 'command' && cmd && actionKinds.includes(cmd.kind) && !pending.has(cmd.operationId) && !seenAcks.has(cmd.operationId)) {
        pending.set(cmd.operationId, {at: performance.now(),sentAtMs:Date.now(), kind: cmd.kind, phase, uid: rec.uid, wave:cmd.kind==='shake'?nextWave+1:null,
          activePlayers:players.filter(p=>p.s.ready&&p.board.status==='playing').length,fruits:rec.board.core?.fruits.length||0});
      }
      const result = send(kind, data);
      if (cmd && pending.has(cmd.operationId) && pending.get(cmd.operationId).firstAttemptSent===undefined) pending.get(cmd.operationId).firstAttemptSent=result;
      if (cmd && pending.has(cmd.operationId) && !sentActions.has(cmd.operationId)) {
        const wireAction = wire.commands.get(cmd.operationId);
        if (wireAction) {
          const viewers = room.observers.filter(viewer => viewer.intendedTarget===rec.uid).map(viewer => ({viewer,subscriptionId:
            (viewer.s.ready||viewer.s.retainingWatch) && viewer.s.watch?.targetUserId===rec.uid &&
            viewer.board.matchId===cmd.matchId && !viewer.board.awaitingBaseline ? viewer.s.watch.subscriptionId : null}));
          const {phase,wave} = pending.get(cmd.operationId);
          sentActions.set(cmd.operationId, {operationId:cmd.operationId, key:actionKey(cmd.matchId,rec.uid,cmd), roomId:room.id,
            matchId:cmd.matchId, target:rec.uid, actionSeq:cmd.actionSeq, tick:cmd.tick, kind:cmd.kind, phase,wave,viewers,
            sentAtMs:wireAction.firstSentAtMs,sentMonoMs:wireAction.firstSentMono});
          bump(room.traffic.wireSent,cmd.kind);
        }
      }
      if (kind === 'auth') rec.auth.sent(s.authRequestId);
      return result;
    };
    const receive = s.receive.bind(s);
    s.receive = m => {
      const frame = wire.decoded(s.socket,m);
      const p = m.payload;
      const watch = s.watch;
      const watchFrame = measuring && observer && frame && m.protocol===2 && m.hostContract===2 && (!m.roomId||m.roomId===room.id) &&
        m.type==='game_event' && p?.kind==='watch_board' && p.board && p.matchId===s.room?.matchId &&
        watch && p.subscriptionId===watch.subscriptionId && p.targetUserId===watch.targetUserId ? p : null;
      if (watchFrame) for (const action of p.board.actions || []) {
        const key = actionKey(p.matchId,p.targetUserId,action);
        if (!rec.watchActions.has(key)) rec.watchActions.set(key,{received:{...frame,subscriptionId:p.subscriptionId}});
      }
      if (m.type === 'authenticated') {rec.auth.authenticated(m.requestId);if(!rec.auth.active&&rec.auth.completed)rec.refreshStage='complete';}
      if (measuring) {
        if (m.type === 'ack' && pending.has(m.ack?.operationId)) {
          const op = pending.get(m.ack.operationId), elapsed = performance.now() - op.at;
          const transport=wire.commands.get(m.ack.operationId);
          const sent = sentActions.get(m.ack.operationId);
          if (sent && m.ack.actionSeq===sent.actionSeq && m.ack.matchId===sent.matchId && m.ack.roomId===sent.roomId) {
            sent.ackedMonoMs = frame?.mono ?? performance.now();
            bump(room.traffic.accepted,sent.kind);
          }
          commands[op.kind].push(elapsed); (phases[op.phase] ||= {drop: [], shake: [], remove_fruit: []})[op.kind].push(elapsed);
          rawAcks.push({operationId:m.ack.operationId,requestId:m.requestId,elapsedMs: elapsed, kind: op.kind, phase: op.phase, wave:op.wave, uid:op.uid,
            activePlayers:op.activePlayers,fruits:op.fruits,sentAtMs:op.sentAtMs,
            firstAttemptSent:op.firstAttemptSent,
            wireFirstSentAtMs:transport?.firstSentAtMs,wireLastSentAtMs:transport?.lastSentAtMs,wireReceivedAtMs:transport?.receivedAtMs,
            wireElapsedMs:transport?.elapsedMs,deliveryDelayMs:transport?.receivedMono===undefined?null:performance.now()-transport.receivedMono,
            attempts:transport?.attempts,socketId:transport?.socketId,ackSocketId:transport?.ackSocketId,
            serverTimeMs:Number.isFinite(m.serverTimeMs)?m.serverTimeMs:null,receivedAtMs: Date.now()});
          pending.delete(m.ack.operationId); seenAcks.add(m.ack.operationId);
        }
        if (m.type === 'error') {
          const target = rec.auth.expected(m,Date.now()) ? authTransitions : errors;
          target[m.code || 'unknown'] = (target[m.code || 'unknown'] || 0) + 1;
          if(pending.has(m.requestId)&&!['temporarily_unavailable','worker_busy','worker_unavailable','recovering','needs_auth','unauthenticated','ticket_expired','credential_expired'].includes(m.code)) {
            const op=pending.get(m.requestId);
            rejections.push({kind:op.kind,phase:op.phase,code:m.code,elapsedMs:performance.now()-op.at,receivedAtMs:Date.now()});
            pending.delete(m.requestId);seenAcks.add(m.requestId);
          }
        }
      }
      let result;
      rec.watchFrame = watchFrame;
      try { result = receive(m); } finally { rec.watchFrame = null; }
      if (measuring && m.type === 'game_event') {
        const packet = m.payload, board = packet?.board;
        if (board && (packet.kind === 'self_board' || packet.kind === 'watch_board')) {
          const now = performance.now(), changed = rec.match !== packet.matchId;
          if (changed) { rec.lastSequence = null; rec.lastShakeSeq = 0; }
          const sequence = board.actionSeq + ':' + board.stateSeq;
          if (observer) {
            if (rec.lastArrival && !changed && sequence !== rec.lastSequence) arrivals.push(now - rec.lastArrival);
            if (changed || sequence !== rec.lastSequence) rec.lastArrival = now;
            const tick = rec.board.core?.ticks;
            if (board.status === 'playing' && Number.isFinite(tick) && board.startedAt && Number.isFinite(m.serverTimeMs))
              spectatorAge.push(Math.max(0, m.serverTimeMs - board.startedAt - tick * 1000 / 60));
            spectatorMessages++;
          } else {
            if (board.status === 'playing' && Number.isFinite(board.committedTick) && board.startedAt && Number.isFinite(m.serverTimeMs))
              stateAge.push(Math.max(0, m.serverTimeMs - board.startedAt - board.committedTick * 1000 / 60));
            for (const action of board.actions || []) if (action.kind === 'shake' && action.actionSeq > rec.lastShakeSeq) {
              rec.lastShakeSeq = action.actionSeq;
              rec.shakeStarts.push(Date.now());
            }
          }
          rec.match = packet.matchId;
          rec.lastSequence = sequence;
          rec.messages++;
        }
      }
      return result;
    };
    sessions.push(rec); (observer ? observers : players).push(rec); return rec;
  };
  const command = async (rec, kind, args = {}) => {
    if (!rec.s.command(kind, args)) throw Error('Command refused: ' + kind);
    await wait(() => !rec.s.busy, kind);
    if (rec.s.error) throw Error('Command rejected: ' + kind);
  };
  const readyRoom = async (room, next) => {
    room.transitioning = true;
    try {
      if (next) await command(room.players[0], 'next_round');
      for (const p of room.players) await command(p, 'ready', {ready: true});
      await wait(() => room.players[0].s.room?.players.every(p => p.ready), 'ready projection');
      await command(room.players[0], 'start');
      await wait(() => room.players.every(p => p.board.ready), 'playing baselines');
      for (let i = 0; i < room.observers.length; i++) room.observers[i].s.watchPlayer(room.players[i % room.players.length].uid);
    } finally {room.transitioning = false;}
  };
  const checkpointSummary = () => ({
    checkpointAck: distribution(checkpointAcks.map(sample => sample.elapsedMs)),
    unresolvedCheckpoints: unresolvedCheckpoints + players.filter(p => p.checkpoint?.measured).length,
    checkpointErrors,
  });
  const offer = (player,kind,args) => {
    bump(player.room.traffic.attempted,kind);
    const queued = player.s.command(kind,args);
    if (queued) bump(player.room.traffic.queued,kind);
    return queued;
  };
  const trafficSummary = () => c.rooms.filter(input => input.runtime).map(input => ({roomId:input.id,...input.runtime.traffic,
    plannedShakeSlots:input.players.length*(c.waveAtMs||[90000,180000,300000]).length}));
  function refresh(now) {
    for (const p of sessions) if (now >= p.refreshAt && !p.renewing) {
      p.auth.begin(now);p.refreshStage='http_request';
      p.renewing = (async () => {
        const response=await fetch(c.endpoint.replace(/^ws/,'http').replace('/v2/ws','/v2/sdk/session/refresh'),{
          method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+p.s.config.platform.token},
          body:JSON.stringify({session_id:p.s.config.platform.sessionId}),signal:AbortSignal.timeout(30000)});
        p.refreshHTTPStatus=response.status;
        const reply=await response.json();
        if(!response.ok||reply.ret_code!==0||!reply.data?.ticket)throw Error('SDK refresh failed');
        p.refreshStage='websocket_auth';p.s.updateTicket(reply.data.ticket);
        if(!Number.isSafeInteger(reply.data.refresh_after_ms)||reply.data.refresh_after_ms<=0)throw Error('Invalid server refresh schedule');
        p.refreshAt=Date.now()+reply.data.refresh_after_ms;
      })().catch(e=>{p.refreshStage='failed';fatal=e;}).finally(()=>{p.renewing=null;});
    }
  }
  function saveEvidence(watch) {
    if (!c.evidenceDir) return;
    fs.mkdirSync(c.evidenceDir, {recursive: true});
    for (const [name, data] of [['raw-acks.json', rawAcks], ['raw-checkpoint-acks.json', checkpointAcks],
      ['raw-watch-actions.json',watch], ['raw-watch-playback.json',watch.filter(row => row.status==='applied')], ['wire-trace.json', wire.report()]])
      fs.writeFileSync(path.join(c.evidenceDir, name), JSON.stringify(data));
  }
  try {
    pump = setInterval(() => {try {for (const p of sessions) {p.advance(Date.now());p.auth.check(Date.now());}} catch(e) {fatal = e;}}, 20);
    for (const input of c.rooms) {
      const room = {id: input.id, players: [], observers: [], transitioning: false, lastOfferedSlot:-1,
        traffic:{plannedDropSlots:0, dropSlotsByState:{}, attempted:{}, queued:{}, wireSent:{}, accepted:{}}};
      input.runtime = room;
      for (const identity of input.players) room.players.push(make(identity, room, false));
      await wait(() => room.players.every(p => p.s.ready && p.s.room), 'player authentication');
      for (const p of room.players.slice(1)) await command(p, 'join');
      await readyRoom(room, false);
      for (const identity of input.spectators || []) {
        const observer = make(identity, room, true);room.observers.push(observer);
        observer.intendedTarget = room.players[(room.observers.length - 1) % room.players.length].uid;
        await wait(() => observer.s.ready && observer.s.room, 'spectator authentication');
        if (!observer.s.watchPlayer(observer.intendedTarget)) throw Error('Spectator subscription refused');
        await wait(() => observer.s.watch?.clientBoard, 'spectator first board');
      }
    }
    if (c.spectators !== undefined && observers.length !== c.spectators) throw Error('Spectator roster mismatch');
    await synchronize('start');
    measuring = true; began = Date.now(); nextProgress = began;clientCPUBefore=process.cpuUsage();wireBytesBefore=wire.bytes;eventLoop.enable();
    const waveAt = c.waveAtMs || [90000, 180000, 300000];
    while (Date.now() - began < c.durationMs) {
      if (fatal) throw fatal;
      const now = Date.now(), active = players.filter(p => p.s.ready && p.board.ready);
      refresh(now);
      const high = active.filter(p => p.board.core.fruits.length >= 40);
      phase = phaseFor(now, burstUntil, high.length >= Math.ceil(players.length / 2));
      if (now - lastSample >= 1000) {
        rosterSamples++; minPlaying = Math.min(minPlaying, active.length); if (active.length === players.length) fullRosterSamples++;
        maxHighBoards = Math.max(maxHighBoards, high.length);
        for (const p of active) {const n = p.board.core.fruits.length;fruitSamples.push(n);if(n >= 40){p.highSamples++;perRoomHigh.set(p.room.id,(perRoomHigh.get(p.room.id)||0)+1);}}
        lastSample = now;
      }
      if (nextWave < waveAt.length && now - began >= waveAt[nextWave]) {
        const eligible = active.filter(p => !p.s.busy && p.board.core.fruits.length && p.board.core.shakeRemaining > 0 &&
          p.board.core.ticks >= p.board.core.shakeUntilTick && !p.room.transitioning);
        if (eligible.length === players.length || now - began > waveAt[nextWave] + 20000) {
          await synchronize('shake-' + (nextWave + 1));
          const sentAtMs = Date.now();
          phase = 'simultaneous_shake';burstUntil = sentAtMs + 5000;
          const started = performance.now(), submitted = [];
          for (const p of eligible) if(offer(p,'shake')) submitted.push(p);
          const wave = {index: nextWave + 1, atMs: sentAtMs, activePlayers: active.length, submitted: submitted.length,
            highFruitPlayers: submitted.filter(p => p.board.core.fruits.length >= 40).length, submissionSpanMs: performance.now() - started};
          waves.push(wave); emit({event: 'shake_wave', ...wave});nextWave++;
        }
      }
      for (const input of c.rooms) {
        const room = input.runtime;
        const waveHold = now < burstUntil || nextWave < waveAt.length && now-began>=waveAt[nextWave];
        const slot = Math.floor((now-began)/650);
        if (slot>room.lastOfferedSlot) {
          const missed = (slot-room.lastOfferedSlot-1)*room.players.length;
          room.traffic.plannedDropSlots += missed+room.players.length;
          if (missed) room.traffic.dropSlotsByState.missed = (room.traffic.dropSlotsByState.missed || 0) + missed;
          for (const p of room.players) {
            const state = room.transitioning ? 'transitioning' : waveHold ? 'shake_window' : p.s.busy ? 'busy' :
              !p.board.ready || !p.board.core?.canDrop ? 'board_unavailable' : 'board_ready';
            bump(room.traffic.dropSlotsByState,state);
          }
          room.lastOfferedSlot = slot;
        }
        if(room.transitioning)continue;
        if(room.players.every(p => p.s.room?.phase === 'finished' && !p.s.busy)) {
          room.task = readyRoom(room,true).catch(e => {fatal=e;}); continue;
        }
        // Drain existing commands before a coordinated wave instead of
        // continually adding drops while waiting for all 32 clients to be idle.
        if(waveHold)continue;
        for(const p of room.players) {
          const core = p.board.core;
          if (p.s.busy || !p.board.ready || !core?.canDrop) continue;
          if(now-p.lastDrop < 650)continue;
          const interval=dropInterval(core,FRUITS);
          if(now-p.lastDrop < interval)continue;
          // A fruit count alone does not describe a tall pile near the rim.
          // Use the ordinary limited-use hammer before another legal drop;
          // never alter the authoritative board or extend its idle deadline.
          const removeID=recoveryRemoval(core,FRUITS);
          if(removeID!==null){offer(p,'remove_fruit',{fruitId:removeID});continue;}
          if(offer(p,'drop',{x:dropX(core,FRUITS)}))p.lastDrop=now;
        }
      }
      if(now >= nextProgress){emit({event:'capacity_progress',atMs:now,elapsedMs:now-began,players:players.length,playing:active.length,spectators:observers.length,
        liveObservers:observers.filter(p=>p.s.ready&&p.s.watch?.clientBoard).length,highFruitBoards:high.length,maxFruitCount:active.reduce((m,p)=>Math.max(m,p.board.core.fruits.length),0),pending:pending.size,errors,
        transportConnections:wire.connectionStats(),
        playerStates:players.map(p=>({uid:p.uid,ready:p.s.ready,status:p.board.status,reason:p.board.reason,
          busy:p.s.busy,pendingStage:p.s.pendingDropStage,fruits:p.board.core?.fruits.length,ticks:p.board.core?.ticks}))});nextProgress=now+10000;}
      await new Promise(resolve => setTimeout(resolve,20));
    }
    draining = true;
    measurementEnded = Date.now();
    const clientCPU=process.cpuUsage(clientCPUBefore);
    eventLoop.disable();
    const drainDeadline = performance.now()+watchDrainMs;
    // Keep the production session's heartbeat/retry timer and advance pump
    // alive. Fresh checkpoints let watchers reach the final measured actions.
    while (performance.now()<drainDeadline) {
      if (fatal) throw fatal;
      refresh(Date.now());
      await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0,drainDeadline-performance.now()))));
    }
    if (fatal) throw fatal;
    const watch = watchRows(sentActions,drainDeadline);
    const watchMeasurement = watchSummary(watch,observers.map(observerID));
    const total = [...commands.drop,...commands.shake,...commands.remove_fruit];
    const coverage={highFruitThreshold:40,maxSimultaneousHighFruitBoards:maxHighBoards,roomsWithHighFruit:perRoomHigh.size,
      highFruitPlayerSeconds:players.reduce((n,p)=>n+p.highSamples,0),fullRosterSampleRatio:rosterSamples?fullRosterSamples/rosterSamples:0,
      minPlayingPlayers:minPlaying,simultaneous32PlayerWaves:waves.filter(w=>w.submitted===32).length};
    for(const wave of waves) {
      wave.ack=distribution(rawAcks.filter(a=>a.wave===wave.index).map(a=>a.elapsedMs));
      wave.authorityShakeObservedPlayers=players.filter(p=>p.shakeStarts.some(t=>t>=wave.atMs&&t<wave.atMs+30000)).length;
    }
    const report={schema:2,kind:'watermelon-owned-spectator-capacity',startedAtMs:began,measurementEndedAtMs:measurementEnded,
      endedAtMs:Date.now(),durationMs:measurementEnded-began,watchDrainMs,watchedActions:watchMeasurement.sendToApply,watchMeasurement,
      roomTraffic:trafficSummary(),unconfirmedActions:Array.from(sentActions.values()).filter(op => !(op.ackedMonoMs<=drainDeadline)).length,
      compressedConnections:new Set(wire.connectionStats().filter(peer => peer.uid && peer.compression).map(peer => peer.uid)).size,
      players:players.length,rooms:c.rooms.length,spectators:observers.length,simulation:'V4',commands:distribution(total),...checkpointSummary(),drop:distribution(commands.drop),shake:distribution(commands.shake),remove:distribution(commands.remove_fruit),
      fullRosterCommands:distribution(rawAcks.filter(a=>a.activePlayers===players.length).map(a=>a.elapsedMs)),
      highFruitCommands:distribution(rawAcks.filter(a=>a.fruits>=40).map(a=>a.elapsedMs)),
      phases:Object.fromEntries(Object.entries(phases).map(([k,v])=>[k,{drop:distribution(v.drop),shake:distribution(v.shake),remove:distribution(v.remove_fruit)}])),
      effectiveStateAgeMs:distribution(stateAge),spectatorAuthorityAgeMs:distribution(spectatorAge),spectatorArrivalMs:distribution(arrivals),
      spectatorMessages,receivedBytes:wire.bytes-wireBytesBefore,resetCount,sequenceGaps,errors,authTransitions,rejections,
      renewalAttempts:sessions.reduce((n,p)=>n+p.auth.attempts,0),renewalAuthenticated:sessions.reduce((n,p)=>n+p.auth.completed,0),
      renewalPolicy:'server_refresh_after_ms',
      fruitCount:distribution(fruitSamples),unresolvedCommands:pending.size,waves,coverage,
      loadClient:{transport:transport.name,transportVersion:transport.version,compressionPolicy:transport.compression,cpuSeconds:(clientCPU.user+clientCPU.system)/1e6,maxRSSKiB:process.resourceUsage().maxRSS,
        eventLoopP95Ms:eventLoop.percentile(95)/1e6,eventLoopP99Ms:eventLoop.percentile(99)/1e6,eventLoopMaxMs:eventLoop.max/1e6},
      transport:{ack:distribution(rawAcks.map(a=>a.wireElapsedMs).filter(Number.isFinite)),deliveryDelayMs:distribution(rawAcks.map(a=>a.deliveryDelayMs).filter(Number.isFinite)),
        allAcksCorrelated:rawAcks.every(a=>Number.isFinite(a.wireElapsedMs)),truncated:wire.report().truncated},
      observerMessageCounts:observers.map(p=>p.messages),scope:(c.scope??'')+' Action ACK and checkpoint_ack measure first send to matching receipt. Watch samples use one process monotonic clock from successful wire send to matching message and board apply. Watch age based on server clock is an estimate.'};
    report.latencyTargetsPassed=total.length>0&&report.commands.p95<=200&&report.commands.p99<=500&&Object.keys(errors).length===0&&
      pending.size===0&&report.unresolvedCheckpoints===0&&sessions.every(p => !p.auth.active&&!p.renewing);
    report.coveragePassed=coverageAccepted(coverage,waves,players.length,c.rooms.length,observers.map(p=>p.messages),waveAt.length);
    saveEvidence(watch);
    console.log(JSON.stringify(report));return report;
  } catch(e) {
    const watch = watchRows(sentActions,performance.now());
    saveEvidence(watch);
    for(const wave of waves){wave.ack=distribution(rawAcks.filter(a=>a.wave===wave.index).map(a=>a.elapsedMs));
      wave.authorityShakeObservedPlayers=players.filter(p=>p.shakeStarts.some(t=>t>=wave.atMs&&t<wave.atMs+30000)).length;}
    console.log(JSON.stringify({kind:'watermelon-owned-spectator-capacity-failed',failure:e.message,startedAtMs:began,endedAtMs:Date.now(),
      watchMeasurement:watchSummary(watch,observers.map(observerID)), roomTraffic:trafficSummary(),
      players:players.length,spectators:observers.length,commands:distribution([...commands.drop,...commands.shake,...commands.remove_fruit]),...checkpointSummary(),
      drop:distribution(commands.drop),shake:distribution(commands.shake),remove:distribution(commands.remove_fruit),fruitCount:distribution(fruitSamples),
      effectiveStateAgeMs:distribution(stateAge),spectatorArrivalMs:distribution(arrivals),spectatorMessages,receivedBytes:wire.bytes-wireBytesBefore,
      errors,authTransitions,rejections,unresolvedCommands:pending.size,waves,coveragePassed:false,latencyTargetsPassed:false,
      unresolved:Array.from(pending,([operationId,op])=>{const p=players.find(p=>p.uid===op.uid);return {operationId,...op,wire:wire.commands.get(operationId),connections:wire.connectionStats().filter(c=>c.uid===op.uid),ready:p?.s.ready,busy:p?.s.busy,pendingStage:p?.s.pendingDropStage,sessionPendingId:p?.s.pending?.operationId,status:p?.board.status,reason:p?.board.reason};}),
      transport:{ack:distribution(rawAcks.map(a=>a.wireElapsedMs).filter(Number.isFinite)),deliveryDelayMs:distribution(rawAcks.map(a=>a.deliveryDelayMs).filter(Number.isFinite)),allAcksCorrelated:rawAcks.every(a=>Number.isFinite(a.wireElapsedMs))},
      renewalPolicy:'server_refresh_after_ms',renewalAttempts:sessions.reduce((n,p)=>n+p.auth.attempts,0),
      renewalAuthenticated:sessions.reduce((n,p)=>n+p.auth.completed,0),
      renewalDiagnostics:sessions.filter(p=>p.auth.active).map(p=>({uid:p.uid,observer:p.observer,ready:p.s.ready,stage:p.refreshStage,
        httpStatus:p.refreshHTTPStatus,elapsedMs:Date.now()-p.auth.started,authRequestId:p.auth.requestId})),
      loadClient:measuring?{transport:transport.name,transportVersion:transport.version,compressionPolicy:transport.compression,eventLoopP99Ms:eventLoop.percentile(99)/1e6,eventLoopMaxMs:eventLoop.max/1e6,maxRSSKiB:process.resourceUsage().maxRSS}:null}));
    throw e;
  } finally {clearInterval(pump);eventLoop.disable();for(const p of sessions)p.s.dispose();wire.dispose();global.WebSocket=NativeWebSocket;global.XMLHttpRequest=originalXHR;}
}
module.exports={quantile,distribution,dropX,phaseFor,coverageAccepted,dropInterval,recoveryRemoval,watchRows,watchSummary,run};
if(require.main===module){let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>input+=v);process.stdin.on('end',()=>run(JSON.parse(input)).catch(e=>{console.error('Owned capacity failed:',e.message);process.exitCode=1;}));}
