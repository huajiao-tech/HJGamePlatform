import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRoom,selectRelease} from '../platform-client.js';

test('room invitations retain one backend room and reject foreign origins or games',()=>{
  const origin='https://game.example.com';const id='d-b123-abcdef';
  assert.equal(parseRoom(id,origin),id);
  assert.equal(parseRoom(origin+'/demo/?mg_id=20000001&room_id='+id,origin),id);
  for(const value of ['https://other.test/demo/?room_id='+id,origin+'/demo/?room_id='+id+'&mg_id=20000002',origin+'/demo/?room_id='+id+'&room_id=other','d-b123/../room',origin+'/demo/?room_id='+id+'#token'])assert.throws(()=>parseRoom(value,origin));
});
test('the session ZIP snapshot selects only its exact immutable Web entry',()=>{
  const id='a'.repeat(64);const resource={url:'https://game.example.com/demo/web/releases/'+id+'/game.zip',size:123,sha256:'b'.repeat(64),platform:'web'};
  const release={release_id:id,resource,entry:'/demo/web/releases/'+id+'/index.html'};
  assert.equal(selectRelease(resource,[release]).entry,release.entry);
  for(const change of [{size:124},{sha256:'c'.repeat(64)},{platform:'android'},{url:'https://untrusted.test/game.zip'}])assert.throws(()=>selectRelease({...resource,...change},[release]));
  assert.throws(()=>selectRelease(resource,[{...release,entry:'/demo/unknown/index.html'}]));
});
