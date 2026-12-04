const {test}=require('node:test');const assert=require('node:assert/strict');
const {AuthRenewalWindow}=require('../../../server/internal/platform/testdata/watermelon-auth-window.cjs');
test('auth telemetry accepts only bounded old-ticket transitions followed by the exact new auth reply',()=>{
 const w=new AuthRenewalWindow();assert.equal(w.expected({code:'needs_auth',requestId:'old'},0),false);
 w.begin(100);assert.equal(w.expected({code:'needs_auth',requestId:'old'},101),true);
 w.sent('new-auth');assert.equal(w.expected({code:'credential_expired',requestId:'new-auth'},102),false);
 assert.equal(w.expected({code:'database_unavailable',requestId:'old'},103),false);
 w.authenticated('stale-auth');assert.equal(w.active,true);w.authenticated('new-auth');assert.equal(w.active,false);assert.equal(w.completed,1);
 assert.equal(w.expected({code:'needs_auth',requestId:'old'},104),false);
 w.begin(200);assert.equal(w.expected({code:'needs_auth'},15200),false);assert.throws(()=>w.check(15200),/did not complete/);
});
