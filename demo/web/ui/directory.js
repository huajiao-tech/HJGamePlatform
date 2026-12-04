// Only one directory read is in flight per lobby generation. A late response
// from a hidden/previous lobby cannot replace the current room or UI.
export class RoomPoller {
  constructor({load,onData,onError,isVisible=()=>!document.hidden,clock=globalThis}){
    Object.assign(this,{load,onData,onError,isVisible,clock});this.generation=0;this.active=false;
  }
  start(){if(this.active)return;this.active=true;++this.generation;void this.refresh();this.timer=this.clock.setInterval(()=>void this.refresh(),5000);}
  stop(){this.active=false;++this.generation;this.clock.clearInterval(this.timer);this.pending=undefined;}
  async refresh(){
    if(!this.active||!this.isVisible()||this.pending===this.generation)return;
    const generation=this.generation;this.pending=generation;
    try{const data=await this.load();if(this.active&&generation===this.generation)this.onData(data);}
    catch(error){if(this.active&&generation===this.generation)this.onError(error);}
    finally{if(this.pending===generation)this.pending=undefined;}
  }
}
