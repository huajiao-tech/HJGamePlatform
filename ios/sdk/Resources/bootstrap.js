// Installed only in the iOS SDK resource bundle, before Cocos starts the scene.
(function (g) {
  g.billiardsEmbeddedSDK = true;
  // Creator exports the AudioPlayer module even without an AudioSource in the
  // scene. Advertise zero Cocos channels; all actual effects use the host bridge.
  g.billiardsSDKBeforeScene = () => {
    if (!g.jsb.AudioEngine) g.jsb.AudioEngine = {
      getMaxAudioInstance: () => 0,
      preload: (_url, completion) => completion(false),
      play2d: () => { throw new Error('cocos_audio_disabled_use_sdk_host'); },
      uncache: () => {},
    };
  };
  let sequence = 0;
  const sockets = new Map();
  class Socket {
    constructor(url) { this.id=++sequence;this.readyState=0;sockets.set(this.id,this);g.billiardsHost('socketOpen',this.id,url); }
    send(data) { if(this.readyState!==1 || typeof data!=='string')throw new Error('socket_not_open');g.billiardsHost('socketSend',this.id,data); }
    close(code=1000) { if(this.readyState>=2)return;this.readyState=3;sockets.delete(this.id);g.billiardsHost('socketClose',this.id,code); }
  }
  g.billiardsSDKSocket = url => new Socket(url);
  g.billiardsSDKSocketEvent = (id,type,data) => {
    const s=sockets.get(id);if(!s)return;
    if(type==='open')s.readyState=1;
    if(type==='close')s.readyState=3;
    const callback=s['on'+type];if(callback)callback(type==='message'?{data}:data);
    if(type==='close')sockets.delete(id);
  };
})(globalThis);
