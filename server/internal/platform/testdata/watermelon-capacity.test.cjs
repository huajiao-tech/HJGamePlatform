'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {quantile,distribution,dropX,coverageAccepted,dropInterval,recoveryRemoval,watchRows,watchSummary}=require('./watermelon-capacity.cjs');
test('nearest-rank percentiles retain unsorted raw samples and handle a long run',()=>{
  const samples=Array.from({length:200000},(_,i)=>200000-i);
  assert.equal(quantile(samples,.95),190000);assert.equal(quantile(samples,.99),198000);
  assert.equal(samples[0],200000);assert.equal(distribution(samples).max,200000);
  assert.deepEqual(distribution([]),{count:0,p50:null,p95:null,p99:null,max:null});
});
test('capacity requires every planned full-roster shake and a many-fruit wave',()=>{
  const coverage={fullRosterSampleRatio:1,roomsWithHighFruit:4,highFruitPlayerSeconds:100};
  const full={submitted:32,ack:{count:32},authorityShakeObservedPlayers:32,highFruitPlayers:20};
  const check=(waves,observers=[100,100])=>coverageAccepted(coverage,waves,32,4,observers,3);
  assert.equal(check([full,full,full]),true);
  assert.equal(check([full,{...full,submitted:31},full]),false);
  assert.equal(check([full,{...full,authorityShakeObservedPlayers:31},full]),false);
  assert.equal(check([full,full]),false);
  assert.equal(check(Array.from({length:3},()=>({...full,highFruitPlayers:10}))),false);
  assert.equal(check([full,full,full],[100,0]),false);
});
test('drop policy stays legal and selects a lower surface without changing the checkpoint',()=>{
  const cp={currentLevel:0,drops:0,fruits:[{level:0,x:10,y:100}]}, before=JSON.stringify(cp);
  const x=dropX(cp,[{radius:10}],100);
  assert(x>=10&&x<=90);assert(x>=30);assert.equal(JSON.stringify(cp),before);
});
test('pile policy slows a tall board and uses only ordinary available hammers',()=>{
  const cp={ticks:200,shakeUntilTick:132,shakeProtected:true,removeRemaining:3,pendingRemoval:null,
    currentLevel:0,drops:0,fruits:[{id:7,level:0,x:607,y:610},{id:8,level:0,x:550,y:100}]}, before=JSON.stringify(cp), defs=[{radius:20}];
  assert.equal(recoveryRemoval(cp,defs),7);assert.equal(JSON.stringify(cp),before);
  const dense={...cp,fruits:Array.from({length:17},(_,i)=>({id:i+10,level:0,x:20+544*i/16,y:680}))};
  assert.equal(dropInterval(dense,defs),90000);assert.equal(recoveryRemoval(dense,defs),10);
  for(const patch of [{removeRemaining:0},{pendingRemoval:{id:7}},
    {shakeUntilTick:201},{fruits:[{id:8,level:0,x:550,y:100}]}])assert.equal(recoveryRemoval({...cp,...patch},defs),null);
  assert.equal(dropInterval({...cp,fruits:[{id:8,level:0,x:550,y:100}]},defs),650);
});

test('watch probe keeps one outcome per acknowledged action and assigned viewer',()=>{
  const key=JSON.stringify(['match','owner',2,12,'drop']);
  const baseline=JSON.stringify(['match','owner']);
  const time=(mono,subscriptionId)=>({mono,wall:1000+mono,subscriptionId});
  const viewer=(uid,received,applied,snapshot,subscriptionId='watch-1')=>({subscriptionId,viewer:{uid,
    watchActions:new Map(received===null?[]:[[key,{received:time(received,'watch-2'),applied:applied===null?null:time(applied)}]]),
    watchBaselines:new Map(snapshot===null?[]:[[baseline,[{...time(snapshot),sequence:2}]]])}});
  const viewers=[viewer('played',15,30,null),viewer('reset',null,null,40),viewer('late',99,101,null),
    viewer('stale',9,11,null),viewer('unsubscribed',null,null,null,null)];
  const accepted={operationId:'accepted',roomId:'room',matchId:'match',target:'owner',actionSeq:2,tick:12,kind:'drop',key,
    sentAtMs:1010,sentMonoMs:10,ackedMonoMs:13,viewers};
  const noAck={...accepted,operationId:'rejected',ackedMonoMs:undefined};
  const lateAck={...accepted,operationId:'late',ackedMonoMs:101};
  const rows=watchRows(new Map([['accepted',accepted],['rejected',noAck],['late',lateAck]]),100);
  assert.deepEqual(rows.map(({status})=>status),['applied','baseline_covered','timed_out_before_apply','timed_out_before_receive','not_watching_at_send']);
  assert.equal(rows[0].sendToReceiveMs,5);
  assert.equal(rows[0].receiveToApplyMs,15);
  assert.equal(rows[0].elapsedMs,20);
  assert.equal(rows[0].recoveredSubscription,true);
  assert.equal(rows[1].baselineActionSeq,2);
  assert.equal(rows[2].followupMs,90);
  assert.equal(rows[3].receivedAtMs,null);
  const report=watchSummary(rows,viewers.map(({viewer:{uid:watcher}})=>({roomId:'room',watcher})));
  assert.deepEqual([report.expected,report.received,report.applied,report.baselineCovered,report.timedOutBeforeReceive,
    report.timedOutBeforeApply,report.notWatchingAtSend,report.observedWatchers],[4,2,1,1,1,1,1,1]);
  assert.equal(report.byObserver[0].applied,1);
  assert.equal(report.sendToApply.p99,20);
});
