const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const moduleOut={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts/OnlinePresentation.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{module:moduleOut,exports:moduleOut.exports});
const {resultText,onlineHelp,OnlineProgressPrompt}=moduleOut.exports;
const room={phase:'waiting',seats:['alice','bob'],ready:[false,false],profiles:[{nickname:'小甲'},null]};
assert.match(onlineHelp(room,-1,'connected',false,true),/观看/);
assert.match(onlineHelp({...room,seats:['','']},-1,'connected',false,true),/加入座位/);
assert.match(onlineHelp({...room,ready:[true,true]},1,'connected',false,true),/等待队长/);
assert.match(onlineHelp({...room,ready:[true,true]},0,'connected',false,true),/点击开局/);
assert.ok(!onlineHelp(room,0,'connected',false,true).includes('回车'));
assert.match(onlineHelp(room,0,'reconnecting',false,true),/连接恢复/);
for(const [reason,text] of [['leave','退出'],['disconnect','断线超时'],['resign','认输']]){
 const ended={...room,phase:'finished',seats:['',''],profiles:[null,null],result:{winner:'alice',loser:'bob',reason}};
 assert.match(resultText(ended,'alice'),/^你获胜/);
 assert.ok(resultText(ended,'viewer').includes('玩家 alice获胜') && resultText(ended,'viewer').includes(text));
 assert.ok(!resultText(ended,'viewer').includes('等待入座获胜'));
 assert.match(onlineHelp(ended,-1,'connected',false,true),/新的对局/);
}
console.log('PASS online spectator/readiness/connection help and immutable result identities after seat departure');

const aim={...room,phase:'aim',snapshot:{rules:{turn:0}}};
assert.match(onlineHelp(aim,1,'connected',false,true,true),/等待对方出杆/);
assert.match(onlineHelp(aim,0,'connected',false,true,true),/下拉球杆/);
assert.match(onlineHelp(aim,0,'connected',false,true,false),/长按蓄力/);
assert.match(onlineHelp({...aim,phase:'placement'},1,'connected',false,true,true),/等待对方放置白球/);

const progressRoom=(phase,turn=0,group0=0,group1=0,matchId='m1')=>({
    id:'room',matchId,revision:1,phase,snapshot:{rules:{turn,group0,group1}},
});
const prompt=new OnlineProgressPrompt();
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',100),'轮到你了');
assert.equal(prompt.observe({...progressRoom('aim'),revision:2},0,'connected',1500),'轮到你了');
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',2100),'','duplicate sync does not restart timer');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',2200),'你击打单色球！');
assert.equal(prompt.observe(progressRoom('playing',1,2,1),0,'connected',2300),'','future playing snapshot must not announce turn or group');
assert.equal(prompt.observe(progressRoom('aim',1,1,2),0,'connected',2400),'等待对方击打');
assert.equal(prompt.observe(progressRoom('placement',1,1,2),0,'connected',2500),'等待对方摆球');
assert.equal(prompt.observe(progressRoom('placement',0,1,2),0,'connected',2600),'请摆白球，松手确认');
prompt.notify('出杆失败\n请重试',2700);
assert.equal(prompt.observe(progressRoom('playing',0,1,2),0,'connected',2800),'出杆失败');
assert.equal(prompt.observe(progressRoom('playing',0,1,2),0,'connected',4700),'');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'reconnecting',4800),'连接中断，正在恢复');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',4900),'轮到你了');
assert.equal(prompt.observe(progressRoom('aim',0,1,2,'m2'),0,'connected',5000),'你击打单色球！');
assert.equal(prompt.observe(progressRoom('aim',0,1,2,'m2'),1,'connected',5100),'等待对方击打');
assert.equal(prompt.observe(progressRoom('aim',1,1,2,'m2'),1,'connected',5200),'你击打双色球！');
assert.equal(prompt.observe(progressRoom('aim',1,1,2,'m2'),-1,'connected',5300),'玩家 2 击打');
assert.equal(prompt.observe(progressRoom('finished',1,1,2,'m2'),-1,'connected',5400),'');
prompt.reset();
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',5500),'轮到你了');
console.log('PASS native central prompts: phases, groups, duplicate sync, 2s expiry, errors, reconnect, spectator and session reset');

prompt.reset();
prompt.observe(progressRoom('aim'),0,'connected',0);
prompt.notifyStreak(2,100);
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',100),'2连杆');
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',2099),'2连杆');
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',2100),'','notice expires without extending on repeated sync');
prompt.notifyStreak(3,2200);
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',2200),'3连杆');
prompt.notify('出杆失败',2300);
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',2400),'出杆失败');
assert.equal(prompt.observe(progressRoom('aim'),0,'connected',4400),'','error discards rather than queues the streak');
for (const [phase,turn,seat,connection] of [
    ['placement',0,0,'connected'],['aim',1,0,'connected'],['aim',0,-1,'connected'],
    ['playing',0,0,'connected'],['finished',0,0,'connected'],['aim',0,0,'reconnecting'],
]) {
    prompt.reset();prompt.observe(progressRoom('aim'),0,'connected',0);prompt.notifyStreak(2,100);
    assert.ok(!prompt.observe(progressRoom(phase,turn),seat,connection,200).includes('连杆'));
    assert.ok(!prompt.observe(progressRoom('aim'),0,'connected',300).includes('连杆'),'suppressed notices are not replayed');
}
prompt.reset();prompt.observe(progressRoom('aim'),0,'connected',0);prompt.notifyStreak(2,100);prompt.clearStreak();
assert.ok(!prompt.observe(progressRoom('aim'),0,'connected',200).includes('连杆'),'visibility teardown clears notice');
console.log('PASS streak prompt: 2s duration, replacement, own-turn visibility and critical-message priority');

prompt.reset();
prompt.observe(progressRoom('aim'),0,'connected',0);
prompt.observe(progressRoom('playing',0,1,2),0,'connected',100);
prompt.notify('服务器球位无法恢复，请重新同步',200);
prompt.notifyStreak(2,200);
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',200),'服务器球位无法恢复',
    'first group assignment cannot replace an active restoration error with a streak');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',2199),'服务器球位无法恢复',
    'ordinary state changes preserve the original error expiry');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',2200),'你击打单色球！');
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',4200),'',
    'a suppressed streak is discarded rather than replayed after the error');
prompt.notifyStreak(3,4300);
assert.equal(prompt.observe(progressRoom('aim',0,1,2),0,'connected',4300),'3连杆',
    'an expired error does not suppress a later successful stroke');
console.log('PASS restoration error priority: first group assignment, expiry, discarded streak and later successful stroke');

// The authority callback can fail before any frame renders the new context.
for (const boundary of ['first-state','new-match','seat-change','reconnect','renewal']) {
    for (const phase of ['aim','placement','playing']) {
        const p=new OnlineProgressPrompt();
        if(boundary!=='first-state')p.observe(progressRoom('aim'),0,'connected',0);
        if(boundary==='reconnect')p.observe(progressRoom('aim'),0,'reconnecting',50);
        const seat=boundary==='seat-change'?1:0;
        const next=progressRoom(phase,seat,1,2,boundary==='new-match'?'m2':'m1');
        p.observe(next,seat,'synchronizing',100);
        p.notify('服务器球位无法恢复，请重新同步',200);
        p.notifyStreak(2,200);
        assert.equal(p.observe(next,seat,'connected',200),'服务器球位无法恢复',`${boundary}/${phase}: fresh error survives connection completion`);
        assert.equal(p.observe(next,seat,'connected',2199),'服务器球位无法恢复');
        assert.ok(!p.observe(next,seat,'connected',2200).includes('无法恢复'),'expiry uses notification time rather than the first rendered frame');
        assert.ok(!p.observe(next,seat,'connected',2200).includes('连杆'),'discarded streak never reappears');
    }
}
for (const boundary of ['new-match','seat-change','reconnect']) {
    const p=new OnlineProgressPrompt();p.observe(progressRoom('aim'),0,'connected',0);
    p.notify('上一状态的错误',100);
    const next=progressRoom('aim',boundary==='seat-change'?1:0,1,2,boundary==='new-match'?'m2':'m1');
    const seat=boundary==='seat-change'?1:0;
    if(boundary==='reconnect')p.observe(next,seat,'reconnecting',150);
    assert.ok(!p.observe(next,seat,'connected',200).includes('上一状态'),'old errors do not cross context boundaries');
}
for (const phase of ['waiting','finished']) {
    const p=new OnlineProgressPrompt();p.observe(progressRoom('aim'),0,'connected',0);
    p.notify('出杆失败',100);p.notifyStreak(2,100);
    assert.equal(p.observe(progressRoom(phase),0,'connected',200),'');
    assert.ok(!p.observe(progressRoom('aim'),0,'connected',300).includes('失败'),'closed phases discard the old error');
}
console.log('PASS prompt context matrix: fresh/old errors, first state, new match, seat change, reconnect, renewal, aim/placement/playing and closed phases');

{
    const p=new OnlineProgressPrompt(),next=progressRoom('aim',0,1,2);
    p.observe(next,0,'connected',0);p.observe(next,0,'synchronizing',100);
    p.notifyStreak(2,200);
    assert.equal(p.observe(next,0,'connected',200),'2连杆','a fresh settled streak also survives synchronization completion');
    p.notify('服务器球位无法恢复',300);p.notify('正在更新登录状态',400,'connection');
    assert.equal(p.observe(next,0,'connected',400),'服务器球位无法恢复','soft credential renewal cannot replace a current gameplay error');
    p.observe(next,0,'synchronizing',500);p.notify('正在更新登录状态',600,'connection');
    assert.ok(!p.observe(next,0,'connected',700).includes('更新登录'),'connected dismisses stale credential notices');
    p.notify('服务器球位无法恢复',800);p.reset();
    assert.ok(!p.observe(next,0,'connected',900).includes('无法恢复'),'session reset clears every notification slot');
}
console.log('PASS synchronization completion: preserves new streak/errors, clears login notices and resets the session');
