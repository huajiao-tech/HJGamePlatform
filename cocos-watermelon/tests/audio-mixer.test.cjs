const {test}=require('node:test'),assert=require('node:assert/strict');
const {AudioMixer}=require('../temp/core-tests/platform/AudioMixer');
const {LocalGameHost}=require('../temp/core-tests/platform/GameHost');
function fixture(){
 const playing=new Map(),events=[],gains=[];
 const driver={duration:()=>1,play(slot,cue,loop,volume){playing.set(slot,{cue,loop,volume});events.push(['play',slot,cue]);return true},
  stop(slot){playing.delete(slot);events.push(['stop',slot])},pause(slot){playing.delete(slot);events.push(['pause',slot])},
  volume(slot,volume){gains.push([slot,volume]);if(playing.has(slot))playing.get(slot).volume=volume}};
 const mixer=new AudioMixer(driver);mixer.setActive(true);return{mixer,driver,playing,events,gains};
}
test('first music preference preserves the old off setting and stays independent after later effect changes',()=>{
 const values=new Map([['watermelon.v1.sound','off']]),storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 let host=new LocalGameHost(storage);assert.equal(host.readMusicEnabled(),false);assert.equal(host.readSoundEnabled(),false);
 host.writeSoundEnabled(true);host=new LocalGameHost(storage);assert.equal(host.readMusicEnabled(),false);assert.equal(host.readSoundEnabled(),true);
 host.writeMusicEnabled(true);host.writeSoundEnabled(false);host=new LocalGameHost(storage);
 assert.equal(host.readMusicEnabled(),true);assert.equal(host.readSoundEnabled(),false);
});
test('music loops once and steady updates do not restart it or write its volume repeatedly',()=>{
 const f=fixture();const writes=f.gains.length;
 for(let i=0;i<300;i++)f.mixer.advance(1/60);
 assert.equal(f.events.filter(e=>e[0]==='play'&&e[2]==='bgm').length,1);assert.equal(f.gains.length,writes);
 f.mixer.setPreferences(true,false);const mutedWrites=f.gains.length;
 for(let i=0;i<60;i++)f.mixer.advance(1/60);
 assert.equal(f.gains.length,mutedWrites);assert.equal(f.playing.get(0).cue,'bgm');
});
test('music and effect preferences independently control their own channels',()=>{
 const f=fixture();f.mixer.setPreferences(false,true);assert.equal(f.playing.has(0),false);
 f.mixer.play('drop');assert.equal(f.playing.get(3).cue,'drop');
 f.mixer.setPreferences(true,false);assert.equal(f.playing.get(0).cue,'bgm');assert.equal(f.playing.has(3),false);
 f.mixer.play('hammer');assert.equal(f.playing.has(3),false);
});
test('host mute/background clear short sounds; returning only resumes music without replaying old effects',()=>{
 const f=fixture();f.mixer.play('praise_sweet');f.mixer.play('merge');f.mixer.setShake(true);
 f.mixer.setHost(false,1);assert.equal(f.playing.size,0);
 f.mixer.setHost(true,1);assert.deepEqual([...f.playing.keys()],[0]);
 f.mixer.play('hammer');f.mixer.setVisible(false);assert.equal(f.playing.size,0);
 f.mixer.setVisible(true);assert.deepEqual([...f.playing.keys()],[0]);
 f.mixer.setHost(true,0);assert.equal(f.playing.size,0);
});
test('one praise cue follows the newest displayed word, ducks music and restores its level',()=>{
 const f=fixture();f.mixer.play('praise_cool');f.mixer.advance(.06);assert.ok(f.playing.get(0).volume<.1);
 f.mixer.play('praise_fantastic');assert.equal(f.playing.get(2).cue,'praise_fantastic');
 assert.equal([...f.playing.values()].filter(v=>v.cue.startsWith('praise_')).length,1);
 f.mixer.advance(1.1);assert.equal(f.playing.has(2),false);assert.equal(f.playing.get(0).volume,.28);
});
test('merge bursts are coalesced and total ordinary polyphony stays bounded',()=>{
 const f=fixture();for(let i=0;i<100;i++)f.mixer.play('merge');
 assert.equal(f.events.filter(e=>e[0]==='play'&&e[2]==='merge').length,1);
 for(let i=0;i<40;i++){f.mixer.advance(.061);f.mixer.play('merge');assert.ok([...f.playing.keys()].filter(x=>x>=3).length<=4);}
});
test('a low-priority merge does not evict an active high-priority cue',()=>{
 const f=fixture();for(const cue of ['win','finish','hammer','drop'])f.mixer.play(cue);
 const plays=f.events.filter(e=>e[0]==='play').length;f.mixer.play('merge');
 assert.equal(f.events.filter(e=>e[0]==='play').length,plays);
});
test('reset stops transient channels and leaves looping music on its existing source',()=>{
 const f=fixture();f.mixer.play('drop');f.mixer.play('praise_sweet');f.mixer.setShake(true);
 const bgmPlays=f.events.filter(e=>e[0]==='play'&&e[2]==='bgm').length;
 f.mixer.resetEffects();assert.deepEqual([...f.playing.keys()],[0]);
 f.mixer.advance(.2);assert.equal(f.events.filter(e=>e[0]==='play'&&e[2]==='bgm').length,bgmPlays);
 f.mixer.dispose();assert.equal(f.playing.size,0);
});
test('unavailable clips are dropped and never queued for later playback',()=>{
 const f=fixture();f.driver.duration=()=>0;f.mixer.play('hammer');
 f.driver.duration=()=>1;f.mixer.advance(2);assert.deepEqual([...f.playing.keys()],[0]);
});
