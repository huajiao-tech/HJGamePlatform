import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PlatformClient} from '../platform-client.js';

test('external complete room closure permits cleanup while stale seat presentation is paused',async()=>{
  const oldFetch=globalThis.fetch;globalThis.crypto??={randomUUID:()=> 'closed-room-test'};
  let closure={room_id:'room-a',mg_id:'20000001',state:'closed',close_operation_id:'close-a',closed_at:123};
  const requests=[];globalThis.fetch=async(url)=>{requests.push(url);return {ok:true,json:async()=>({ret_code:0,data:url.endsWith('/room-a')?closure:{}})};};
  const adapter={leave:async()=>{throw new Error('must not wait for a closed room seat');},destroy:async()=>{}};
  const create=()=>{const c=new PlatformClient({platform_origin:'https://platform.test'},'alice',adapter,()=>{});c.room={room_id:'room-a',membership_id:'member-a'};c.session={session_id:'session-a',ticket:'unit-only'};return c;};
  try{
    await create().stop();assert.deepEqual(requests,['/demo/api/rooms/room-a','https://platform.test/v2/sdk/session/destroy','/demo/api/rooms/room-a/leave']);
    for(const change of [{room_id:'other'},{mg_id:'20000002'},{close_operation_id:''},{closed_at:0}]){
      const good=closure;closure={...good,...change};requests.length=0;
      await assert.rejects(create().stop(),/关闭事实不完整/);assert.equal(requests.length,1);closure=good;
    }
    closure={...closure,state:'closing'};requests.length=0;
    await assert.rejects(create().stop(),/must not wait/);assert.equal(requests.length,1,'closing is never treated as closed');
  }finally{globalThis.fetch=oldFetch;}
});
