'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {observeWebSocket}=require('./watermelon-wire.cjs');
class Socket extends EventTarget {
  static OPEN=1;
  bufferedAmount=0;
  readyState=1;
  send(){if(this.fail)throw Error('closed');}
}
test('wire observer keeps the first successful send and captures ACK before the application callback',()=>{
  let wall=1000,mono=10;
  const trace=observeWebSocket(Socket,new Map([['session-owner','owner']]),{wall:()=>wall,mono:()=>mono});
  const ws=new trace.WebSocket('wss://example.test/v2/ws');
  ws.send(JSON.stringify({type:'auth',sessionId:'session-owner',token:'must-not-be-recorded'}));
  const frame=JSON.stringify({type:'command',requestId:'op_test',command:{kind:'drop',operationId:'op_test',x:123}});
  ws.send(frame);wall=1100;mono=110;ws.send(frame);
  let captured;
  ws.addEventListener('message',()=>{captured={...trace.commands.get('op_test')};});
  wall=1300;mono=310;
  ws.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'ack',requestId:'op_test',serverTimeMs:1290,ack:{operationId:'op_test'}})}));
  assert.equal(captured.uid,'owner');assert.equal(captured.attempts,2);
  assert.equal(captured.firstSentAtMs,1000);assert.equal(captured.lastSentAtMs,1100);
  assert.equal(captured.receivedAtMs,1300);assert.equal(captured.elapsedMs,300);
  assert.equal(captured.serverTimeMs,1290);assert.equal(captured.receivedMono,310);
  const peer=trace.connectionStats()[0];assert.equal(peer.messages,1);assert.equal(peer.lastMessageAtMs,1300);assert(peer.bytes>0);
  assert(!JSON.stringify(trace.report()).includes('must-not-be-recorded'));
  assert(!JSON.stringify(trace.report()).includes('"x":123'));
});
test('a failed socket send cannot create a successful wire-send timestamp',()=>{
  const trace=observeWebSocket(Socket,new Map());const ws=new trace.WebSocket('wss://example.test/v2/ws');ws.fail=true;
  assert.throws(()=>ws.send(JSON.stringify({type:'command',command:{kind:'shake',operationId:'op_failed'}})));
  assert.equal(trace.commands.size,0);
});

test('the decoded hook reuses the production parser and retains the pre-parser timestamp',()=>{
  let wall=1000,mono=10;
  const trace=observeWebSocket(Socket,new Map(),{wall:()=>wall,mono:()=>mono},{decodedMessages:true});
  const ws=new trace.WebSocket('wss://example.test/v2/ws');
  ws.send(JSON.stringify({type:'command',command:{kind:'drop',operationId:'op_decoded'}}));
  const large=JSON.stringify({type:'game_event',payload:{board:{state:'x'.repeat(9000)}}});
  const small=JSON.stringify({type:'ack',ack:{operationId:'op_decoded'}});
  const frames=[];
  ws.addEventListener('message',event=>{
    const parsed=JSON.parse(event.data);
    mono+=7;
    frames.push(trace.decoded(ws,parsed));
    assert.equal(trace.decoded(ws,parsed),undefined);
  });
  wall=1100;mono=110;
  ws.dispatchEvent(new MessageEvent('message',{data:large}));
  wall=1200;mono=210;
  ws.dispatchEvent(new MessageEvent('message',{data:small}));
  assert.deepEqual(frames.map(frame=>frame.mono),[110,210]);
  assert.equal(trace.commands.get('op_decoded').elapsedMs,200);
});

test('ordinary hammer ACKs are included in transport latency',()=>{
  const trace=observeWebSocket(Socket,new Map()), ws=new trace.WebSocket('wss://example.test/v2/ws');
  ws.send(JSON.stringify({type:'command',command:{kind:'remove_fruit',operationId:'op_hammer',fruitId:7}}));
  ws.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'ack',ack:{operationId:'op_hammer'}})}));
  assert.equal(trace.commands.get('op_hammer').kind,'remove_fruit');
  assert(Number.isFinite(trace.commands.get('op_hammer').elapsedMs));
  assert(!JSON.stringify(trace.report()).includes('fruitId'));
});
test('socket statistics observe counters without consuming data or changing flow',t=>{
  const {EventEmitter}=require('node:events'), channel=require('node:diagnostics_channel').channel('undici:client:connected');
  let now=100;const trace=observeWebSocket(Socket,new Map(),{wall:()=>now,mono:()=>now},{socketStats:true});
  t.after(()=>trace.dispose?.());
  const ws=new trace.WebSocket('wss://example.test/v2/ws'),socket=new EventEmitter();
  Object.assign(socket,{ws,bytesRead:10,bytesWritten:20,readableLength:7,writableLength:3,destroyed:false,isPaused:()=>true});
  channel.publish({socket});
  let peer=trace.connectionStats()[0];assert.equal(peer.socketBytesRead,10);assert.equal(peer.socketPaused,true);
  assert.equal(peer.socketReadableLength,7);assert.equal(peer.socketReadProgressAtMs,100);assert.equal(socket.listenerCount('data'),0);
  now=200;socket.bytesRead=30;peer=trace.connectionStats()[0];assert.equal(peer.socketReadProgressAtMs,200);
  trace.dispose();socket.bytesRead=50;assert.equal(trace.connectionStats()[0].socketBytesRead,30);
});
