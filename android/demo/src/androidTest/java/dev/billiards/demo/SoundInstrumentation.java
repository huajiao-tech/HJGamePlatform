package dev.billiards.demo;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.widget.FrameLayout;
import dev.billiards.runtime.NativeRuntime;
import dev.billiards.sdk.BilliardsSdk;
import dev.billiards.sdk.GameSession;
import dev.billiards.sdk.SdkException;
import java.net.URI;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Real SoundPool loading/play acceptance; audible quality requires device listening. */
public final class SoundInstrumentation extends Instrumentation {
    private URI webSocketEndpoint;
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        webSocketEndpoint=MainActivity.webSocketEndpoint(args);
        start();
    }
    private static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
    private void main(Runnable task){AtomicReference<Throwable> e=new AtomicReference<>();runOnMainSync(()->{try{task.run();}catch(Throwable t){e.set(t);}});if(e.get()!=null)throw new AssertionError(e.get());}
    private int[] stats(){int[][] v=new int[1][];main(()->v[0]=NativeRuntime.debugSoundForTests());return v[0];}
    @Override public void onStart(){
        Bundle result=new Bundle();GameSession[] session=new GameSession[1];Activity host=null;
        try {
            host=startActivitySync(new Intent().setClassName(getTargetContext(),"dev.billiards.demo.SdkTestHostActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            final Activity activity=host;FrameLayout[] slot=new FrameLayout[1];
            AudioManager manager=(AudioManager)host.getSystemService(Activity.AUDIO_SERVICE);
            int mode=manager.getMode(),volume=manager.getStreamVolume(AudioManager.STREAM_MUSIC);
            boolean speaker=manager.isSpeakerphoneOn();
            main(()->{slot[0]=new FrameLayout(activity);activity.setContentView(slot[0]);BilliardsSdk.initialize(new BilliardsSdk.Config(webSocketEndpoint,false));});
            for(int cycle=0;cycle<3;cycle++){
                CountDownLatch ready=new CountDownLatch(1),players=new CountDownLatch(2),sceneTurn=new CountDownLatch(1);AtomicReference<String> error=new AtomicReference<>();
                main(()->{
                    session[0]=BilliardsSdk.createSession(activity,new GameSession.Listener(){
                        public void onLoadProgress(float progress){if(progress==1)ready.countDown();}
                        public void onMatchState(String json){try{if(new org.json.JSONObject(json).getInt("phase")==1)sceneTurn.countDown();}catch(org.json.JSONException e){error.set(e.toString());}}
                        public void onError(SdkException e){error.set(e.toString());ready.countDown();}
                        public void onLocalReadyResult(int actor,int code){if(code!=1)error.set("ready "+code);players.countDown();}
                    });
                    session[0].setSoundEnabled(false);slot[0].addView(session[0].getGameView());session[0].load();
                });
                check(ready.await(15,TimeUnit.SECONDS)&&error.get()==null,"scene load "+error.get());
                long deadline=SystemClock.uptimeMillis()+10000;while(stats()[0]==0&&SystemClock.uptimeMillis()<deadline)SystemClock.sleep(50);
                check(stats()[0]==1,"four WAV effects failed to decode");
                main(()->NativeRuntime.playSound(1,.14f));waitForIdleSync();check(stats()[1]==0,"pre-load host mute not respected");
                main(()->{session[0].setSoundEnabled(true);for(int i=0;i<20;i++)NativeRuntime.playSound(i%4+1,.14f);});waitForIdleSync();
                check(stats()[1]==20&&stats()[2]<=8,"real SoundPool play/voice budget");
                main(()->session[0].setSoundEnabled(false));check(stats()[2]==0,"mute must stop active effects");
                int muted=stats()[1];main(()->{NativeRuntime.playSound(2,.14f);session[0].setSoundEnabled(true);});waitForIdleSync();check(stats()[1]==muted,"queued muted request must not revive on unmute");
                main(()->{session[0].setLocalPlayerReady(0,true);session[0].setLocalPlayerReady(1,true);});check(players.await(5,TimeUnit.SECONDS)&&error.get()==null,"players ready");
                check(sceneTurn.await(5,TimeUnit.SECONDS),"Cocos scene did not observe ready state");
                final long downAt=SystemClock.uptimeMillis();
                for(int step=0;step<3;step++) {
                    final int current=step;
                    main(()->{
                        var view=session[0].getGameView();float scale=Math.min(view.getWidth()/390f,view.getHeight()/844f);
                        int action=current==0?MotionEvent.ACTION_DOWN:current==1?MotionEvent.ACTION_MOVE:MotionEvent.ACTION_UP;
                        float y=current==0?-40:-180;
                        var event=MotionEvent.obtain(downAt,SystemClock.uptimeMillis(),action,view.getWidth()/2f-170*scale,view.getHeight()/2f-y*scale,0);
                        view.dispatchTouchEvent(event);event.recycle();
                    });
                    SystemClock.sleep(100);
                }
                SystemClock.sleep(250);main(()->check(NativeRuntime.debugMatchForTests()[9]==1,"touch was not accepted as a shot"));check(stats()[1]>muted,"actual C++ cue event did not reach SoundPool");
                main(()->session[0].pauseRendering());check(stats()[2]==0,"pause stops sound");int paused=stats()[1];
                main(()->NativeRuntime.playSound(1,.14f));waitForIdleSync();check(stats()[1]==paused,"paused runtime accepted sound");
                main(()->{session[0].resumeRendering();slot[0].removeView(session[0].getGameView());});waitForIdleSync();check(stats()[2]==0,"removed view retains sound");
                main(()->NativeRuntime.playSound(3,.14f));waitForIdleSync();check(stats()[1]==paused,"detached view accepted sound");
                main(()->{session[0].destroy();session[0].destroy();NativeRuntime.playSound(4,.14f);});waitForIdleSync();check(stats()[0]==-2,"released sound retained");session[0]=null;
            }
            check(mode==manager.getMode()&&volume==manager.getStreamVolume(AudioManager.STREAM_MUSIC)&&speaker==manager.isSpeakerphoneOn(),"host audio mode/volume/route changed");
            result.putString("stream","PASS 3 real runtime cycles: WAV load, all effect types, actual shot sound, <=8 streams, host mute before load, stale request, pause/detach/destroy, host mode/volume/speaker unchanged. Audible mixing quality NOT RUN.\n");finish(Activity.RESULT_OK,result);
        }catch(Throwable e){result.putString("stream","FAIL "+e+"\n"+android.util.Log.getStackTraceString(e));finish(Activity.RESULT_CANCELED,result);}
        finally{main(()->{if(session[0]!=null)session[0].destroy();});if(host!=null){final Activity h=host;main(h::finish);}}
    }
}
