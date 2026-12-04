// Test telemetry only. Refresh invalidates the old ticket before the HTTP reply
// can reach the client; old in-flight messages may require authentication.
class AuthRenewalWindow {
 constructor(){this.active=false;this.requestId='';this.started=0;this.attempts=0;this.completed=0;}
 begin(now){if(this.active)throw Error('overlapping renewal');this.active=true;this.requestId='';this.started=now;this.attempts++;}
 sent(requestId){if(this.active)this.requestId=requestId;}
 expected(message,now){return this.active&&now-this.started<15000&&['needs_auth','unauthenticated','ticket_expired','credential_expired'].includes(message.code)&&(!this.requestId||message.requestId!==this.requestId);}
 authenticated(requestId){if(this.active&&this.requestId&&requestId===this.requestId){this.active=false;this.completed++;}}
 check(now){if(this.active&&now-this.started>=15000)throw Error('reauthentication did not complete');}
}
module.exports={AuthRenewalWindow};
