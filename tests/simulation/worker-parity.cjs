const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const load=require('./load-ts.cjs')(),root=path.resolve(__dirname,'../..');
const {createCore}=require('./client-wasm.cjs');
const {sampleFullPoses}=load(path.join(root,'game/assets/scripts/AuthorityPlayback'));
async function verify(){
const source=JSON.parse(fs.readFileSync(process.argv[2])),p=(await createCore()).predictor,id=p.start(source.before,source.shot),frames=[];assert.ok(id);let batch;
do{batch=p.poll(id);assert.equal(batch.error,undefined);frames.push(...batch.frames);}while(!batch.complete);
const expected=source.result.frames,events=f=>f.filter(x=>x.kind!=='SAMPLE');
assert.deepEqual(events(frames).map(f=>[f.tick,f.kind,f.ball,f.other]),events(expected).map(f=>[f.tick,f.kind,f.ball,f.other]));
let position=0,rotation=0;
for(let tick=0;tick<=Math.round(source.result.duration*200);tick++){
 const a=sampleFullPoses(frames,tick*.005),b=sampleFullPoses(expected,tick*.005);
 for(let i=0;i<16;i++){
  assert.equal(a[i].state,b[i].state);assert.equal(a[i].active,b[i].active);assert.equal(a[i].pocket,b[i].pocket);
  position=Math.max(position,Math.hypot(a[i].x-b[i].x,a[i].y-b[i].y,a[i].z-b[i].z));
  const x=a[i].rot,y=b[i].rot,dot=Math.abs(x.x*y.x+x.y*y.y+x.z*y.z+x.w*y.w)/(Math.hypot(...Object.values(x))*Math.hypot(...Object.values(y)));
  rotation=Math.max(rotation,2*Math.acos(Math.min(1,dot))*180/Math.PI);
 }
}
assert.ok(position*400<=.5,'projected position exceeds half-pixel at 400 design units per metre');assert.ok(rotation<=.1);
console.log(JSON.stringify({passed:true,predictedFrames:frames.length,authorityFrames:expected.length,eventCount:events(frames).length,maxPositionError:position,maxRotationDegrees:rotation},null,2));
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
