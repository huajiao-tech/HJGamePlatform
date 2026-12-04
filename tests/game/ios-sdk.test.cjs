const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    const output = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    const module={exports:{}};
    vm.runInNewContext(output,{module,exports:module.exports,console,setTimeout,clearTimeout,require:id=>load(id.replace('./',''))});
    return cache[name]=module.exports;
}
const {NetworkSession,validateNetworkConfig}=load('NetworkSession');
const {SIMULATION_ID}=load('SimulationIdentity');
const config={hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-fixed',generation:1,endpoint:'wss://localhost:8788/v2/ws',roomId:'sdk-test',token:'test-only',expectedUserId:'alice'};
const waiting={schema:1,versions:{protocol:1,physics:4,rules:1,table:3,simulationId:SIMULATION_ID},id:config.roomId,matchId:'m-11111111111111111111111111111111',revision:1,turnId:0,
    seats:['',''],ready:[false,false],phase:'waiting',snapshot:null,trajectory:null,playbackStartMs:0,playbackEndMs:0,deadlineMs:0};
class Socket {
    readyState=1; sent=[];
    send(raw){this.sent.push(JSON.parse(raw));}
    close(code){this.closeCode=code;this.readyState=3;}
    latest(){return this.sent.at(-1);}
    respond(type,fields={},request=this.latest()){this.onmessage({data:JSON.stringify({type,protocol:2,hostContract:2,requestId:request?.requestId,serverTimeMs:100000,...fields})});}
    authenticate(fields={}){this.respond('authenticated',{userId:'alice',roomId:config.roomId,expiresAt:400000,mode:{protocol:1,physics:4,rules:1,table:3,simulationId:SIMULATION_ID},matchId:waiting.matchId,revision:1,...fields});}
    auth(fields={}){this.onopen();this.authenticate(fields);}
}
async function scenario(run,changes={}) {
    const sockets=[],events=[];
    const s=new NetworkSession({...config,...changes},e=>events.push(e),()=>{const ws=new Socket();sockets.push(ws);return ws;},()=>100000);
    try {await run(s,sockets,events);} finally {s.destroy(false);}
}
async function main() {
    // Both new-room and existing-room entry stay unseated until authoritative join.
    await scenario(async(s,sockets,events)=>{
        const ws=sockets[0];ws.auth();
        assert.equal(ws.latest().type,'watch');assert.equal(ws.latest().roomId,config.roomId);
        assert.equal(s.connection,'synchronizing');assert(!events.some(e=>e.state==='connected'));
        ws.respond('state',{state:waiting});assert.equal(s.connection,'connected');assert.equal(s.seat,-1);
        assert(!ws.sent.some(m=>m.type==='create'||m.type==='command'));
        await assert.rejects(s.command('ready',{ready:true}),/not_ready/);
        const join=s.command('join');assert.equal(ws.latest().command.kind,'join');
        ws.respond('ack',{ack:{operationId:ws.latest().command.operationId,acceptedRevision:2}});await join;
        assert.equal(s.seat,-1,'ACK is not a committed seat change');
        const seated={...waiting,revision:2,seats:['alice','bob']};
        ws.respond('state',{state:seated},null);assert.equal(s.seat,0);
        const ready=s.command('ready',{ready:true});assert.equal(ws.latest().command.ready,true);
        ws.respond('ack',{ack:{operationId:ws.latest().command.operationId,acceptedRevision:2}});await ready;
        assert.equal(s.room.ready[0],false,'ready ACK does not manufacture player state');
        const prepared={...seated,revision:3,ready:[true,true]};ws.respond('state',{state:prepared},null);
        const start=s.command('start');assert.equal(ws.latest().command.kind,'start');
        ws.respond('ack',{ack:{operationId:ws.latest().command.operationId,acceptedRevision:2}});await start;
        assert.equal(s.room.phase,'waiting','start ACK does not manufacture match state');
        const leave=s.command('leave');assert.equal(ws.latest().command.kind,'leave');
        ws.respond('ack',{ack:{operationId:ws.latest().command.operationId,acceptedRevision:2}});await leave;
        ws.respond('state',{state:{...prepared,revision:4,seats:['','bob'],ready:[false,true]}},null);
        assert.equal(s.seat,-1);assert.equal(s.connection,'connected','explicit leave retains observation');
    });
    await scenario((s,sockets,events)=>{
        let ws=sockets[0];ws.auth();
        const existing={...waiting,revision:8,seats:['bob','carol']};ws.respond('state',{state:existing});
        assert.equal(s.seat,-1);assert.equal(s.room.matchId,existing.matchId);
        s.synchronize();assert.equal(ws.latest().type,'watch');ws.respond('state',{state:existing});
        s.updateToken('renewed-test-only');ws=sockets[1];ws.onopen();assert.equal(ws.latest().type,'auth');ws.authenticate({expiresAt:500000});
        assert.equal(ws.latest().type,'watch');ws.respond('state',{state:existing});
        const oldReceive=ws.onmessage;ws.onerror();s.synchronize();ws=sockets[2];ws.auth();
        assert.equal(ws.latest().type,'watch');ws.respond('state',{state:existing});
        const count=events.length;oldReceive({data:'not-json'});assert.equal(events.length,count);
        assert.equal(s.room.revision,8);assert.equal(s.room.matchId,existing.matchId);
        ws.respond('state',{state:{...waiting,revision:7}},null);assert.equal(s.room.revision,8,'late state cannot roll back');
        // Only the server can publish the next waiting match after finished/empty entry.
        ws.respond('state',{state:{...waiting,matchId:'m-22222222222222222222222222222222',revision:9}},null);assert.equal(s.room.matchId,'m-22222222222222222222222222222222');
        assert(!sockets.some(socket=>socket.sent.some(m=>m.type==='create'||m.type==='command')));
        const late=ws.onmessage,before=events.length;s.destroy(false);s.destroy(false);
        assert.equal(ws.closeCode,3000,'iOS view destruction must not release a seat');
        late({data:'not-json'});assert.equal(events.length,before);
    });
    for (const code of ['not_found','forbidden','invalid_request']) await scenario((s,sockets,events)=>{
        const ws=sockets[0];ws.auth();ws.respond('error',{code});
        assert.equal(s.connection,'error');assert(events.some(e=>e.code===code));
        assert(!events.some(e=>e.state==='connected'));assert.equal(ws.sent.length,2,'no create fallback on enter failure');
    });
    await scenario((s,sockets,events)=>{
        const ws=sockets[0];ws.onopen();ws.respond('error',{code:'unauthenticated'});
        assert.equal(s.connection,'credential-required');assert(events.some(e=>e.type==='credential-required'));
        assert.equal(ws.sent.length,1);assert(!events.some(e=>e.state==='connected'));
    });
    for (const fields of [{userId:'mallory'},{roomId:'other-room'}]) await scenario((s,sockets,events)=>{
        sockets[0].auth(fields);assert.equal(s.connection,'error');assert.equal(sockets[0].sent.length,1);
        assert(events.some(e=>e.code==='invalid_authenticated_identity'));
    });
    // A module without native prediction does not negotiate billiards computation identity.
    await scenario((s,sockets,events)=>{
        const ws=sockets[0];ws.auth({mode:undefined});
        assert.equal(ws.latest().type,'watch');assert.equal(s.connection,'synchronizing');
        assert(!events.some(e=>e.code==='unsupported_game_version'));
        const probe={...waiting,versions:undefined};ws.respond('state',{state:probe});assert.equal(s.connection,'connected');
        ws.respond('state',{state:{...probe,revision:2,phase:'aim'}});assert.equal(s.connection,'error','probe cannot enter billiards play phases');
    },{module:'lobby-probe',mgId:'1002'});
    // Explicit host departure differs from a transient detach, even with an
    // outstanding command. No subsequent callback may rejoin the old session.
    await scenario(async(s,sockets,events)=>{
        const ws=sockets[0];ws.auth();ws.respond('state',{state:{...waiting,seats:['alice','bob']}});
        const pending=s.command('ready',{ready:true});
        const late=ws.onmessage,before=events.length;
        s.destroy(true);s.destroy(false);
        await assert.rejects(pending,/session_destroyed/);
        assert.equal(ws.closeCode,3001);
        late({data:'not-json'});assert.equal(events.length,before);
        s.synchronize();assert.equal(sockets.length,1,'closed session must not reconnect');
    });
    for(const change of [{entry:'create'},{readOnlyObservation:true},{expectedUserId:undefined}])assert.throws(()=>validateNetworkConfig({...config,...change}),/invalid_network_config/);
    validateNetworkConfig({...config,expectedUserId:'用户/👩‍💻',roomId:'房间/一'});
    const {PlatformBridge}=load('PlatformBridge');
    const actions=[],bridge=new PlatformBridge({load:c=>actions.push(['load',c]),ticket:t=>actions.push(['ticket',t]),command:(k,p)=>actions.push([k,p]),sync:()=>actions.push(['sync']),destroy:()=>actions.push(['destroy'])});
    const context={generation:1,environment:'test',appId:'app-a',mgId:'1001',roomId:config.roomId,userId:'alice',sessionId:'session-a'};
    const message=(type,payload={},ctx=context)=>({schema:2,type,context:ctx,payload});
    assert.equal(bridge.dispatch(message('load',config)),true);
    assert.equal(bridge.dispatch(message('load',config)),false,'second load must destroy first');
    for(const key of Object.keys(context))assert.equal(bridge.dispatch(message('sync',{}, {...context,[key]:key==='generation'?2:'wrong'})),false,key);
    assert.equal(bridge.dispatch(message('ticket',{token:'replacement',expire_date:500000})),true);
    assert.equal(bridge.dispatch(message('destroy')),true);assert.equal(bridge.event({type:'state'}),undefined);
    assert.equal(bridge.dispatch(message('load',config)),false,'destroyed generation cannot return');
    assert.equal(bridge.dispatch(message('load',{...config,generation:2},{...context,generation:2})),true);
    let failed=true;const rollback=new PlatformBridge({load:()=>{if(failed)throw Error('load');},destroy:()=>{},ticket:()=>{},command:()=>{throw Error('full');},sync:()=>{}});
    assert.equal(rollback.dispatch(message('load',config)),false);assert.equal(rollback.context,undefined);
    failed=false;assert.equal(rollback.dispatch(message('load',{...config,generation:2},{...context,generation:2})),true);
    assert.equal(rollback.dispatch(message('command',{kind:'join',payload:{}},{...context,generation:2})),false,'failed local delivery is not accepted');
    // Test the actual native transport adapter, without Cocos or live networking.
    const calls=[],global={billiardsHost:(...args)=>calls.push(args)};
    vm.runInNewContext(fs.readFileSync(path.join(root,'ios/sdk/Resources/bootstrap.js'),'utf8'),{globalThis:global});
    const socket=global.billiardsSDKSocket(config.endpoint),id=calls[0][1];let received=0;
    socket.onmessage=e=>{assert.equal(e.data,'payload');received++;};assert.throws(()=>socket.send('early'),/socket_not_open/);
    global.billiardsSDKSocketEvent(id,'open',{});socket.send('message');assert.equal(calls.at(-1)[0],'socketSend');
    global.billiardsSDKSocketEvent(id,'message','payload');assert.equal(received,1);
    socket.close(3000);global.billiardsSDKSocketEvent(id,'message','payload');assert.equal(received,1);
    assert.equal(calls.at(-1)[2],3000);
    const exiting=global.billiardsSDKSocket(config.endpoint),exitID=calls.at(-1)[1];
    global.billiardsSDKSocketEvent(exitID,'open',{});exiting.close(3001);
    assert.equal(calls.at(-1)[2],3001,'native adapter preserves explicit host-exit intent');
    console.log('PASS V2 shared transport, scoped bridge, explicit actions, renewal/reconnect and detach');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
