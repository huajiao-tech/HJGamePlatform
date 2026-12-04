import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RoomPoller} from '../ui/directory.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('directory refresh is every five seconds, coalesces reads and rejects stale lobby responses',async()=>{
  let tick,interval,cleared=0,reads=0;const pending=[],data=[],errors=[];
  const p=new RoomPoller({load:()=>{reads++;const d=deferred();pending.push(d);return d.promise;},onData:x=>data.push(x),onError:e=>errors.push(e),isVisible:()=>true,clock:{setInterval(fn,ms){tick=fn;interval=ms;return 7;},clearInterval(id){if(id===7)cleared++;}}});
  p.start();assert.equal(interval,5000);assert.equal(reads,1);tick();await p.refresh();assert.equal(reads,1);
  p.stop();p.start();assert.equal(reads,2);pending[0].resolve('old lobby');await Promise.resolve();assert.deepEqual(data,[]);
  pending[1].resolve('current lobby');await Promise.resolve();assert.deepEqual(data,['current lobby']);
  tick();assert.equal(reads,3);p.stop();pending[2].resolve('late after join');await Promise.resolve();assert.deepEqual(data,['current lobby']);assert.equal(cleared,2);assert.deepEqual(errors,[]);
});
test('hidden lobby avoids polling and a failed read can be refreshed again',async()=>{
  let visible=false,tick,reads=0;const errors=[];
  const p=new RoomPoller({load:async()=>{reads++;throw new Error('offline');},onData:()=>assert.fail(),onError:e=>errors.push(e.message),isVisible:()=>visible,clock:{setInterval(fn){tick=fn;},clearInterval(){}}});
  p.start();tick();assert.equal(reads,0);visible=true;await p.refresh();assert.deepEqual(errors,['offline']);await p.refresh();assert.equal(reads,2);p.stop();await p.refresh();assert.equal(reads,2);
});
