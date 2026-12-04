import {jsonRequest,parseRoom,PlatformClient} from './platform-client.js';
import {BilliardsAdapter} from './adapters/billiards.js';
import {RuntimeAdapter} from './adapters/runtime.js';
import {RoomPoller} from './directory.js';
const $=id=>document.getElementById(id);let config,user,room,client,busy=false,rooms=[],healthy=false,games=[];
const gameIDs=()=>games.map(g=>g.mg_id);
const gameName=id=>games.find(g=>g.mg_id===id)?.name||'游戏';
const status=text=>{$('status').textContent=text;};
const fail=e=>{$('error').textContent=({demo_room_closed:'房间已关闭，请选择其他房间',demo_room_not_found:'房间已不存在，请刷新列表',demo_reset:'服务已重启，请刷新列表',demo_capacity:'Demo 容量已满，请稍后重试'})[e.message]||e.message+(e.requestId?' · '+e.requestId:'');};
function buttons(disabled){for(const id of ['create','join','leave','close'])$(id).disabled=disabled;$('close').hidden=!!config?.owner_only_close&&room?.created_by!==user;for(const b of $('room-list').querySelectorAll('[data-room-action]'))b.disabled=disabled||!healthy||b.dataset.closed==='true';}
async function action(fn){if(busy)return;busy=true;buttons(true);$('error').textContent='';try{await fn();}catch(e){fail(e);}finally{busy=false;buttons(false);}}
function showRoom(){
  document.body.classList.toggle('in-room',Boolean(room));
  $('lobby').hidden=!!room;
  $('room').hidden=!room;
  $('game').hidden=!room;
  $('room-id').textContent=room?.room_id||'';
  $('copy-fallback').hidden=true;
  $('copy-status').textContent='';
  if(room)directory.stop();else if(config)directory.start();
}
function element(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
async function copy(text){
  $('copy-fallback').hidden=true;
  try{
    await navigator.clipboard.writeText(text);
    $('copy-status').textContent='已复制';
  }catch{
    $('copy-status').textContent='请手动复制';
    $('copy-fallback').hidden=false;
    $('copy-value').value=text;
    $('copy-value').focus();
    $('copy-value').select();
  }
}
function renderRooms(){
  const list=$('room-list');list.replaceChildren();
  if(!rooms.length){list.append(element('p','还没有房间，创建一个邀请朋友加入吧。','empty'));return;}
  for(const r of rooms){
    const card=element('article',undefined,'room-card');card.dataset.roomId=r.room_id;card.setAttribute('aria-label','房间 '+r.room_id);
    const heading=element('div',undefined,'card-heading');heading.append(element('strong',gameName(r.mg_id)+(r.created_by===user?' · 我创建的房间':'')),element('span',r.state==='open'?'开放':'关闭中','room-state'+(r.state==='closing'?' closing':'')));
    const actions=element('div',undefined,'card-actions');
    const button=(label,handler,kind)=>{const b=element('button',label,kind);b.onclick=handler;b.dataset.roomAction='true';b.dataset.closed=String(r.state!=='open');actions.append(b);return b;};
    button('加入房间',()=>void action(()=>enter(r.room_id)));
    button('复制邀请',()=>void copy(config.public_origin+'/demo/?mg_id='+r.mg_id+'&room_id='+encodeURIComponent(r.room_id)));
    if(!config.owner_only_close||r.created_by===user)button(r.state==='closing'?'关闭中…':'关闭房间',()=>void action(()=>closeRoom(r)),'danger');
    card.append(heading,element('p',r.room_id,'room-code'),element('p',`${r.member_count} 名成员 · ${new Date(r.created_at).toLocaleTimeString()}`,'room-meta'),actions);list.append(card);
  }
  buttons(busy);
}
function validateDirectory(data){
  if(!data?.boot_id||!Array.isArray(data.rooms)||data.rooms.length>128)throw new Error('房间列表响应无效');
  const seen=new Set();for(const r of data.rooms){if(!r||!gameIDs().includes(r.mg_id)||parseRoom(r.room_id,config.public_origin,gameIDs())!==r.room_id||!r.room_id?.startsWith('d-'+data.boot_id+'-')||seen.has(r.room_id)||!['open','closing'].includes(r.state)||!Number.isSafeInteger(r.member_count)||r.member_count<0||!Number.isSafeInteger(r.created_at)||r.created_at<=0)throw new Error('房间列表响应无效');seen.add(r.room_id);}
}
const directory=new RoomPoller({
  load:async()=>{
    const data=await jsonRequest('/demo/api/rooms',null,{method:'GET'});validateDirectory(data);let fresh;
    if(data.boot_id!==config.boot_id){fresh=await jsonRequest('/demo/api/bootstrap',{user_id:user});if(fresh.user_id!==user||fresh.boot_id!==data.boot_id||['app_id','app_key','environment','public_origin','platform_origin'].some(k=>fresh[k]!==config[k]))throw new Error('Demo 正在重启，请刷新列表');}
    return {data,fresh};
  },
  onData:({data,fresh})=>{if(fresh)config=fresh;healthy=true;const changed=JSON.stringify(rooms)!==JSON.stringify(data.rooms);rooms=data.rooms;if(changed||!$('room-list').childElementCount)renderRooms();buttons(busy);$('list-status').textContent=`${rooms.length} 间房 · 更新于 ${new Date().toLocaleTimeString()}`;$('refresh').disabled=false;},
  onError:e=>{healthy=false;buttons(busy);$('list-status').textContent='刷新失败：'+e.message+'，可手动重试';$('refresh').disabled=false;}
});
$('refresh').onclick=()=>{if(directory.pending===directory.generation)return;$('refresh').disabled=true;$('list-status').textContent='正在刷新…';void directory.refresh();};
addEventListener('visibilitychange',()=>{if(!document.hidden)void directory.refresh();});
async function enter(join, invitedGame){
  if(client)throw new Error('请先退出当前房间');status(join?'正在加入房间':'正在创建房间');
  const id=join?parseRoom(join,config.public_origin,gameIDs()):null;
  const game=join?.includes('://')?new URL(join).searchParams.get('mg_id'):invitedGame;
  if(id&&game&&(await jsonRequest('/demo/api/rooms/'+id,null,{method:'GET'})).mg_id!==game)throw new Error('邀请游戏与房间不匹配');
  room=id?await jsonRequest('/demo/api/rooms/'+id+'/join',{user_id:user}):await jsonRequest('/demo/api/rooms',{user_id:user,mg_id:$('game-select').value,request_id:'create-'+crypto.randomUUID()});
  showRoom();const adapter=room.mg_id==='20000001'?new BilliardsAdapter($('game')):new RuntimeAdapter($('game'));
  const controller=new PlatformClient(config,user,adapter,status);client=controller;$('leave').disabled=false;
  try{await controller.start(room);}catch(e){const cancelled=controller.abort?.signal.aborted&&e.name==='AbortError';if(client!==controller)return;try{await controller.stop();client=undefined;room=undefined;showRoom();}catch{}if(!cancelled)throw e;}
}
$('create').onclick=()=>action(()=>enter());$('join').onclick=()=>action(()=>enter($('room-input').value));
const leave=async()=>{const controller=client;if(!controller)return;await controller.stop();if(client===controller){client=undefined;room=undefined;showRoom();}};
$('leave').onclick=()=>{if(busy&&client){$('leave').disabled=true;void leave().catch(fail);}else void action(leave);};
function confirmClose(id){return new Promise(resolve=>{const dialog=$('close-confirm');$('close-target').textContent=id;const done=value=>{dialog.close();resolve(value);};$('close-cancel').onclick=()=>done(false);$('close-accept').onclick=()=>done(true);dialog.oncancel=event=>{event.preventDefault();done(false);};dialog.showModal();});}
async function closeRoom({room_id:id,mg_id:gameID}){
  if(!await confirmClose(id))return;
  status('正在关闭房间');let result=await jsonRequest('/demo/api/rooms/'+id+'/close',{user_id:user});const deadline=Date.now()+60000;
  while(result.state==='closing'&&Date.now()<deadline){void directory.refresh();await new Promise(r=>setTimeout(r,1000));result=await jsonRequest('/demo/api/rooms/'+id,null,{method:'GET'});}
  if(result.room_id!==id||result.mg_id!==gameID||result.state!=='closed'||!result.close_operation_id||!Number.isSafeInteger(result.closed_at)||result.closed_at<=0)throw new Error('尚未确认平台关闭事实，请刷新后重试');
  const wasLobby=directory.active;
  if(room?.room_id===id){await client.stop({roomClosed:true});client=undefined;room=undefined;showRoom();}
  rooms=rooms.filter(r=>r.room_id!==id);renderRooms();status('房间已关闭');if(wasLobby){directory.stop();directory.start();}
}
$('close').onclick=()=>action(()=>closeRoom(room));
$('copy-id').onclick=()=>void copy(room.room_id);
$('copy-link').onclick=()=>void copy(config.public_origin+room.invite_path);
$('copy-dismiss').onclick=()=>{$('copy-fallback').hidden=true;};
addEventListener('pagehide',()=>{directory.stop();if(room)navigator.sendBeacon('/demo/api/rooms/'+room.room_id+'/leave',new Blob([JSON.stringify({user_id:user,membership_id:room.membership_id})],{type:'application/json'}));});
void action(async()=>{
  const query=new URLSearchParams(location.search);if(query.getAll('uid').length>1||query.getAll('room_id').length>1||query.getAll('mg_id').length>1)throw new Error('入口参数无效');
  config=await jsonRequest('/demo/api/bootstrap',query.has('uid')?{user_id:query.get('uid')}:{});user=config.user_id;$('user').textContent='用户 '+user;status('从列表加入房间，或创建新房间');
  const catalog=await jsonRequest('/demo/api/games?platform=web',null,{method:'GET'});
  games=config.games.filter(g=>catalog.mg_info_list?.some(entry=>entry.mg_id===g.mg_id));
  if(!games.length)throw new Error('游戏授权尚未就绪');
  for(const g of games){const option=element('option',g.name);option.value=g.mg_id;$('game-select').append(option);}
  $('game-picker').hidden=games.length===1;
  $('create').textContent=games.length===1?'创建'+games[0].name+'房间':'创建房间';
  $('refresh').disabled=false;showRoom();if(query.has('room_id'))await enter(query.get('room_id'),query.get('mg_id'));
});
