import assert from 'node:assert/strict';
import { instantiateBilliardsWasm } from './instantiate-billiards-wasm.mjs';
const c = instantiateBilliardsWasm();
assert.equal(c.practice_version(), 2);
for (const physics of [1,2]) for (let i = 0; i < 40; i++) {
    c.practice_reset_version(physics);
    assert.equal(c.practice_shoot(NaN, 1, .5), 0);
    assert.equal(c.practice_shoot(Math.sin(i*.13), Math.cos(i*.13), .15+.85*(i%7)/6), 1);
    assert.equal(c.practice_shoot(0, 1, 1), 0);
    let steps = 0;
    while(c.practice_moving() && steps++ < 12000) {
        c.practice_step(); assert.equal(c.practice_fault(), 0);
        assert.ok(new Float64Array(c.memory.buffer, c.practice_state(), 80).every(Number.isFinite));
    }
    assert.equal(c.practice_moving(), 0);
}
const energy=()=>{
    const b=new Float64Array(c.memory.buffer,c.practice_state(),80),w=new Float64Array(c.memory.buffer,c.practice_angular(),48);
    let result=0;
    for(let i=0;i<16;i++)if(b[i*5+4]){
        result+=b[i*5+2]**2+b[i*5+3]**2;
        const radius=new Float64Array(c.memory.buffer,c.practice_table_geometry(),128)[3];
        for(let j=0;j<3;j++)result+=.4*radius**2*w[i*3+j]**2;
    }
    return result;
};
for(let i=0;i<60;i++){
    // The monotonic-energy check belongs to the historical physics 2 model.
    assert.equal(c.practice_reset_version(2),1);assert.equal(c.practice_shoot_spin(0,1,.5,1,1),0);
    assert.equal(c.practice_shoot_spin(0,1,.5,NaN,0),0);
    assert.equal(c.practice_shoot_spin(i%3?Math.cos(i*.47):0,i%3?Math.sin(i*.47):1,.05+.95*(i%9)/8,.9*Math.cos(i*.7),.9*Math.sin(i*.7)),1);
    let steps=0;
    while(c.practice_moving()&&steps++<12000){const before=energy();c.practice_step();assert.equal(c.practice_fault(),0);assert.ok(energy()<=before+1e-9,'total energy gain');
        assert.ok(new Float64Array(c.memory.buffer,c.practice_angular(),48).every(Number.isFinite));}
    assert.equal(c.practice_moving(),0);
}
console.log('PASS Wasm ABI 2; 40 neutral replays each in physics 1/2, 60 spin/energy/settling samples, invalid/repeated input rejection');
for(const power of [.02,.1,.25,.5,.75,1]){
    c.practice_reset_config(4,3);
    const b=new Float64Array(c.memory.buffer,c.practice_state(),80);
    for(let i=5;i<80;i++)b[i]=0;
    assert.equal(c.practice_shoot(0,1,power),1);
    const expected=power*3.8+(power>.5?10.8*(power-.5)**2:0);
    assert.ok(Math.abs(b[3]-expected)<1e-12);
}
for(let sample=0;sample<48;sample++){
    c.match_reset_config(4,3);c.match_ready(0,1);c.match_ready(1,1);
    const meta=new Float64Array(c.memory.buffer,c.match_meta(),20);
    const angle=(sample%9-4)*.025,tip=sample*.61;
    assert.equal(c.match_shoot_spin(0,meta[8],Math.sin(angle),Math.cos(angle),.3+.7*(sample%5)/4,.95*Math.cos(tip),.95*Math.sin(tip)),1);
    let ticks=0;
    while(new Float64Array(c.memory.buffer,c.match_meta(),20)[0]===2&&ticks++<12000){
        const before=energy();c.match_step();assert.equal(c.practice_fault(),0);assert.ok(energy()<=before+1e-8,'physics-4 contact adds energy');
    }
    assert.ok(![2,5].includes(new Float64Array(c.memory.buffer,c.match_meta(),20)[0]));
}
console.log('PASS Wasm physics 4: light/strong speed curve and 48 dense spin breaks, energy and bounded settling');
