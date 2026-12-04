#!/usr/bin/env node
// A/B local CPU measurements. Keep the same fixture/options and alternate order.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index<0?undefined:args[index+1];};
if(!option('--baseline')||!option('--candidate'))throw Error('Provide compiled PhysicsBenchmark.js paths via --baseline and --candidate');
const modules={baseline:require(path.resolve(option('--baseline'))),candidate:require(path.resolve(option('--candidate')))};
const trials=[];
for(let trial=0;trial<3;trial++)for(const label of trial%2?['candidate','baseline']:['baseline','candidate']){
 const report=modules[label].runPhysicsBenchmark({samplesPerFixture:Number(option('--samples')||400),warmupStepsPerFixture:Number(option('--warmup')||32)});trials.push({trial,label,report});
}
const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
const summary=[20,60,100,160].map(count=>({fruitCount:count,...Object.fromEntries(['baseline','candidate'].map(label=>{
 const rows=trials.filter(t=>t.label===label).map(t=>t.report.rows.find(row=>row.targetFruitCount===count));
 return[label,{stepP50Median:median(rows.map(row=>row.stepMs.p50)),stepP95Median:median(rows.map(row=>row.stepMs.p95)),
  stepP95Trials:rows.map(row=>row.stepMs.p95),restoreP95Median:median(rows.map(row=>row.restoreMs.p95))}];
}))}));
const result={schema:1,kind:'watermelon-core-cpu-ab',runtime:process.version,baseline:path.resolve(option('--baseline')),
 candidate:path.resolve(option('--candidate')),
 baselineModuleSha256:crypto.createHash('sha256').update(fs.readFileSync(option('--baseline'))).digest('hex'),
 candidateModuleSha256:crypto.createHash('sha256').update(fs.readFileSync(option('--candidate'))).digest('hex'),
 baselineCoreModuleSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(path.dirname(path.resolve(option('--baseline'))),'WatermelonSimulation.js'))).digest('hex'),
 candidateCoreModuleSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(path.dirname(path.resolve(option('--candidate'))),'WatermelonSimulation.js'))).digest('hex'),summary,trials,
 scope:'Three alternating-order runs of identical configured mature-fruit fixtures (sample/warmup counts recorded in each report); CPU only, excludes rendering/network/history and device FPS. Short trial variation is reported; no universal performance claim.'};
if(option('--output'))fs.writeFileSync(option('--output'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
