'use strict';

// Test-only, passive transport timestamps. The first listener runs before the
// unmodified NetworkSession's onmessage callback; it is not a TCP-arrival tap.
function observeWebSocket(Native, identities, clock={wall:()=>Date.now(),mono:()=>performance.now()},options={}) {
  const commands=new Map(),connections=[];
  const incoming=new WeakMap();
  function recordAck(m, frame) {
    if(m?.type!=='ack')return;
    const op=commands.get(m.ack?.operationId);
    if(!op||op.receivedAtMs!==undefined)return;
    Object.assign(op,{receivedAtMs:frame.wall,receivedMono:frame.mono,ackSocketId:frame.socketId,
      serverTimeMs:Number.isFinite(m.serverTimeMs)?m.serverTimeMs:null,elapsedMs:frame.mono-op.firstSentMono});
  }
  const sockets=new Map();let connected,onConnected;
  const keepSocket=(socket,peer)=>{
    if(!socket||typeof socket.isPaused!=='function'||sockets.has(socket))return;
    sockets.set(socket,peer);socket.once('close',()=>{sampleSockets();sockets.delete(socket);});
  };
  const sampleSockets=()=>{
    for(const [socket,bound] of sockets){
      // Node 20's bundled undici binds its established socket to .ws. The
      // independent ws adapter supplies its socket on open. No data listeners,
      // pause/resume calls, payloads, addresses or TLS/session fields are used.
      const peer=bound||socket.ws?.capacityPeer;
      if(!peer||connections[peer.id-1]!==peer)continue;
      if(peer.socketBytesRead!==socket.bytesRead)peer.socketReadProgressAtMs=clock.wall();
      Object.assign(peer,{socketBytesRead:socket.bytesRead,socketBytesWritten:socket.bytesWritten,
        socketPaused:socket.isPaused(),socketReadableLength:socket.readableLength,
        socketWritableLength:socket.writableLength,socketDestroyed:socket.destroyed});
    }
  };
  if(options.socketStats){
    connected=require('node:diagnostics_channel').channel('undici:client:connected');
    onConnected=({socket})=>keepSocket(socket);connected.subscribe(onConnected);
  }
  let bytes=0,truncated=false;
  class ObservedSocket extends Native {
    constructor(...args) {
      super(...args);
      const peer={id:connections.length+1,uid:'',openedAtMs:null,closedAtMs:null,closeCode:null,messages:0,bytes:0,maxBufferedAmount:0,errors:0};
      connections.push(peer);this.capacityPeer=peer;
      this.addEventListener('open',()=>{peer.openedAtMs=clock.wall();peer.compression=String(this.extensions || '').includes('permessage-deflate');if(options.socketStats)keepSocket(this._socket,peer);});
      this.addEventListener('close',e=>{peer.closedAtMs=clock.wall();peer.closeCode=e.code;});
      this.addEventListener('error',()=>{peer.errors++;});
      this.addEventListener('message',e=>{
        const receivedAtMs=clock.wall(),receivedMono=clock.mono();
        peer.messages++;peer.lastMessageAtMs=receivedAtMs;
        if(typeof e.data!=='string')return;
        const size=Buffer.byteLength(e.data);bytes+=size;peer.bytes+=size;
        const frame={wall:receivedAtMs,mono:receivedMono,socketId:peer.id};
        if(options.decodedMessages){incoming.set(this,frame);return;}
        // ACKs are small. Do not parse the large frame payload a second time.
        if(size>8192)return;
        let m;try{m=JSON.parse(e.data);}catch{return;}
        recordAck(m,frame);
      });
    }
    send(data) {
      const sentAtMs=clock.wall(),sentMono=clock.mono();
      const open=this.readyState===Native.OPEN;
      const result=super.send(data); // A thrown send must not acquire a timestamp.
      if(!open)return result;
      const peer=this.capacityPeer;
      peer.maxBufferedAmount=Math.max(peer.maxBufferedAmount,this.bufferedAmount||0);
      let q;try{q=JSON.parse(data);}catch{return result;}
      if(q.type==='auth')peer.uid=identities.get(q.sessionId)||'';
      const c=q.command;
      if(q.type!=='command'||!['drop','shake','remove_fruit'].includes(c?.kind)||typeof c.operationId!=='string')return result;
      let op=commands.get(c.operationId);
      if(!op){
        if(commands.size>=25000){truncated=true;return result;}
        op={operationId:c.operationId,kind:c.kind,uid:peer.uid,socketId:peer.id,firstSentAtMs:sentAtMs,firstSentMono:sentMono,attempts:0};
        commands.set(c.operationId,op);
      }
      op.attempts++;op.lastSentAtMs=sentAtMs;op.lastSocketId=peer.id;
      return result;
    }
  }
  return {WebSocket:ObservedSocket,commands,get bytes(){return bytes;},
    decoded:(socket,message)=>{
      const frame=incoming.get(socket);
      if(frame){incoming.delete(socket);recordAck(message,frame);}
      return frame;
    },
    dispose:()=>{if(connected)connected.unsubscribe(onConnected);sockets.clear();},
    connectionStats:()=>{sampleSockets();return connections.map(p=>({...p}));},
    report:()=>{sampleSockets();return {node:process.version,undici:process.versions.undici,transport:options.transport||'native',
      bytes,truncated,connections,commands:Array.from(commands.values())};}};
}
module.exports={observeWebSocket};
