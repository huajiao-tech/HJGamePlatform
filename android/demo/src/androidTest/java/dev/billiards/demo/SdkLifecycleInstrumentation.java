package dev.billiards.demo;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.Debug;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.widget.FrameLayout;
import dev.billiards.sdk.BilliardsSdk;
import dev.billiards.sdk.GameSession;
import dev.billiards.sdk.SdkException;
import dev.billiards.runtime.NativeRuntime;
import java.lang.reflect.Method;
import java.net.URI;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.TimeUnit;

/** Real Cocos lifecycle tests; waits for scene-render callbacks on every cycle. */
public final class SdkLifecycleInstrumentation extends Instrumentation {
    private int cycles=100;
    private URI webSocketEndpoint;
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        if(args!=null)cycles=Integer.parseInt(args.getString("cycles","100"));
        webSocketEndpoint=MainActivity.webSocketEndpoint(args);
        start();
    }
    private static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
    private void onMain(Runnable job){
        AtomicReference<Throwable> failure=new AtomicReference<>();
        runOnMainSync(()->{try{job.run();}catch(Throwable error){failure.set(error);}});
        if(failure.get()!=null)throw new AssertionError("Main thread failed",failure.get());
    }
    private void verifyLoadingCompletion(Activity host,FrameLayout slot) throws Exception {
        Method show=GameSession.class.getDeclaredMethod("showLoadingOverlay",int.class);
        Method update=GameSession.class.getDeclaredMethod("updateLoadingProgress",int.class,int.class);
        Method complete=GameSession.class.getDeclaredMethod("completeLoadingOverlay",int.class);
        show.setAccessible(true);update.setAccessible(true);complete.setAccessible(true);
        for(int initial:new int[]{0,30,50,90}) {
            GameSession[] probe=new GameSession[1];
            onMain(()->{
                probe[0]=BilliardsSdk.createSession(host,new GameSession.Listener(){
                    public void onLoadProgress(float progress){}
                    public void onError(SdkException error){throw new AssertionError(error);}
                });
                slot.addView(probe[0].getGameView(),new FrameLayout.LayoutParams(-1,-1));
                // Inject scene readiness at known progress without relying on device load speed.
                try {show.invoke(probe[0],0);update.invoke(probe[0],0,initial);complete.invoke(probe[0],0);}
                catch(ReflectiveOperationException error){throw new AssertionError(error);}
            });
            SystemClock.sleep(220);
            onMain(()->{
                android.view.View overlay=probe[0].getGameView().findViewWithTag("billiards-native-loading");
                check(overlay!=null && overlay.getAlpha()==1f,"completion faded before intermediate progress at "+initial);
                android.widget.TextView label=overlay.findViewWithTag("billiards-native-loading-progress");
                int progress=Integer.parseInt(label.getText().toString().replaceAll("\\D",""));
                check(progress>initial && progress<100,"completion skipped intermediate progress at "+initial+": "+progress);
            });
            SystemClock.sleep(1400);
            onMain(()->{
                check(probe[0].getGameView().findViewWithTag("billiards-native-loading")==null,"completion did not remove overlay at "+initial);
                probe[0].destroy();
            });
        }
    }
    @Override public void onStart(){
        Bundle result=new Bundle();StringBuilder evidence=new StringBuilder();
        try {
            Activity host=startActivitySync(new Intent().setClassName(getTargetContext(),"dev.billiards.demo.SdkTestHostActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            FrameLayout[] slot=new FrameLayout[1];GameSession[] session=new GameSession[1];
            onMain(()->{
                slot[0]=new FrameLayout(host);host.setContentView(slot[0]);
                BilliardsSdk.initialize(new BilliardsSdk.Config(webSocketEndpoint,false));
            });
            verifyLoadingCompletion(host,slot[0]);
            evidence.append("PASS loading completion: 0/30/50/90 percent show intermediate progress before fade and removal.\n");
            int hostFlags=host.getWindow().getAttributes().flags;
            for(int i=0;i<cycles;i++) {
                CountDownLatch ready=new CountDownLatch(1);AtomicReference<String> error=new AtomicReference<>();AtomicInteger callbacks=new AtomicInteger();AtomicInteger allCallbacks=new AtomicInteger();CountDownLatch playersReady=new CountDownLatch(2);CountDownLatch replayReady=new CountDownLatch(1);
                onMain(()->{
                    session[0]=BilliardsSdk.createSession(host,new GameSession.Listener(){
                        public void onLoadProgress(float value){
                            allCallbacks.incrementAndGet();
                            if(Looper.myLooper()!=Looper.getMainLooper())error.set("callback thread");
                            callbacks.incrementAndGet();if(value==1)ready.countDown();
                        }
                        public void onLocalReadyResult(int actor,int code){allCallbacks.incrementAndGet();if(code!=1)error.set("ready rejected "+code);playersReady.countDown();}
                        public void onMatchState(String json){allCallbacks.incrementAndGet();if(Looper.myLooper()!=Looper.getMainLooper())error.set("state callback thread");}
                        public void onReplayExported(String json){
                            allCallbacks.incrementAndGet();
                            try{org.json.JSONObject replay=new org.json.JSONObject(json);if(replay.getInt("schema")!=2||replay.getInt("physics")!=4||replay.getInt("table")!=3||replay.getJSONObject("final").getJSONArray("angular").length()!=48)error.set("missing spin replay contract");if(replay.getJSONArray("operations").length()<30)error.set("missing replay commands");}
                            catch(org.json.JSONException e){error.set(e.toString());}replayReady.countDown();
                        }
                        public void onError(SdkException e){allCallbacks.incrementAndGet();error.set(e.toString());ready.countDown();}
                    });
                    slot[0].addView(session[0].getGameView(),new FrameLayout.LayoutParams(-1,-1));session[0].load();
                    FrameLayout game=session[0].getGameView();android.view.View loading=game.findViewWithTag("billiards-native-loading");
                    check(loading!=null,"native loading overlay missing");
                    check(game.indexOfChild(loading)==game.getChildCount()-1,"loading overlay must stay above Cocos");
                    try{BilliardsSdk.createSession(host,null);throw new AssertionError("concurrent accepted");}
                    catch(SdkException expected){check(expected.code==SdkException.Code.SESSION_BUSY,"wrong concurrency error");}
                });
                check(ready.await(15,TimeUnit.SECONDS),"scene render callback timed out at cycle "+i);
                check(error.get()==null,"load error: "+error.get());check(callbacks.get()==2,"expected 0 then 1 progress");
                if(i%10==0){SystemClock.sleep(1600);onMain(()->check(session[0].getGameView().findViewWithTag("billiards-native-loading")==null,"loading overlay remained after sceneReady fade"));}
                check(host.getWindow().getAttributes().flags==hostFlags,"SDK changed host window flags");
                if(i%10==0) {
                    onMain(()->{session[0].setLocalPlayerReady(0,true);session[0].setLocalPlayerReady(1,true);});
                    check(playersReady.await(5,TimeUnit.SECONDS),"ready callbacks missing");check(error.get()==null,"ready failure "+error.get());
                    SystemClock.sleep(100);
                    onMain(()->check(NativeRuntime.debugMatchForTests()[0]==1,"both ready did not start match"));
                    // Current native control is a vertical pull cue; exercise actual DOWN/MOVE/UP.
                    final long downAt=SystemClock.uptimeMillis();
                    for(int step=0;step<3;step++) {
                        final int current=step;
                        onMain(()->{
                            final var view=session[0].getGameView();float scale=Math.min(view.getWidth()/390f,view.getHeight()/844f);
                            int action=current==0?MotionEvent.ACTION_DOWN:current==1?MotionEvent.ACTION_MOVE:MotionEvent.ACTION_UP;
                            // Current native slider spans y=-52..-244; start inside it.
                            float y=current==0?-80:-220;
                            MotionEvent event=MotionEvent.obtain(downAt,SystemClock.uptimeMillis(),action,view.getWidth()/2f-170*scale,view.getHeight()/2f-y*scale,0);
                            view.dispatchTouchEvent(event);event.recycle();
                        });
                        SystemClock.sleep(100);
                    }
                    SystemClock.sleep(250);
                    onMain(()->{double[] b=NativeRuntime.debugStateForTests();check(Math.abs(b[2])+Math.abs(b[3])>0,"touch did not shoot");
                        session[0].pauseRendering();});
                    double[][] paused=new double[2][];onMain(()->paused[0]=NativeRuntime.debugStateForTests());SystemClock.sleep(100);
                    onMain(()->{paused[1]=NativeRuntime.debugStateForTests();check(java.util.Arrays.equals(paused[0],paused[1]),"physics advanced while local rendering paused");session[0].resumeRendering();});
                    onMain(()->slot[0].removeView(session[0].getGameView()));waitForIdleSync();
                    onMain(()->slot[0].addView(session[0].getGameView(),new FrameLayout.LayoutParams(-1,slot[0].getHeight()*3/4)));waitForIdleSync();
                    SystemClock.sleep(100);
                    onMain(()->session[0].exportReplay());
                    check(replayReady.await(5,TimeUnit.SECONDS),"replay callback missing");check(error.get()==null,"replay failure "+error.get());
                }
                int[] beforeDestroy=new int[1];
                onMain(()->{beforeDestroy[0]=allCallbacks.get();session[0].destroy();session[0].destroy();});waitForIdleSync();
                check(allCallbacks.get()==beforeDestroy[0],"state/ready/replay callback after destroy");
                check(callbacks.get()==2,"stale callback after destroy");check(!host.isFinishing(),"SDK finished host");
                if(i==0 || (i+1)%10==0){String line="cycle="+(i+1)+", nativeAllocated="+Debug.getNativeHeapAllocatedSize()+", threads="+Thread.activeCount()+"\n";evidence.append(line);Bundle progress=new Bundle();progress.putString("stream",line);sendStatus(1,progress);}
            }
            CountDownLatch finalReady=new CountDownLatch(1);
            onMain(()->{
                session[0]=BilliardsSdk.createSession(host,new GameSession.Listener(){
                    public void onLoadProgress(float v){if(v==1)finalReady.countDown();}
                    public void onError(SdkException e){throw new AssertionError(e);}
                });
                slot[0].addView(session[0].getGameView(),new FrameLayout.LayoutParams(-1,-1));session[0].load();
            });
            check(finalReady.await(15,TimeUnit.SECONDS),"final host-cleanup scene not ready");
            onMain(host::finish);
            check(((SdkTestHostActivity)host).destroyed.await(10,TimeUnit.SECONDS),"host cleanup timeout");
            onMain(()->{
                try{session[0].getGameView();throw new AssertionError("host destroy retained session");}
                catch(SdkException expected){check(expected.code==SdkException.Code.DESTROYED,"wrong destroyed error");}
                BilliardsSdk.release();
            });
            result.putString("stream","PASS: "+cycles+" real Cocos load/destroy cycles, scene callbacks, touch-to-C++ motion, pause/resume, detach/reattach, resized surface, exclusivity, callback suppression, host flags preserved, active-session automatic host cleanup.\n"+evidence);
            finish(Activity.RESULT_OK,result);
        }catch(Throwable failure){result.putString("stream","FAIL: "+android.util.Log.getStackTraceString(failure)+"\n"+evidence);finish(Activity.RESULT_CANCELED,result);}
    }
}
