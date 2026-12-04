import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BilliardsAdapter} from '../adapters/billiards.js';

test('an authoritative left event completes departure even without a newer seat list',async()=>{
  const oldDocument=globalThis.document,oldLocation=globalThis.location;
  const commands=[];
  const win={location:{href:'https://demo.test/demo/game/index.html'},document:{getElementById:()=>({focus(){}})},gamePlatformV2:{dispatch:m=>{commands.push(m);return true;}}};
  const frame={contentWindow:win};
  globalThis.document={createElement:()=>frame};globalThis.location={origin:'https://demo.test'};
  try{
    const adapter=new BilliardsAdapter({append(){}});
    await adapter.load('/demo/game/index.html',{roomId:'room-a',expectedUserId:'alice'},()=>{});
    win.billiardsNetworkEvent({type:'state',room:{id:'room-a',seats:['alice','bob']}});
    let completed=false;const leaving=adapter.leave().then(()=>{completed=true;});
    assert.equal(commands.at(-1).payload.kind,'leave');
    for(const state of ['reconnecting','error','connected'])win.billiardsNetworkEvent({type:'connection',state});
    win.billiardsNetworkEvent({type:'state',room:{id:'room-b',seats:[]}});
    await Promise.resolve();assert.equal(completed,false);
    win.billiardsNetworkEvent({type:'connection',state:'left'});
    await leaving;assert.equal(completed,true);
    assert.deepEqual(adapter.state.seats,['alice','bob']);
    const count=commands.length;await adapter.leave();assert.equal(commands.length,count);
    adapter.left=false;adapter.frame={contentWindow:win};
    win.billiardsNetworkEvent({type:'connection',state:'left'});
    assert.equal(adapter.left,false,'an obsolete frame must not confirm departure');
  }finally{globalThis.document=oldDocument;globalThis.location=oldLocation;}
});

test('host-button blur cannot hide an already confirmed departure from the adapter',async()=>{
  const oldDocument=globalThis.document,oldLocation=globalThis.location;let focused=false;
  const commands=[];const win={location:{href:'https://demo.test/demo/game/index.html'},gamePlatformV2:{dispatch:m=>{commands.push(m);return true;}}};
  win.document={getElementById:id=>{assert.equal(id,'GameCanvas');return {focus:options=>{assert.equal(options.preventScroll,true);focused=true;win.billiardsNetworkEvent({type:'state',room:{id:'room-a',seats:['','bob']}});}};}};
  const frame={contentWindow:win};globalThis.document={createElement:()=>frame};globalThis.location={origin:'https://demo.test'};
  try{
    const adapter=new BilliardsAdapter({append(){}});
    await adapter.load('/demo/game/index.html',{roomId:'room-a',expectedUserId:'alice'},()=>{});
    win.billiardsNetworkEvent({type:'state',room:{id:'room-a',seats:['alice','bob']}});
    await adapter.leave();assert.equal(focused,true);assert.equal(commands.length,1,'no duplicate leave after a presentation pause');
  }finally{globalThis.document=oldDocument;globalThis.location=oldLocation;}
});
