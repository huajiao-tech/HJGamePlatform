'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {transportFor}=require('./watermelon-transport.cjs');
test('transport selection is explicit and verifies the independent test dependency',()=>{
  class Native{};class WS{};const client='/owned/client';
  const load=name=>{assert(name.startsWith(path.join(client,'node_modules/ws')));return name.endsWith('package.json')?{version:'8.21.0'}:WS;};
  assert.equal(transportFor('native',client,Native,load).WebSocket,Native);
  assert.equal(transportFor('ws',client,Native,load).WebSocket,WS);
  assert.throws(()=>transportFor('unknown',client,Native,load));
  assert.throws(()=>transportFor('ws',client,Native,()=>({version:'other'})));
});
test('uncompressed control disables negotiation rather than changing game messages',()=>{
  class WS {constructor(address,protocols,options){Object.assign(this,{address,protocols,options});}}
  WS.OPEN=1;
  const load=name=>name.endsWith('package.json')?{version:'8.21.0'}:WS;
  const transport=transportFor('ws','/owned/client',undefined,load,'off');
  const socket=new transport.WebSocket('wss://owned.example/v2/ws');
  assert(socket instanceof WS);
  assert.equal(transport.WebSocket.OPEN,1);
  assert.equal(transport.compression,'off');
  assert.deepEqual(socket.options,{perMessageDeflate:false});
  assert.equal(socket.address,'wss://owned.example/v2/ws');
  assert.throws(()=>transportFor('native','/owned/client',undefined,load,'off'));
  assert.throws(()=>transportFor('ws','/owned/client',undefined,load,'unknown'));
});
