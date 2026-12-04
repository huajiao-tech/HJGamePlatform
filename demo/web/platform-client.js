// The external browser component has its own M.F.B identity.
export const VERSION='0.1.0';
export async function jsonRequest(url,body,{ticket,signal,method='POST'}={}){
  const controller=new AbortController();const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)controller.abort();
  const timer=setTimeout(cancel,5000);
  try{
    const response=await fetch(url,{method,headers:{'Content-Type':'application/json',...(ticket?{'Authorization':'Bearer '+ticket}:{})},body:method==='GET'?undefined:JSON.stringify(body),signal:controller.signal,cache:'no-store',redirect:'error'});
    const envelope=await response.json();
    if(!response.ok||envelope.ret_code!==0){const error=new Error(envelope.ret_msg||'请求失败');error.code=envelope.ret_code;error.requestId=envelope.data?.request_id;throw error;}
    return envelope.data;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
export function parseRoom(value,origin,gameIDs=['20000001']){
  const text=value.trim();if(!text)throw new Error('请填写房号');
  if(text.includes('://')){const url=new URL(text);if(url.origin!==origin||url.pathname!=='/demo/'||url.username||url.password||url.hash||url.searchParams.getAll('room_id').length!==1||url.searchParams.getAll('mg_id').length>1||url.searchParams.has('mg_id')&&!gameIDs.includes(url.searchParams.get('mg_id')))throw new Error('邀请链接不属于此测试入口');return parseRoom(url.searchParams.get('room_id')||'',origin,gameIDs);}
  if(!/^d-[A-Za-z0-9_-]{1,120}$/.test(text))throw new Error('房号格式无效');return text;
}
export function selectRelease(resource,releases,gameID='20000001'){
  if(!resource||resource.platform!=='web')throw new Error('Web 资源平台不匹配');
  const release=releases.find(r=>(r.mg_id||'20000001')===gameID&&r.resource.url===resource.url&&r.resource.size===resource.size&&r.resource.sha256===resource.sha256&&r.resource.platform==='web');
  if(!release||!/^\/demo\/web\/releases\/[0-9a-f]{64}\/index\.html$/.test(release.entry))throw new Error('资源版本与当前页面不匹配，请退出后重试');
  return release;
}
export class PlatformClient{
  constructor(config,user,adapter,status){this.config=config;this.user=user;this.adapter=adapter;this.status=status;this.generation=0;this.clientId='web-'+crypto.randomUUID();}
  gameID(){return this.room?.mg_id||'20000001';}
  async start(room){
    if(this.session||this.pending||this.stopping)throw new Error('请等待上一游戏释放');
    const generation=++this.generation;this.room=room;this.abort=new AbortController();this.pending=true;
    const current=()=>{if(generation!==this.generation)throw new Error('已取消加载');};
    const common={app_id:this.config.app_id,app_key:this.config.app_key,environment:'test',platform:'web',package_id:this.config.package_id,sdk_version:VERSION,runtime_version:'2.0.0',resource_version:'2.0.0',host_contract:2};
    try{
      this.status('平台认证中');
      const games=await jsonRequest(this.config.platform_origin+'/v2/sdk/init',{...common,user_id:this.user},{signal:this.abort.signal});current();
      if(games.host_contract!==2||!Array.isArray(games.mg_info_list)||!games.mg_info_list.some(g=>g.mg_id===this.gameID()))throw new Error('当前应用未获准接入此游戏');
      const code=await this.code();current();
      const session=await jsonRequest(this.config.platform_origin+'/v2/sdk/session',{...common,uid:this.user,room_id:room.room_id,mg_id:this.gameID(),code:code.code,client_id:this.clientId},{signal:this.abort.signal});
      // Keep a returned session for cleanup even if cancellation won the race.
      if(generation!==this.generation){await this.destroySession(session);throw new Error('已取消加载');}
      this.checkSession(session);this.session=session;
      const mapping=await fetch('/demo/web/web-releases.json',{cache:'no-store',redirect:'error',signal:this.abort.signal});if(!mapping.ok)throw new Error('资源发行映射不可用');const releases=await mapping.json();current();
      const release=selectRelease(session.game?.resource,releases,this.gameID());
      this.status('资源加载中');
      await this.adapter.load(release.entry,{hostContract:2,environment:'test',appId:this.config.app_id,mgId:this.gameID(),module:session.game?.module||'billiards',endpoint:this.config.platform_origin.replace(/^https:/,'wss:')+'/v2/ws',roomId:room.room_id,token:session.ticket,sessionId:session.session_id,clientId:this.clientId,generation,expectedUserId:this.user},event=>{
        if(generation!==this.generation)return;
        if(event.type==='state'){this.status('游戏已连接');this.lastState=event.room;}
        if(event.type==='connection'&&event.state!=='connected')this.status(({connecting:'连接中',authenticating:'认证中',synchronizing:'等待权威状态',reconnecting:'连接中断，正在恢复','credential-required':'正在更新凭证',error:'连接异常',left:'已离座'})[event.state]||event.state);
        if(event.type==='credential-required')void this.renew().catch(e=>this.status('续期失败：'+e.message));
        if(event.type==='error')this.status('游戏提示：'+event.code);
      });current();this.schedule(session);
    }finally{if(generation===this.generation)this.pending=false;}
  }
  checkSession(session){if(!session||session.room_id!==this.room.room_id||session.mg_id!==this.gameID()||session.user_info?.uid!==this.user||!session.session_id||!session.ticket||!Number.isSafeInteger(session.expire_date)||session.expire_date<=Date.now()||!Number.isSafeInteger(session.refresh_after_ms))throw new Error('平台返回了不匹配的会话');}
  async code(){const c=await jsonRequest('/demo/api/codes',{user_id:this.user,room_id:this.room.room_id},{signal:this.abort.signal});if(c.user_id!==this.user||c.room_id!==this.room.room_id||c.membership_id!==this.room.membership_id||c.mg_id!==this.gameID())throw new Error('凭证作用域不匹配');return c;}
  schedule(session){clearTimeout(this.timer);this.timer=setTimeout(()=>void this.renew().catch(e=>this.status('续期失败：'+e.message)),Math.max(1000,session.refresh_after_ms));}
  renew(){
    if(this.renewing)return this.renewing;
    const generation=this.generation;
    this.renewing=(async()=>{
      if(!this.session||this.stopping)throw new Error('会话已退出');
      let next;let needsCode=false;const old=this.session;
      for(let attempt=0;attempt<2;attempt++){
        try{next=await jsonRequest(this.config.platform_origin+'/v2/sdk/session/refresh',{session_id:old.session_id},{ticket:old.ticket,signal:this.abort.signal});break;}
        catch(e){if([2009,2018].includes(e.code)){needsCode=true;break;}if(attempt===1||e.code)throw e;}
      }
      if(needsCode){const c=await this.code();next=await jsonRequest(this.config.platform_origin+'/v2/sdk/session/reauthenticate',{session_id:old.session_id,code:c.code},{ticket:old.ticket,signal:this.abort.signal});}
      if(generation!==this.generation||this.stopping)return;
      this.checkSession(next);if(next.session_id!==old.session_id)throw new Error('续期改变了会话');this.session=next;this.adapter.ticket(next.ticket,next.expire_date);this.schedule(next);
    })().finally(()=>{this.renewing=undefined;});return this.renewing;
  }
  async destroySession(session){let error;for(let i=0;i<2;i++){try{await jsonRequest(this.config.platform_origin+'/v2/sdk/session/destroy',{session_id:session.session_id},{ticket:session.ticket});return;}catch(e){error=e;if(e.code)break;}}throw error;}
  async stop({roomClosed=false}={}){
    if(this.stopping)return this.stopping;
    this.stopping=(async()=>{
      let reset=false;
      const resetError=e=>e?.code===1&&e.message==='demo_reset';
      // A connected player first leaves via the game's existing authority path.
      if(this.session&&!this.pending&&!roomClosed){
        let latest;
        try{latest=await jsonRequest('/demo/api/rooms/'+this.room.room_id,null,{method:'GET'});}catch(e){if(!resetError(e))throw e;reset=true;}
        if(!reset&&latest.state==='closed'){
          if(latest.room_id!==this.room.room_id||latest.mg_id!==this.gameID()||typeof latest.close_operation_id!=='string'||!latest.close_operation_id||!Number.isSafeInteger(latest.closed_at)||latest.closed_at<=0)throw new Error('房间关闭事实不完整');
        }else if(!reset)await this.adapter.leave();
      }
      ++this.generation;clearTimeout(this.timer);this.abort?.abort();this.status('退出中');
      await this.adapter.destroy();
      let error;try{if(this.session)await this.destroySession(this.session);}catch(e){if(!reset||![2009,2018].includes(e.code))error=e;}
      try{await jsonRequest('/demo/api/rooms/'+this.room.room_id+'/leave',{user_id:this.user,membership_id:this.room.membership_id});}catch(e){if(!resetError(e))throw e;reset=true;}
      if(error&&(!reset||![2009,2018].includes(error.code)))throw error;
      if(reset){
        const fresh=await jsonRequest('/demo/api/bootstrap',{user_id:this.user});
        if(fresh.user_id!==this.user||fresh.app_id!==this.config.app_id||fresh.app_key!==this.config.app_key||fresh.environment!=='test'||fresh.platform_origin!==this.config.platform_origin||fresh.public_origin!==this.config.public_origin)throw new Error('重启后的应用身份不匹配');
      }
      this.session=undefined;this.room=undefined;this.pending=false;this.status(reset?'服务已重启，已退出旧房间':'已退出');
    })().finally(()=>{this.stopping=undefined;});return this.stopping;
  }
}
