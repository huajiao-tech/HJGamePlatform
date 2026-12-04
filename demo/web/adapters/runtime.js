// The standalone Web exports use the same scoped Cocos runtime events as the
// game Bundles. Only the current same-origin iframe receives its launch state.
export class RuntimeAdapter {
  constructor(container) {
    this.container = container;
  }

  async load(entry, config, onEvent) {
    if (this.frame || window.demoGameRuntime) throw new Error('上一游戏尚未释放');
    const frame = document.createElement('iframe');
    this.frame = frame;
    frame.title = config.module === 'gomoku' ? '五子棋' : '合成大西瓜';
    frame.allow = 'autoplay';
    this.context = {
      generation: config.generation, environment: config.environment, appId: config.appId,
      mgId: config.mgId, roomId: config.roomId, userId: config.expectedUserId, sessionId: config.sessionId
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('游戏场景加载超时')), 30000);
      this.finishLoad = error => { clearTimeout(timer); if (error) reject(error); else resolve(); };
      window.demoGameRuntime = child => {
        if (this.frame !== frame || frame.contentWindow !== child || child.location.origin !== location.origin) return;
        return Object.freeze({
          context: () => ({
            gameId: config.module, bundleName: config.module === 'watermelon' ? 'resources' : config.module,
            platform: config.module === 'watermelon' ? {network: {...config}} : {}
          }),
          attach: handler => {
            this.handler = handler;
            if (config.module === 'gomoku') {
              queueMicrotask(() => { if (this.handler === handler) this.send('load', config); });
            }
            return () => { if (this.handler === handler) this.handler = undefined; };
          },
          ready: () => this.finishLoad?.(),
          released: () => this.finishRelease?.(),
          error: message => this.finishLoad?.(new Error(message)),
          event: ({type, payload}) => {
            if (this.frame !== frame) return;
            if (type === 'network') {
              if (Object.entries(this.context).some(([key, value]) => payload[key] !== value)) return;
              if (payload.type === 'state' && payload.room?.id === config.roomId) this.state = payload.room;
              onEvent(payload);
            }
            const departure = type === 'left' ? payload : type === 'game-state' && payload.state === 'gp_host_departure' ? payload.value : undefined;
            if (departure && this.departure && departure.requestId === this.departure.id) this.departure.finish(departure.acknowledged, departure.code);
          }
        });
      };
      frame.src = entry;
      this.container.append(frame);
    });
  }

  send(type, payload) {
    this.handler?.({type:'platform', event:'platform', payload:{schema:2, type, context:this.context, payload}});
  }

  ticket(token, expires) {
    this.send('ticket', {token, expire_date:expires});
  }

  async leave() {
    if (!this.handler || !this.state) return;
    const uid = this.context.userId;
    const joined = this.state.seats?.some(seat => seat?.userId === uid) ||
      this.state.players?.some(player => player.id === uid && !player.left && player.status !== 'left');
    if (!joined) return;
    await new Promise((resolve, reject) => {
      const id = 'leave-' + crypto.randomUUID();
      const finish = (acknowledged, code) => {
        clearTimeout(timer);
        this.departure = undefined;
        if (acknowledged) resolve();
        else reject(new Error(code || '离座尚未获得权威确认'));
      };
      const timer = setTimeout(() => finish(false), 5000);
      this.departure = {id, finish};
      if (this.context.mgId === '20000002') {
        this.handler({type:'platform', event:'leave', payload:{requestId:id}});
      } else {
        this.send('command', {name:'app_common_self_in', payload:{isIn:false, requestId:id}});
      }
    });
  }

  async destroy() {
    const frame = this.frame;
    if (!frame) return;
    if (this.handler) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('游戏场景尚未释放')), 5000);
        this.finishRelease = () => { clearTimeout(timer); resolve(); };
        this.handler({type:'destroy'});
      });
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('游戏页面尚未释放')), 5000);
      frame.addEventListener('load', () => { clearTimeout(timer); resolve(); }, {once:true});
      frame.src = 'about:blank';
    });
    frame.remove();
    delete window.demoGameRuntime;
    this.frame = this.state = this.handler = this.finishLoad = this.finishRelease = undefined;
  }
}
