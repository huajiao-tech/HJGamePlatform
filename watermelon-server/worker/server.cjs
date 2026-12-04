'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {parseArgs} = require('node:util');
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');
const {compute, computeAsync} = require('./compute.cjs');
const {identity, wireIdentity} = require('./identity.cjs');

async function start() {
  const {values: options} = parseArgs({options: {
    listen: {type: 'string', default: '0.0.0.0:50052'},
    'health-listen': {type: 'string', default: '0.0.0.0:8080'},
    ca: {type: 'string', default: '/app/tls/ca.crt'},
    cert: {type: 'string', default: '/app/tls/server.crt'},
    key: {type: 'string', default: '/app/tls/server.key'},
    'ready-file': {type: 'string'}
  }});
  const definition = grpc.loadPackageDefinition(loader.loadSync(path.join(__dirname, 'watermelon_worker.proto'),
    {keepCase: true, bytes: Buffer}));
  const server = new grpc.Server({'grpc.max_receive_message_length': 1024 * 1024 + 4096,
    'grpc.max_send_message_length': 2 * 1024 * 1024 + 4096});
  let draining = false, busy = false;
  const samples = {count: 0, rejected: 0, failed: 0, computeMs: 0, cpuMicros: 0,
    decodeMs: 0, simulateMs: 0, encodeMs: 0};
  server.addService(definition.watermelon.worker.v1.WatermelonWorker.service, {
    getIdentity: (_call, callback) => callback(null, wireIdentity),
    compute: async (call, callback) => {
      if (draining || busy) { samples.rejected++; return callback({code: grpc.status.RESOURCE_EXHAUSTED, details: 'worker_busy'}); }
      const request = call.request;
      if (request.protocol_version !== identity.protocolVersion || request.core_id !== identity.coreId ||
          request.simulation_id !== identity.simulationId)
        return callback({code: grpc.status.FAILED_PRECONDITION, details: 'simulation_mismatch'});
      if (!request.payload || request.payload.length > 1024 * 1024)
        return callback({code: grpc.status.INVALID_ARGUMENT, details: 'worker_input_invalid'});
      const check = () => {
        if (call.cancelled || Date.now() >= Number(call.getDeadline())) {
          const error = Error('deadline_exceeded'); error.rpcCode = grpc.status.DEADLINE_EXCEEDED; throw error;
        }
      };
      busy = true;
      const started = performance.now(), cpu = process.cpuUsage();
      try {
        let stage = performance.now();
        const input = JSON.parse(request.payload.toString('utf8'));
        samples.decodeMs += performance.now() - stage;
        stage = performance.now();
        const result = await computeAsync(input, check);
        samples.simulateMs += performance.now() - stage;
        check();
        stage = performance.now();
        const payload = Buffer.from(JSON.stringify(result));
        samples.encodeMs += performance.now() - stage;
        if (payload.length > 2 * 1024 * 1024)
          return callback({code: grpc.status.RESOURCE_EXHAUSTED, details: 'worker_result_capacity'});
        samples.count++;
        callback(null, {identity: wireIdentity, payload});
      } catch (error) {
        samples.failed++;
        const invalid = error instanceof SyntaxError || /^(invalid_|Invalid (simulation|checkpoint)|tick_budget$)/.test(error.message);
        callback({code: error.rpcCode || (invalid ? grpc.status.INVALID_ARGUMENT : grpc.status.INTERNAL),
          details: error.rpcCode ? 'deadline_exceeded' : invalid ? 'worker_input_invalid' : 'worker_calculation_failed'});
      } finally {
        samples.computeMs += performance.now() - started;
        const elapsed = process.cpuUsage(cpu); samples.cpuMicros += elapsed.user + elapsed.system;
        busy = false;
      }
    }
  });
  const credentials = grpc.ServerCredentials.createSsl(fs.readFileSync(options.ca), [{
    cert_chain: fs.readFileSync(options.cert), private_key: fs.readFileSync(options.key)
  }], true);
  compute({seed: 1, untilTick: 0});
  const port = await new Promise((resolve, reject) =>
    server.bindAsync(options.listen, credentials, (error, bound) => error ? reject(error) : resolve(bound)));
  const health = http.createServer((request, response) => {
    if (request.url !== '/healthz' && request.url !== '/readyz') { response.writeHead(404); return response.end(); }
    response.writeHead(request.url === '/readyz' && draining ? 503 : 200, {'content-type': 'application/json'});
    response.end(JSON.stringify({status: draining ? 'draining' : 'ready', ...identity}));
  });
  const separator = options['health-listen'].lastIndexOf(':');
  try {
    await new Promise((resolve, reject) => {
      health.once('error', reject);
      health.listen(Number(options['health-listen'].slice(separator + 1)),
        options['health-listen'].slice(0, separator), resolve);
    });
  } catch (error) { server.forceShutdown(); throw error; }
  const address = options.listen.slice(0, options.listen.lastIndexOf(':') + 1) + port;
  const healthAddress = health.address().address + ':' + health.address().port;
  const ready = {ready: true, ...identity, address, healthAddress};
  if (options['ready-file']) fs.writeFileSync(options['ready-file'], JSON.stringify(ready), {mode: 0o600});
  console.log(JSON.stringify({event: 'watermelon_worker_ready', ...ready}));
  const metrics = setInterval(() => {
    console.log(JSON.stringify({event: 'watermelon_worker_performance', windowMs: 10000,
      ...samples, rssBytes: process.memoryUsage().rss}));
    for (const key of Object.keys(samples)) samples[key] = 0;
  }, 10000);
  metrics.unref();
  const stop = () => {
    if (draining) return;
    draining = true; clearInterval(metrics);
    const timeout = setTimeout(() => { server.forceShutdown(); health.closeAllConnections(); health.close(); }, 5000);
    timeout.unref();
    server.tryShutdown(() => {
      clearTimeout(timeout); health.closeAllConnections(); health.close();
    });
  };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}
module.exports = {start};
