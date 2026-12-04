import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import { instantiateBilliardsWasm } from './instantiate-billiards-wasm.mjs';
const file=process.argv[2] || new URL('../docs/verification/replays/local-eight-ball.json',import.meta.url);
const r=JSON.parse(readFileSync(file,'utf8'));
assert.equal(r.rules,1,'unsupported rules');assert.ok([1,2,3,4].includes(r.table),'unsupported table');
assert.ok([1,2].includes(r.schema)&&[1,2,3,4,5].includes(r.physics));
assert.ok(r.schema===2||(r.physics===1&&r.table===1));
const stride=r.schema===1?8:10;
assert.equal(r.mode,'local');assert.ok(Number.isInteger(r.tick)&&r.tick>=0&&r.tick<=12000000);
assert.ok(Array.isArray(r.operations)&&r.operations.length%stride===0&&r.operations.length<=4096*stride&&r.operations.every(Number.isFinite));
const c=instantiateBilliardsWasm();assert.equal(c.match_reset_config(r.physics,r.table),1);const m=()=>Array.from(new Float64Array(c.memory.buffer,c.match_meta(),20));
const advance=t=>{assert.ok(Number.isInteger(t)&&t>=m()[18]&&t<=r.tick);while(m()[18]<t){assert.ok(m()[0]>=1&&m()[0]<=3,'invalid clock advance');c.match_step();}};
for(let i=0;i<r.operations.length;i+=stride){
    const [op,tick,actor,version,a,b,d,next,top=0,side=0]=r.operations.slice(i,i+stride);
    assert.ok([0,1].includes(actor));advance(tick);assert.equal(m()[8],version);
    let result;
    if(op===1){assert.ok([0,1].includes(a));result=c.match_ready(actor,a);}
    else if(op===2)result=c.match_shoot_spin(actor,version,a,b,d,top,side);
    else if(op===3)result=c.match_place(actor,version,a,b);
    else if(op===4)result=c.match_resign(actor,version);
    else throw new Error('invalid operation');
    assert.equal(result,1);assert.equal(m()[8],next);
}
advance(r.tick);
assert.deepEqual(m(),r.final.meta);
const actual=Array.from(new Float64Array(c.memory.buffer,c.practice_state(),80));
assert.equal(r.final.balls.length,80);
let maxDifference=0;actual.forEach((v,i)=>{const d=Math.abs(v-r.final.balls[i]);assert.ok(Number.isFinite(d)&&d<1e-8);maxDifference=Math.max(maxDifference,d);});
if(r.schema===2){
    assert.equal(r.final.angular.length,48);
    const spin=Array.from(new Float64Array(c.memory.buffer,c.practice_angular(),48));
    spin.forEach((v,i)=>assert.ok(Number.isFinite(r.final.angular[i])&&Math.abs(v-r.final.angular[i])<1e-8,'angular state differs'));
}
console.log(`PASS ${r.operations.length/stride} accepted operations, phase=${m()[0]}, winner=${m()[4]}, shots=${m()[9]}, max ball difference=${maxDifference}`);
