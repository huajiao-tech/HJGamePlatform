package dev.billiards.demo;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;
import android.widget.FrameLayout;
import com.cocos.lib.GlobalObject;
import dev.billiards.runtime.NativeRuntime;
import dev.billiards.sdk.BilliardsSdk;
import dev.billiards.sdk.GameSession;
import dev.billiards.sdk.GamePlatformV2;
import dev.billiards.sdk.SdkException;
import java.net.URI;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Faults cross real Cocos JNI startup/teardown; no substitute native runtime. */
public final class SdkFailureInstrumentation extends Instrumentation {
    private Activity host;private FrameLayout slot;
    private final StringBuilder evidence=new StringBuilder();
    private boolean networkOnly;
    private URI webSocketEndpoint;
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        networkOnly=args!=null&&"true".equals(args.getString("network"));
        webSocketEndpoint=MainActivity.webSocketEndpoint(args);
        start();
    }
    private static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
    private void ui(Runnable job){AtomicReference<Throwable> error=new AtomicReference<>();runOnMainSync(()->{try{job.run();}catch(Throwable t){error.set(t);}});if(error.get()!=null)throw new AssertionError(error.get());}
    private void until(BooleanSupplier value,long timeout,String message){long end=SystemClock.uptimeMillis()+timeout;while(!value.getAsBoolean()&&SystemClock.uptimeMillis()<end)SystemClock.sleep(20);check(value.getAsBoolean(),message);}
    private void idle(){AtomicBoolean idle=new AtomicBoolean();until(()->{ui(()->idle.set(NativeRuntime.isIdleForTests()));return idle.get();},8000,"native quarantine never cleared");ui(()->check(GlobalObject.getActivity()==null&&GlobalObject.getContext()==null,"Cocos retained host services"));}
    private void log(String text){evidence.append(text).append('\n');Bundle b=new Bundle();b.putString("stream",text+"\n");sendStatus(1,b);}
    private void gate(CountDownLatch latch){try{check(latch.await(8,TimeUnit.SECONDS),"test gate expired");}catch(InterruptedException e){throw new AssertionError(e);}}
    private final class Probe implements GameSession.Listener {
        GameSession session;AtomicInteger ready=new AtomicInteger(),errors=new AtomicInteger(),callbacks=new AtomicInteger();
        volatile SdkException.Code lastError;volatile boolean wrongThread;
        AtomicReference<org.json.JSONObject> room=new AtomicReference<>();
        AtomicReference<String> connection=new AtomicReference<>("");
        AtomicInteger credentials=new AtomicInteger();
        AtomicInteger ended=new AtomicInteger();
        AtomicReference<org.json.JSONObject> historicalResult=new AtomicReference<>();
        private void callback(){callbacks.incrementAndGet();if(Looper.myLooper()!=Looper.getMainLooper())wrongThread=true;}
        public void onLoadProgress(float p){callback();if(p==1)ready.incrementAndGet();}
        public void onError(SdkException e){callback();lastError=e.code;errors.incrementAndGet();}
        public void onMatchState(String json){callback();}
        public void onMatchEnded(String json){callback();ended.incrementAndGet();}
        public void onReplayExported(String json){callback();}
        public void onNetworkEvent(String json){
            callback();
            try {
                org.json.JSONObject e=new org.json.JSONObject(json);
                if(e.getInt("schema")!=1)throw new AssertionError("network schema");
                if(networkOnly && !"state".equals(e.getString("type")))log("NETWORK "+json);
                switch(e.getString("type")){
                    case "state":room.set(e.getJSONObject("room"));break;
                    case "connection":connection.set(e.getString("state"));break;
                    case "credential-required":credentials.incrementAndGet();break;
                    case "result":historicalResult.set(e.getJSONObject("result"));break;
                }
            }catch(org.json.JSONException e){throw new AssertionError(e);}
        }
        void create(Consumer<String> fault,long timeout,long wait){create(fault,timeout,wait,true);}
        void create(Consumer<String> fault,long timeout,long wait,boolean accepted){ui(()->{
            NativeRuntime.configureForTests(fault,timeout,wait);session=BilliardsSdk.createSession(host,this);
            slot.addView(session.getGameView(),new FrameLayout.LayoutParams(-1,-1));
            long start=SystemClock.uptimeMillis();session.load();long elapsed=SystemClock.uptimeMillis()-start;
            android.view.View loading=session.getGameView().findViewWithTag("billiards-native-loading");
            if(accepted){
                check(loading!=null,"native loading overlay missing");
                check(session.getGameView().indexOfChild(loading)==session.getGameView().getChildCount()-1,"loading overlay below Cocos");
            }else check(loading==null,"rejected replacement retained loading overlay");
            check(elapsed<750,"host load blocked "+elapsed+"ms");log("load returned in "+elapsed+"ms");
        });}
        boolean loading(){AtomicBoolean value=new AtomicBoolean();ui(()->value.set(session.getGameView().findViewWithTag("billiards-native-loading")!=null));return value.get();}
        void loaded(){until(()->ready.get()==1,15000,"scene did not render after recovery");check(!wrongThread,"off-main callback");until(()->!loading(),1800,"loading overlay remained after sceneReady fade");}
        void close(){int[] before=new int[1];ui(()->{before[0]=callbacks.get();if(networkOnly)NativeRuntime.networkChanged("{\"schema\":1,\"type\":\"connection\",\"state\":\"reconnecting\"}");session.destroy();session.destroy();});idle();waitForIdleSync();check(before[0]==callbacks.get(),"stale callback after destroy");}
    }
    private void faultThenRetry(String stage){
        Probe p=new Probe();p.create(point->{if(point.equals(stage))throw new IllegalStateException("injected "+stage);},15000,500);
        until(()->p.errors.get()==1,15000,"missing failure "+stage);check(p.ready.get()==0,"false success "+stage);until(()->!p.loading(),1000,"failed load retained overlay");idle();
        ui(p.session::load);check(p.loading(),"retry did not create a fresh loading overlay");p.loaded();check(p.errors.get()==1,"duplicate error "+stage);p.close();log("PASS "+stage+" failure -> same session retry -> real rendered scene");
    }
    private void readyThenFailure(){
        Probe p=new Probe();AtomicReference<Runnable> ready=new AtomicReference<>();
        p.create(stage->{if(stage.equals("before-services")){
            // Deliver the real session callback, then fail in the same main-thread
            // turn, before its queued host notification can run. No timing sleeps.
            try{
                java.lang.reflect.Field runtimeField=GameSession.class.getDeclaredField("runtime");runtimeField.setAccessible(true);
                java.lang.reflect.Field readyField=NativeRuntime.class.getDeclaredField("ready");readyField.setAccessible(true);
                ready.set((Runnable)readyField.get(runtimeField.get(p.session)));
            }catch(ReflectiveOperationException error){throw new AssertionError(error);}
            ready.get().run();
            throw new IllegalStateException("injected failure immediately after ready");
        }},15000,500);
        until(()->p.errors.get()==1,1000,"ready/failure error missing");idle();waitForIdleSync();
        check(p.ready.get()==0,"failed load emitted queued success");check(!p.loading(),"ready/failure retained loading overlay");
        ui(ready.get());waitForIdleSync();check(p.ready.get()==0,"late ready revived failed load");
        ui(()->{p.session.load();ready.get().run();});p.loaded();waitForIdleSync();
        check(p.ready.get()==1&&p.errors.get()==1,"old ready crossed retry epoch");
        p.close();int callbacks=p.callbacks.get();ui(ready.get());waitForIdleSync();
        check(p.callbacks.get()==callbacks,"late ready notified destroyed session");
        log("PASS queued ready -> failure suppresses success; late ready, retry epoch and destroy remain isolated");
    }
    private void initTimeout(){
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);Probe p=new Probe();
        try{
            p.create(stage->{if(stage.equals("init")){entered.countDown();gate(release);}},250,40);
            until(()->entered.getCount()==0,2000,"init gate not entered");
            CountDownLatch heartbeat=new CountDownLatch(1);ui(heartbeat::countDown);check(heartbeat.getCount()==0,"UI blocked by init");
            until(()->p.errors.get()==1,3000,"load timeout not reported");check(p.ready.get()==0,"late init falsely ready");
            ui(p.session::load);until(()->p.errors.get()==2,1000,"closing runtime accepted replacement");check(p.lastError==SdkException.Code.SESSION_BUSY,"quarantine error not explicit");
        }finally{release.countDown();}
        idle();ui(p.session::load);p.loaded();p.close();log("PASS blocked init timeout, responsive main, exclusive quarantine, late completion suppressed, retry");
    }
    private void detachedWhileAttaching(){
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);Probe p=new Probe();
        try{
            p.create(stage->{if(stage.equals("attach")){entered.countDown();gate(release);}},15000,40);
            until(()->entered.getCount()==0,10000,"attach gate not entered");
            ui(()->slot.removeView(p.session.getGameView()));waitForIdleSync();
            until(()->p.errors.get()==1,2000,"detach deadline missing");check(p.ready.get()==0,"detached surface became ready");
        }finally{release.countDown();}
        idle();ui(()->{slot.addView(p.session.getGameView(),new FrameLayout.LayoutParams(-1,-1));p.session.load();});p.loaded();p.close();
        log("PASS detach during blocked attach, acquired window released, same session recovery");
    }
    private void destroyWhileBlocked(){
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);Probe p=new Probe();
        p.create(stage->{if(stage.equals("dispose")){entered.countDown();gate(release);}},15000,40);p.loaded();
        final int[] callbacks=new int[1];
        try{
            ui(()->{callbacks[0]=p.callbacks.get();long start=SystemClock.uptimeMillis();p.session.destroy();check(SystemClock.uptimeMillis()-start<500,"destroy blocked host");});
            until(()->entered.getCount()==0,1000,"dispose gate not entered");
            Probe replacement=new Probe();replacement.create(null,15000,500,false);
            until(()->replacement.errors.get()==1,1000,"replacement entered old native state");check(replacement.lastError==SdkException.Code.SESSION_BUSY,"missing busy result");
            ui(replacement.session::destroy);
        }finally{release.countDown();}
        idle();check(callbacks[0]==p.callbacks.get(),"destroyed host received delayed callback");
        Probe recovered=new Probe();recovered.create(null,15000,500);recovered.loaded();recovered.close();log("PASS bounded destroy, quarantined disposal, no stale callbacks, new host runtime loads");
    }
    private static Object invokePrivate(Object receiver,String name,Class<?>[] types,Object... arguments){
        try{
            java.lang.reflect.Method method=receiver.getClass().getDeclaredMethod(name,types);
            method.setAccessible(true);return method.invoke(receiver,arguments);
        }catch(java.lang.reflect.InvocationTargetException error){throw new AssertionError(error.getCause());}
        catch(ReflectiveOperationException error){throw new AssertionError(error);}
    }
    private GamePlatformV2.GameController controllerForReentry(GamePlatformV2.GameListener listener){
        // Exercise the real controller transition without HTTPS or a configured application.
        // Reflection stays in this debug instrumentation; no production testing API is added.
        try{
            java.lang.reflect.Constructor<GamePlatformV2.GameController> constructor=GamePlatformV2.GameController.class.getDeclaredConstructor(
                GamePlatformV2.class,Activity.class,GamePlatformV2.LoadParams.class,GamePlatformV2.GameListener.class);
            constructor.setAccessible(true);
            return constructor.newInstance(new GamePlatformV2(host),host,
                new GamePlatformV2.LoadParams("test-user","test-room","test-code",1001,"zh-CN"),listener);
        }catch(ReflectiveOperationException error){throw new AssertionError(error);}
    }
    private void v2StateCallbackDestroyIsTerminal(){
        for(String transition:new String[]{"needCode","fail"}){
            AtomicReference<GamePlatformV2.GameController> controller=new AtomicReference<>();
            java.util.List<String> events=new java.util.ArrayList<>();
            ui(()->{
                controller.set(controllerForReentry(new GamePlatformV2.GameListenerAdapter(){
                    public void onGameStateChange(String state,String json){
                        check(Looper.myLooper()==Looper.getMainLooper(),"V2 state off main");
                        if("gp_session".equals(state)){events.add("state");controller.get().destroyMG();}
                    }
                    public void onGameDestroyed(){events.add("destroyed");}
                    public void onExpireCode(){events.add("expire");}
                    public void onError(int code,String message){events.add("error");}
                }));
                if("needCode".equals(transition))invokePrivate(controller.get(),"needCode",new Class<?>[0]);
                else invokePrivate(controller.get(),"fail",new Class<?>[]{int.class,String.class},2104,"runtime_error");
                check(events.equals(java.util.Arrays.asList("state","destroyed")),"callbacks after reentrant destruction: "+events);
                try{
                    java.lang.reflect.Field handler=GamePlatformV2.GameController.class.getDeclaredField("main");handler.setAccessible(true);
                    java.lang.reflect.Field deadline=GamePlatformV2.GameController.class.getDeclaredField("codeDeadline");deadline.setAccessible(true);
                    Runnable pending=(Runnable)deadline.get(controller.get());
                    check(pending==null||!((android.os.Handler)handler.get(controller.get())).hasCallbacks(pending),"destroy left authentication deadline queued");
                }catch(ReflectiveOperationException error){throw new AssertionError(error);}
                controller.get().destroyMG();
                check(events.size()==2,"duplicate destroyed callback");
            });
        }
        log("PASS V2 gp_session reentrant destroy is terminal; no expire/error/deadline survives");
    }
    private void v2FailureDestroyWaitsForNativeCleanup(){
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        AtomicBoolean armed=new AtomicBoolean();AtomicInteger released=new AtomicInteger();Probe p=new Probe();
        try{
            p.create(stage->{
                if(stage.equals("frame")&&armed.get())throw new IllegalStateException("injected V2 frame failure");
                if(stage.equals("dispose")){entered.countDown();gate(release);}
            },15000,40);p.loaded();armed.set(true);
            until(()->p.errors.get()==1,3000,"missing runtime failure before V2 destruction");
            until(()->entered.getCount()==0,1000,"failure cleanup did not enter native dispose");
            ui(()->{
                Runnable done=()->{
                    check(NativeRuntime.isAvailable(),"V2 released while native runtime owns quarantine");
                    try{p.session.getGameView();throw new AssertionError("V2 released before Java session destruction");}
                    catch(SdkException expected){check(expected.code==SdkException.Code.DESTROYED,"unexpected destroyed state");}
                    released.incrementAndGet();
                };
                invokePrivate(p.session,"destroyPlatformV2",new Class<?>[]{Runnable.class},done);
                check(released.get()==0,"V2 released while failed native cleanup is blocked");
            });
        }finally{
            release.countDown();
            if(p.session!=null)ui(p.session::destroy);
        }
        idle();waitForIdleSync();check(released.get()==1,"V2 native release completion missing or duplicated");
        Probe next=new Probe();next.create(null,15000,500);next.loaded();next.close();
        log("PASS V2 failure destruction waits for real native cleanup; next runtime renders");
    }
    private void postLoadFailure(){
        AtomicBoolean armed=new AtomicBoolean();Probe p=new Probe();p.create(stage->{if(stage.equals("frame")&&armed.get())throw new IllegalStateException("injected frame failure");},15000,500);p.loaded();
        armed.set(true);until(()->p.errors.get()==1,3000,"post-load error ignored");idle();p.ready.set(0);ui(p.session::load);p.loaded();p.close();log("PASS frame failure after successful load -> error once -> retry");
    }
    private void pausedFirstFrame(){
        Probe p=new Probe();p.create(null,5000,500);ui(p.session::pauseRendering);
        SystemClock.sleep(5500);
        check(p.errors.get()==0&&p.ready.get()==0,"hidden first frame incorrectly timed out or reported ready");check(p.loading(),"paused first frame removed loading overlay");
        ui(p.session::resumeRendering);p.loaded();p.close();log("PASS first-frame deadline pauses with rendering, resumes and renders successfully");
    }
    private void touch(Probe p,int action,float x,float y,long down){
        ui(()->{android.view.View v=p.session.getGameView();float scale=Math.min(v.getWidth()/390f,v.getHeight()/844f);
            android.view.MotionEvent e=android.view.MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,v.getWidth()/2f+x*scale,v.getHeight()/2f-y*scale,0);
            v.dispatchTouchEvent(e);e.recycle();});
    }
    private void primary(Probe p){
        long down=SystemClock.uptimeMillis();touch(p,0,0,-132,down);SystemClock.sleep(80);touch(p,1,0,-132,down);
    }
    private void networkScenario() throws Exception {
        // Test credentials are supplied privately by the local harness, never by exported intents.
        org.json.JSONObject config=new org.json.JSONObject(new String(java.nio.file.Files.readAllBytes(
            new java.io.File(getTargetContext().getFilesDir(),"network-test.json").toPath()),java.nio.charset.StandardCharsets.UTF_8));
        ui(()->{BilliardsSdk.release();BilliardsSdk.initialize(new BilliardsSdk.Config(URI.create("ws://127.0.0.1:8788/ws"),false));});
        Probe p=new Probe();
        ui(()->{p.session=BilliardsSdk.createSession(host,p);
            try{p.session.configureNetwork("invalid room","test");throw new AssertionError("invalid room accepted");}
            catch(IllegalArgumentException expected){}
            try{p.session.configureNetwork("valid","");throw new AssertionError("empty credential accepted");}
            catch(IllegalArgumentException expected){}
            try{p.session.configureNetwork(config.getString("roomId"),config.getString("token"));}
            catch(org.json.JSONException e){throw new AssertionError(e);}
            slot.addView(p.session.getGameView(),new FrameLayout.LayoutParams(-1,-1));p.session.load();
            try{p.session.configureNetwork("other","token");throw new AssertionError("loaded room changed");}
            catch(IllegalStateException expected){}});
        p.loaded();until(()->"connected".equals(p.connection.get())&&p.room.get()!=null,15000,"native websocket did not connect");
        check(p.room.get().getJSONArray("seats").getString(0).isEmpty(),"entry unexpectedly took a seat");
        log("PASS native scene loaded, WebSocket authenticated, observer has no seat");
        primary(p);until(()->"native-player".equals(p.room.get().optJSONArray("seats").optString(0)),5000,"native join touch");
        ui(p.session::leaveNetworkSeat);
        until(()->p.room.get().optJSONArray("seats").optString(0).isEmpty(),5000,"leave did not release seat");
        check("connected".equals(p.connection.get()),"leave disconnected observer");primary(p);
        until(()->"native-player".equals(p.room.get().optJSONArray("seats").optString(0)),5000,"native rejoin");
        log("PASS native join -> SDK leave -> still observing -> explicit rejoin");
        until(()->!p.room.get().optJSONArray("seats").optString(1).isEmpty(),90000,"H5 opponent missing");
        primary(p);
        until(()->p.room.get().optJSONArray("ready").optBoolean(0)&&p.room.get().optJSONArray("ready").optBoolean(1),30000,"players not ready");
        primary(p);until(()->"aim".equals(p.room.get().optString("phase")),5000,"captain start touch");
        SystemClock.sleep(500);long down=SystemClock.uptimeMillis();
        touch(p,0,-170,-40,down);SystemClock.sleep(100);touch(p,2,-170,-180,down);SystemClock.sleep(100);touch(p,1,-170,-180,down);
        until(()->"playing".equals(p.room.get().optString("phase")),5000,"native cue did not submit authoritative shot");
        org.json.JSONObject shot=p.room.get();log("SHOT "+shot.toString());
        ui(()->p.session.updateNetworkToken("invalid"));
        until(()->p.credentials.get()>0,8000,"invalid credential did not request refresh");
        ui(()->{try{p.session.updateNetworkToken(config.getString("token"));}catch(org.json.JSONException e){throw new AssertionError(e);}});
        until(()->"connected".equals(p.connection.get()),12000,"renewed credential did not reconnect");
        check(shot.getString("matchId").equals(p.room.get().getString("matchId")),"renewal changed match");
        check(shot.getString("operationId").equals(p.room.get().getString("operationId")),"renewal lost authoritative shot");
        log("PASS invalid credential -> host refresh -> same authoritative shot");
        ui(p.session::pauseRendering);SystemClock.sleep(400);ui(p.session::resumeRendering);
        until(()->"finished".equals(p.room.get().optString("phase")),90000,"H5 resignation missing");
        check("native-player".equals(p.room.get().getJSONObject("result").getString("winner")),"wrong native result");
        log("RESULT "+p.room.get().getJSONObject("result").toString());
        String firstMatch=p.room.get().getString("matchId");
        until(()->p.ended.get()==1,3000,"first result callback missing");
        until(()->p.room.get().optJSONArray("seats").optString(1).isEmpty(),15000,"H5 finished seat exit missing");
        ui(()->{p.session.synchronizeNetwork();p.session.queryNetworkResult(firstMatch);});
        until(()->p.historicalResult.get()!=null,5000,"historical result query missing");
        check(firstMatch.equals(p.historicalResult.get().getString("matchId")),"historical result identity");
        SystemClock.sleep(300);check(p.ended.get()==1,"finished seat update or sync duplicated result callback");
        primary(p);
        until(()->"waiting".equals(p.room.get().optString("phase"))&&!firstMatch.equals(p.room.get().optString("matchId")),5000,"native rematch did not create new match");
        log("PASS native rematch, immutable history query, result callback deduplication");
        primary(p);
        until(()->p.room.get().optJSONArray("ready").optBoolean(0)&&p.room.get().optJSONArray("ready").optBoolean(1),30000,"rematch players not ready");
        primary(p);until(()->"aim".equals(p.room.get().optString("phase")),5000,"rematch start missing");
        ui(p.session::leaveNetworkSeat);
        until(()->"finished".equals(p.room.get().optString("phase")),5000,"native exit did not settle active match");
        check("h5-player".equals(p.room.get().getJSONObject("result").getString("winner")),"exit result winner");
        check(p.room.get().getJSONArray("seats").getString(0).isEmpty(),"finished exit did not clear seat");
        until(()->p.ended.get()==2,3000,"second result callback missing");
        log("RESULT2 "+p.room.get().getJSONObject("result").toString());
        until(()->"waiting".equals(p.room.get().optString("phase")),30000,"remaining H5 captain did not reopen");
        primary(p);until(()->"native-player".equals(p.room.get().optJSONArray("seats").optString(0)),5000,"native did not rejoin before close");
        check(!p.wrongThread&&p.errors.get()==0,"native callback thread/error");
        p.close();log("PASS native network callbacks on main; destroyed runtime suppresses callbacks");
    }
    @Override public void onStart(){Bundle result=new Bundle();try{
        host=startActivitySync(new Intent().setClassName(getTargetContext(),"dev.billiards.demo.SdkTestHostActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        ui(()->{slot=new FrameLayout(host);host.setContentView(slot);BilliardsSdk.initialize(new BilliardsSdk.Config(webSocketEndpoint,false));});
        if(networkOnly){networkScenario();ui(()->{host.finish();BilliardsSdk.release();});result.putString("stream","PASS native/H5 authoritative multiplayer\n"+evidence);finish(Activity.RESULT_OK,result);return;}
        v2StateCallbackDestroyIsTerminal();v2FailureDestroyWaitsForNativeCleanup();
        readyThenFailure();
        for(String stage:new String[]{"before-services","services","initialized","attach","attached"})faultThenRetry(stage);
        initTimeout();detachedWhileAttaching();destroyWhileBlocked();postLoadFailure();pausedFirstFrame();
        Probe canceled=new Probe();ui(()->{canceled.session=BilliardsSdk.createSession(host,canceled);canceled.session.load();canceled.session.destroy();});idle();waitForIdleSync();check(canceled.callbacks.get()==0,"canceled-before-start callback");log("PASS destroy before startup executes");
        ui(()->{host.finish();BilliardsSdk.release();});result.putString("stream","PASS runtime failure/timeout isolation and recovery\n"+evidence);finish(Activity.RESULT_OK,result);
    }catch(Throwable failure){result.putString("stream","FAIL "+android.util.Log.getStackTraceString(failure)+"\n"+evidence);finish(Activity.RESULT_CANCELED,result);}}
}
