'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn, execFileSync} = require('node:child_process');
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');
const runtime = path.resolve(process.env.WATERMELON_TEST_RUNTIME || 'build/runtime');
const proto = path.resolve('../server/proto/watermelon_worker.proto');
const definition = grpc.loadPackageDefinition(loader.loadSync(proto, {keepCase: true, bytes: Buffer}));
const Service = definition.watermelon.worker.v1.WatermelonWorker;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const rpc = (client, method, request) => new Promise((resolve, reject) =>
  client[method](request, {deadline: Date.now() + 3000}, (error, value) => error ? reject(error) : resolve(value)));

function certificates(dir) {
  const openssl = (...args) => execFileSync('openssl', args, {cwd: dir, stdio: 'ignore'});
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt',
    '-days', '1', '-subj', '/CN=watermelon-test-ca');
  for (const role of ['server', 'client']) {
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', role + '.key', '-out', role + '.csr',
      '-subj', '/CN=' + (role === 'server' ? 'watermelon-worker' : 'platform-test'));
    fs.writeFileSync(path.join(dir, role + '.ext'), role === 'server'
      ? 'subjectAltName=DNS:watermelon-worker\nextendedKeyUsage=serverAuth\n'
      : 'extendedKeyUsage=clientAuth\n');
    openssl('x509', '-req', '-in', role + '.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key',
      '-CAcreateserial', '-out', role + '.crt', '-days', '1', '-extfile', role + '.ext');
  }
}

test('independent mTLS worker computes, validates identity, and drains without a Go parent', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watermelon-rpc-'));
  certificates(dir);
  const readyFile = path.join(dir, 'ready.json');
  let stderr = '';
  const child = spawn(process.execPath, [path.join(runtime, 'worker.cjs'), '--listen', '127.0.0.1:0',
    '--health-listen', '127.0.0.1:0', '--ca', path.join(dir, 'ca.crt'),
    '--cert', path.join(dir, 'server.crt'), '--key', path.join(dir, 'server.key'), '--ready-file', readyFile],
    {stdio: ['ignore', 'ignore', 'pipe']});
  child.stderr.on('data', bytes => { stderr += bytes.toString(); });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dir, {recursive: true, force: true}); });
  for (let attempt = 0; attempt < 100 && !fs.existsSync(readyFile) && child.exitCode === null; attempt++) await delay(20);
  assert.ok(fs.existsSync(readyFile), 'worker did not start an independent RPC listener: ' + stderr);
  const ready = JSON.parse(fs.readFileSync(readyFile));
  const credentials = grpc.credentials.createSsl(fs.readFileSync(path.join(dir, 'ca.crt')),
    fs.readFileSync(path.join(dir, 'client.key')), fs.readFileSync(path.join(dir, 'client.crt')));
  const client = new Service(ready.address, credentials, {'grpc.ssl_target_name_override': 'watermelon-worker'});
  t.after(() => client.close());
  const identity = await rpc(client, 'getIdentity', {});
  assert.equal(identity.protocol_version, 1);
  assert.match(identity.core_id, /^[a-f0-9]{64}$/);
  assert.match(identity.simulation_id, /^[a-f0-9]{64}$/);
  const request = payload => ({...identity, payload: Buffer.from(JSON.stringify(payload))});
  const initial = JSON.parse((await rpc(client, 'compute', request({seed: 42, untilTick: 0}))).payload);
  const dropped = JSON.parse((await rpc(client, 'compute',
    request({state: initial.state, seed: 0, untilTick: 0, action: {kind: 'drop', x: 200}}))).payload);
  const advanced = JSON.parse((await rpc(client, 'compute', request({state: dropped.state, untilTick: 6}))).payload);
  assert.equal(advanced.state.ticks, 6);
  assert.equal(advanced.state.drops, 1);
  assert.equal(advanced.frames.length, 2);
  await assert.rejects(rpc(client, 'compute', {...request({seed: 42, untilTick: 0}), simulation_id: 'f'.repeat(64)}),
    error => error.code === grpc.status.FAILED_PRECONDITION);
  await assert.rejects(rpc(client, 'compute', request({seed: 42, untilTick: 61})),
    error => error.code === grpc.status.INVALID_ARGUMENT);
  const dense = {...initial.state, ticks:120, nextId:160, drops:159, fruits:Array.from({length:159}, (_,i)=>({id:i+1,level:i%2,x:28+(i%12)*47,y:28+Math.floor(i/12)*47,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0}))};
  let completed = false, call;
  const cancelled = new Promise(resolve => {
    call = client.compute(request({state:dense,untilTick:180}),{deadline:Date.now()+3000},error=>{completed=true;resolve(error);});
  });
  // Identity/health must remain responsive while a dense request yields at ticks.
  await rpc(client, 'getIdentity', {});
  assert.equal(completed, false, 'dense computation did not leave an observable cancellation boundary');
  call.cancel();
  assert.equal((await cancelled).code, grpc.status.CANCELLED);
  for(let i=0;i<100;i++) {
    try { await rpc(client,'compute',request({seed:42,untilTick:0})); break; }
    catch(error) {if(error.code!==grpc.status.RESOURCE_EXHAUSTED||i===99)throw error;await delay(5);}
  }
  const response = await fetch('http://' + ready.healthAddress + '/readyz');
  assert.equal(response.status, 200);
  const anonymous = new Service(ready.address, grpc.credentials.createSsl(fs.readFileSync(path.join(dir, 'ca.crt'))),
    {'grpc.ssl_target_name_override': 'watermelon-worker'});
  t.after(() => anonymous.close());
  await assert.rejects(rpc(anonymous, 'getIdentity', {}));
  child.kill('SIGTERM');
  for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(20);
  assert.equal(child.exitCode, 0, stderr);
});
