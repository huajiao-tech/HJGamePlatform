import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { instantiateBilliardsWasm } from './instantiate-billiards-wasm.mjs';
const c = instantiateBilliardsWasm();
const physics=Number(process.argv[2]||1);assert.ok([1,2,3].includes(physics));
const table=Number(process.argv[3]||1);assert.ok([1,2].includes(table)&&!(physics===1&&table===2)&&!(physics===3&&table!==2));
const stride=physics===1?8:10;const name=physics===3?'local-eight-ball-v3':table===2?'local-eight-ball-table2':physics===1?'local-eight-ball':'local-eight-ball-v2';
const meta = () => Array.from(new Float64Array(c.memory.buffer,c.match_meta(),20));
const balls = () => Array.from(new Float64Array(c.memory.buffer,c.practice_state(),80));
const snapshot = () => new Uint8Array(c.memory.buffer).slice();
const restore = value => new Uint8Array(c.memory.buffer).set(value);
function settle(){let n=0;while(meta()[0]===2 && n++<12000)c.match_step();assert.notEqual(meta()[0],5);assert.ok(n<12000);}
c.match_reset_config(physics,table);c.match_ready(0,1);c.match_ready(1,1);
assert.equal(c.match_shoot(0,meta()[8],0,1,.95),1);settle();
const pockets = [[0,0],[1.27,0],[0,1.27],[1.27,1.27],[0,2.54],[1.27,2.54]];
// Test-only shot search. Trials restore Wasm memory; the exported journal contains
// only accepted commands, and is replayed in a fresh instance with no fixture writes.
for(let shot=1;shot<100 && meta()[0]!==4;shot++){
    const before=meta(), actor=before[1], group=before[2+actor], state=balls(), base=snapshot();
    let best=-1e9, chosen=null;
    const targets=[];
    for(let id=1;id<16;id++)if(state[id*5+4] && (before[12+actor]===0?id===8:id!==8&&(group===0||(group===1?id<8:id>8))))targets.push(id);
    search: for(const id of targets)for(const [px,py] of pockets){
        const bx=state[id*5],by=state[id*5+1],len=Math.hypot(px-bx,py-by),ux=(px-bx)/len,uy=(py-by)/len;
        const placements=before[0]===3?[.18,.30,.50].map(d=>[bx-ux*d,by-uy*d]):[[state[0],state[1]]];
        for(const [cx,cy] of placements){
            restore(base);if(before[0]===3&&!c.match_can_place(cx,cy))continue;
            const dx=bx-ux*.05715-cx,dy=by-uy*.05715-cy,angle=Math.atan2(dy,dx);
            for(const power of [.28,.42,.58,.75,.95])for(const offset of [-.008,0,.008]){
                restore(base);
                if(before[0]===3)assert.equal(c.match_place(actor,before[8],cx,cy),1);
                const sx=Math.cos(angle+offset),sy=Math.sin(angle+offset);
                assert.equal(c.match_shoot(actor,meta()[8],sx,sy,power),1);settle();
                const m=meta(), after=balls();
                const potted=targets.filter(i=>!after[i*5+4]).length;
                const score=m[0]===4?(m[4]===actor?100000:-100000):potted*100+(m[1]===actor?10:0)-(m[5]?200:0)-power*.1;
                if(score>best){best=score;chosen={cx,cy,sx,sy,power};}
                if(table===2&&score>=100)break search;
            }
        }
    }
    restore(base);assert.ok(chosen,'legal shot candidate exists');
    if(before[0]===3)assert.equal(c.match_place(actor,before[8],chosen.cx,chosen.cy),1);
    assert.equal(c.match_shoot(actor,meta()[8],chosen.sx,chosen.sy,chosen.power),1);settle();
    process.stdout.write(`shot ${meta()[9]}: player ${actor+1}, groups ${meta()[2]}/${meta()[3]}, remaining ${meta()[12]}/${meta()[13]}, foul ${meta()[5]}, phase ${meta()[0]}\n`);
}
assert.equal(meta()[0],4,'full game must end');assert.equal(meta()[6],4,'sample must end by legal eight, not early eight/resign');
const replay={schema:Math.min(physics,2),physics,rules:1,table,mode:'local',tick:meta()[18],operations:Array.from(new Float64Array(c.memory.buffer,c.match_records(),c.match_record_count()*10)).filter((_,i)=>i%10<stride),final:{meta:meta(),balls:balls()}};
if(physics>=2)replay.final.angular=Array.from(new Float64Array(c.memory.buffer,c.practice_angular(),48));
const fresh=(await WebAssembly.instantiate(module,{})).exports;fresh.match_reset_config(physics,table);
const fm=()=>Array.from(new Float64Array(fresh.memory.buffer,fresh.match_meta(),20));
for(let i=0;i<replay.operations.length;i+=stride){
    const [op,tick,actor,version,a,b,d,next]=replay.operations.slice(i,i+stride);
    while(fm()[18]<tick){assert.ok(fm()[0]>=1&&fm()[0]<=3);fresh.match_step();}
    assert.equal(fm()[18],tick);
    const result=op===1?fresh.match_ready(actor,a):op===2?fresh.match_shoot(actor,version,a,b,d):op===3?fresh.match_place(actor,version,a,b):fresh.match_resign(actor,version);
    assert.equal(result,1);assert.equal(fm()[8],next);
}
while(fm()[18]<replay.tick)fresh.match_step();
assert.deepEqual(fm(),replay.final.meta);assert.deepEqual(Array.from(new Float64Array(fresh.memory.buffer,fresh.practice_state(),80)),replay.final.balls);
mkdirSync(new URL('../docs/verification/replays/',import.meta.url),{recursive:true});
writeFileSync(new URL(`../docs/verification/replays/${name}.json`,import.meta.url),JSON.stringify(replay,null,2)+'\n');
const rows=[physics===1?[replay.tick,replay.operations.length/stride]:table===2?['v3',physics,table,replay.tick,replay.operations.length/stride]:['v2',physics,replay.tick,replay.operations.length/stride]];
for(let i=0;i<replay.operations.length;i+=stride) rows.push(replay.operations.slice(i,i+stride));
rows.push(replay.final.meta,replay.final.balls);if(physics>=2)rows.push(replay.final.angular);
writeFileSync(new URL(`../docs/verification/replays/${name}.txt`,import.meta.url),rows.map(row=>row.join(' ')).join('\n')+'\n');
console.log('PASS full local game ends on legal eight; fresh Wasm journal replay reproduces all final balls and metadata exactly');
