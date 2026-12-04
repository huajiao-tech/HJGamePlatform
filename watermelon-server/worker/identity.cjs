'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const {RULES_VERSION} = require('./core/config.js');
const manifest = JSON.parse(fs.readFileSync(__dirname + '/manifest.json', 'utf8'));
if (manifest.rulesVersion !== RULES_VERSION) throw Error('Runtime rules manifest mismatch');
if (process.versions.node !== '20.20.2') throw Error('Locked Node 20.20.2 runtime required');
const simulationId = crypto.createHash('sha256').update([
  'watermelon-compute-v1', manifest.coreId, process.versions.node, process.arch, process.platform,
  fs.readFileSync(__dirname + '/compute.cjs', 'utf8'),
  fs.readFileSync(__dirname + '/core/WatermelonSimulation.js', 'utf8'),
  fs.readFileSync(__dirname + '/core/config.js', 'utf8')
].join(':')).digest('hex');
const identity = Object.freeze({protocolVersion: 1, coreId: manifest.coreId, simulationId,
  nodeVersion: process.versions.node, architecture: process.arch});
const wireIdentity = Object.freeze({protocol_version: identity.protocolVersion, core_id: identity.coreId,
  simulation_id: identity.simulationId, node_version: identity.nodeVersion, architecture: identity.architecture});
module.exports = {identity, wireIdentity};
