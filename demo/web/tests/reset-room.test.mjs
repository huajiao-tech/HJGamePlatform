import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PlatformClient} from '../platform-client.js';

test('a proven Demo reset releases the old session and re-registers only the same user',async()=>{
  const oldFetch=globalThis.fetch;globalThis.crypto??={randomUUID:()=> 'reset-room-test'};
  const config={app_id:'10000002',app_key:'public-unit-key',platform_origin:'https://platform.test',public_origin:'https://demo.test'};
  const paths=[];let destroyed=0;let resetMessage='demo_reset';let newApp=config.app_id;
  globalThis.fetch=async(url)=>{
    paths.push(url);
    const reset=url==='/demo/api/rooms/old-room'||url.endsWith('/old-room/leave');
    return {ok:!reset,json:async()=>reset?{ret_code:1,ret_msg:resetMessage}:{ret_code:0,data:url.endsWith('/bootstrap')?{...config,app_id:newApp,user_id:'same-user',environment:'test'}:{}}};
  };
  const create=()=>{const c=new PlatformClient(config,'same-user',{leave:async()=>{throw new Error('old world cannot confirm leave');},destroy:async()=>{destroyed++;}},()=>{});c.room={room_id:'old-room',membership_id:'old-member'};c.session={session_id:'old-session',ticket:'unit-only'};return c;};
  try{
    const client=create();await client.stop();assert.equal(destroyed,1);assert.equal(client.session,undefined);assert.equal(client.room,undefined);
    assert.deepEqual(paths,['/demo/api/rooms/old-room','https://platform.test/v2/sdk/session/destroy','/demo/api/rooms/old-room/leave','/demo/api/bootstrap']);
    paths.length=0;newApp='different-app';await assert.rejects(create().stop(),/重启后的应用身份不匹配/);
    resetMessage='upstream_unavailable';paths.length=0;destroyed=0;
    await assert.rejects(create().stop(),/upstream_unavailable/);assert.equal(destroyed,0,'an unrelated failure cannot bypass graceful departure');
  }finally{globalThis.fetch=oldFetch;}
});
