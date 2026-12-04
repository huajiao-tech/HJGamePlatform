'use strict';
const path=require('node:path');

// Select only the test-process transport. Production NetworkSession and the
// worker/core dependency locks remain the source of the game behavior.
function transportFor(name,client,Native=global.WebSocket,load=require,compression='auto') {
  if(!['auto','off'].includes(compression))throw Error('Unknown test WebSocket compression policy');
  if(name==='native'){
    if(compression!=='auto')throw Error('Native test WebSocket compression cannot be configured');
    return {WebSocket:Native,name:'native',version:process.versions.undici,compression};
  }
  if(name!=='ws')throw Error('Unknown test WebSocket transport');
  const modulePath=path.join(client,'node_modules/ws');
  if(load(path.join(modulePath,'package.json')).version!=='8.21.0')throw Error('Unexpected test WebSocket version');
  const WS=load(modulePath);
  const Constructor=compression==='auto'?WS:class extends WS {
    constructor(address,protocols){super(address,protocols,{perMessageDeflate:false});}
  };
  return {WebSocket:Constructor,name:'ws',version:'8.21.0',compression};
}
module.exports={transportFor};
