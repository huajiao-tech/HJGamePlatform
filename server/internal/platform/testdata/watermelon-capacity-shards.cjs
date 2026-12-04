'use strict';

const {fork} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {coverageAccepted, distribution, watchSummary, run} = require('./watermelon-capacity.cjs');

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const sum = values => values.reduce((total, value) => total + value, 0);

async function coordinator(input) {
  const roomCount = input.rooms?.length;
  const smoke = roomCount===1 && input.spectators===5;
  const capacity = roomCount===4 && [20,40].includes(input.spectators);
  if ((!smoke&&!capacity) || !input.evidenceDir || input.rooms.some(room => room.players?.length!==8 ||
      room.spectators?.length!==input.spectators/roomCount)) throw Error('Invalid capacity roster');
  const players = roomCount*8;
  const expectedWaves = (input.waveAtMs||[90000,180000,300000]).length;
  const kids = [], barriers = new Map();
  let results;
  try {
    results = await Promise.all(input.rooms.map((room, i) => new Promise((resolve, reject) => {
      const out = path.join(input.evidenceDir, 'room-' + i);
      fs.mkdirSync(out, {recursive:true});
      const child = fork(__filename, ['room'], {stdio:['pipe', 'pipe', 'pipe', 'ipc']});
      kids.push(child);
      const progress = fs.createWriteStream(path.join(out, 'progress.jsonl'));
      child.stderr.pipe(progress);
      let report = '';
      child.stdout.setEncoding('utf8').on('data', text => { report += text; });
      child.on('message', step => {
        if (step === 'start') {
          process.stderr.write(JSON.stringify({event:'capacity_room_ready', room:i})+'\n');
        }
        if (!barriers.has(step)) barriers.set(step, new Set());
        const waiting = barriers.get(step);
        waiting.add(child);
        if (waiting.size === input.rooms.length) {
          process.stderr.write(JSON.stringify({event:'capacity_barrier', step, atMs:Date.now()})+'\n');
          for (const peer of waiting) peer.send(step);
        }
      });
      child.on('error', reject);
      child.on('close', code => {
        if (report) fs.writeFileSync(path.join(out, 'report.json'), report);
        if (code !== 0) return reject(Error('Capacity room '+i+' failed; see its evidence'));
        try { resolve({out, ...JSON.parse(report)}); } catch (error) { reject(error); }
      });
      child.stdin.end(JSON.stringify({...input, rooms:[room], spectators:room.spectators.length, evidenceDir:out}));
    })));
  } finally {
    for (const child of kids) if (child.exitCode === null) child.kill();
  }

  function records(name) {
    const values = results.flatMap(room => read(path.join(room.out, name)));
    write(path.join(input.evidenceDir, name), values);
    return values;
  }
  const actions = records('raw-acks.json'), checkpoints = records('raw-checkpoint-acks.json');
  const watch = records('raw-watch-actions.json');
  records('raw-watch-playback.json');
  const observerMessageCounts = results.flatMap(room => room.observerMessageCounts);
  const waves = Array.from({length:expectedWaves},(_,i)=>i+1).map(index => {
    const item = results.map(room => room.waves.find(wave => wave.index === index)).filter(Boolean);
    const started = item.map(wave => wave.atMs);
    return {index, roomCount:item.length, submitted:sum(item.map(wave => wave.submitted)),
      authorityShakeObservedPlayers:sum(item.map(wave => wave.authorityShakeObservedPlayers)),
      highFruitPlayers:sum(item.map(wave => wave.highFruitPlayers)),
      submissionSpanMs:item.length ? Math.max(...item.map(wave => wave.atMs + wave.submissionSpanMs)) - Math.min(...started) : null,
      ack:distribution(actions.filter(action => action.kind === 'shake' && action.wave === index).map(action => action.elapsedMs))};
  });
  const coverage = {
    roomsWithHighFruit:sum(results.map(room => room.coverage.roomsWithHighFruit)),
    highFruitPlayerSeconds:sum(results.map(room => room.coverage.highFruitPlayerSeconds)),
    fullRosterSampleRatio:Math.max(0, 1 - sum(results.map(room => 1 - room.coverage.fullRosterSampleRatio))),
    minPlayingPlayers:sum(results.map(room => room.coverage.minPlayingPlayers)),
    simultaneous32PlayerWaves:waves.filter(wave => wave.submitted === 32 && wave.submissionSpanMs <= 200).length,
  };
  const commands = distribution(actions.map(action => action.elapsedMs));
  const watchMeasurement = watchSummary(watch,results.flatMap(room => room.watchMeasurement.byObserver));
  const checkpointAck = distribution(checkpoints.map(sample => sample.elapsedMs));
  const combined = {
    schema:2, kind:'watermelon-sharded-capacity', simulation:'V4', players, rooms:roomCount,
    clientProcesses:results.length, spectators:input.spectators,
    compressedConnections:sum(results.map(room => room.compressedConnections)),
    commands, checkpointAck, watchPlayback:watchMeasurement.sendToApply, watchMeasurement,
    watchPlaybackObservers:watchMeasurement.observedWatchers,
    roomTraffic:results.flatMap(room=>room.roomTraffic),
    unconfirmedActions:sum(results.map(room=>room.unconfirmedActions)),
    checkpointErrors:results.map(room => room.checkpointErrors),
    unresolvedCommands:sum(results.map(room => room.unresolvedCommands)),
    unresolvedCheckpoints:sum(results.map(room => room.unresolvedCheckpoints)),
    coverage, waves, observerMessageCounts,
    loadClient:results.map(room => room.loadClient),
    startedAtMs:Math.min(...results.map(room => room.startedAtMs)),
    measurementEndedAtMs:Math.max(...results.map(room => room.measurementEndedAtMs)),
    endedAtMs:Math.max(...results.map(room => room.endedAtMs)),
    watchDrainMs:Math.max(...results.map(room => room.watchDrainMs)),
    coveragePassed:watchMeasurement.observedWatchers === input.spectators && (smoke ?
      expectedWaves>0 && waves.every(wave => wave.submitted===players && wave.ack.count===players) :
      expectedWaves===3 && coverageAccepted(coverage,waves,players,roomCount,observerMessageCounts,expectedWaves) &&
      coverage.simultaneous32PlayerWaves===expectedWaves),
    latencyTargetsPassed:results.every(room => Object.keys(room.errors).length === 0) &&
      commands.count > 0 && commands.p95 <= 200 && commands.p99 <= 500 &&
      results.every(room => room.unresolvedCommands === 0 && room.unresolvedCheckpoints === 0),
  };
  console.log(JSON.stringify(combined));
}

async function room(input) {
  await run(input, step => new Promise(resolve => {
    process.once('message', resolve);
    process.send(step);
  }));
  process.disconnect();
}

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
(process.argv[2] === 'room' ? room(input) : coordinator(input)).catch(error => {
  process.stderr.write(error.message+'\n');
  if (process.connected) process.disconnect();
  process.exitCode = 1;
});
