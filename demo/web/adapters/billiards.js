export class BilliardsAdapter{
  constructor(container){this.container=container;}
  async load(entry,config,onEvent){
    if(this.frame)throw new Error('上一游戏尚未释放');
    this.config=config;this.active=true;this.onEvent=onEvent;this.waiters=[];this.left=false;
    const frame=document.createElement('iframe');
    this.frame=frame;
    frame.title='桌球';
    frame.allow='autoplay';
    const source=new URL(entry,location.href);
    const {width,height}=this.container.getBoundingClientRect();
    if(width>0&&height>=width){
      source.searchParams.set('previewHeight',String(Math.round(390*height/width)));
    }
    frame.src=source.href;
    this.container.append(frame);
    const deadline=Date.now()+30000;
    while(this.active&&this.frame===frame){
      const win=frame.contentWindow;
      if(win?.gamePlatformV2?.dispatch){
        if(new URL(win.location.href).origin!==location.origin)throw new Error('游戏来源不匹配');
        win.billiardsNetworkEvent=event=>{if(!this.active||this.frame!==frame||frame.contentWindow!==win)return;if(event.type==='state'){if(event.room?.id!==config.roomId)return;this.state=event.room;}if(event.type==='connection'&&event.state==='left')this.left=true;for(const ready of [...this.waiters])ready();onEvent(event);};
        this.context={generation:config.generation,environment:config.environment,appId:config.appId,mgId:config.mgId,roomId:config.roomId,userId:config.expectedUserId,sessionId:config.sessionId};
        if(!this.dispatch('load',config))throw new Error('游戏拒绝加载上下文');return;
      }
      if(Date.now()>deadline)throw new Error('游戏场景加载超时');await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw new Error('游戏加载已取消');
  }
  dispatch(type,payload){return this.frame?.contentWindow?.gamePlatformV2?.dispatch({schema:2,type,context:this.context,payload})===true;}
  ticket(token,expires){if(this.active&&!this.dispatch('ticket',{token,expire_date:expires}))throw new Error('游戏拒绝续期凭证');}
  async leave(){
    // Clicking a host control blurs Cocos' canvas and suspends its state
    // presentation. Restore focus so the existing bridge can confirm departure.
    this.frame?.contentWindow?.document.getElementById('GameCanvas')?.focus({preventScroll:true});
    if(this.left||!this.state||!this.state.seats.includes(this.config.expectedUserId))return;
    if(!this.dispatch('command',{kind:'leave',payload:{}}))throw new Error('游戏拒绝离座');
    await new Promise((resolve,reject)=>{
      // The authority can send `left` and detach this socket before it receives
      // a new seat list. Connection recovery/errors are not departure facts.
      const done=()=>{if(!this.left&&this.state?.seats.includes(this.config.expectedUserId))return;clearTimeout(timer);this.waiters=this.waiters.filter(x=>x!==done);resolve();};
      const timer=setTimeout(()=>{this.waiters=this.waiters.filter(x=>x!==done);reject(new Error('离座尚未获得权威确认，请重试'));},5000);this.waiters.push(done);done();
    });
  }
  async destroy(){
    const frame=this.frame;if(!frame)return;this.active=false;
    const win=frame.contentWindow;if(win)win.billiardsNetworkEvent=undefined;
    this.dispatch('destroy',{});this.waiters=[];
    // Unload the actual browsing context before permitting another game.
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('游戏页面尚未释放')),5000);frame.addEventListener('load',()=>{clearTimeout(timer);resolve();},{once:true});frame.src='about:blank';});
    frame.remove();this.frame=undefined;this.context=undefined;this.state=undefined;
  }
}
