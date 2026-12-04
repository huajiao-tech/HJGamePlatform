package dev.billiards.runtime;

import android.app.Activity;
import android.content.Context;
import android.content.res.AssetManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import com.cocos.lib.BilliardsPlatformServices;
import com.cocos.lib.BuildConfig;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.nio.charset.StandardCharsets;

/** The engine thread owns native state; main owns host lifecycle and callbacks. */
public final class NativeRuntime implements SurfaceHolder.Callback {
    public static final class BusyException extends IllegalStateException {
        BusyException(){super("Previous Cocos runtime is active or still releasing; retry after cleanup");}
    }
    private static volatile NativeRuntime active;
    private Runnable closedCallback;
    private static long diagnosticSequence;
    private final long diagnosticID=BuildConfig.DEBUG?++diagnosticSequence:0;
    private final long diagnosticStart=BuildConfig.DEBUG?SystemClock.uptimeMillis():0;
    private volatile String diagnosticStage="created";
    private volatile long diagnosticFramesEntered,diagnosticFramesReturned;
    // Only fixed local labels and counters: never credentials, configuration, JSON,
    // Throwable messages, or stack traces. Release artifacts compile this logging out.
    private void diagnostic(String event,String reason){
        if(BuildConfig.DEBUG)Log.i("BilliardsRuntimeDiag","runtime="+diagnosticID+" event="+event+" stage="+diagnosticStage+
            " reason="+reason+" elapsed_ms="+(SystemClock.uptimeMillis()-diagnosticStart)+
            " initialized="+initialized+" surface="+surfaceAvailable+" paused="+paused+" loaded="+loaded+
            " closing="+closing+" frames_entered="+diagnosticFramesEntered+" frames_returned="+diagnosticFramesReturned);
    }
    private static String diagnosticFailure(Throwable failure,boolean initialized){
        String message=failure.getMessage();
        if("Cocos scene did not render before the load deadline".equals(message))return initialized?"first_frame_deadline":"init_deadline";
        if("Cannot acquire game surface".equals(message))return "surface_acquire";
        if("Surface detach timed out; runtime quarantined until native cleanup completes".equals(message))return "surface_detach_deadline";
        if("Cocos initialization failed".equals(message))return "attach_rejected";
        if("V2 bridge rejected message".equals(message))return "bridge_rejected";
        if(failure instanceof UnsatisfiedLinkError)return "native_linkage";
        if(failure instanceof LinkageError)return "linkage";
        if(failure instanceof SecurityException)return "security";
        if(failure instanceof OutOfMemoryError)return "out_of_memory";
        if(failure instanceof NullPointerException)return "null_pointer";
        if(failure instanceof IllegalArgumentException)return "invalid_argument";
        if(failure instanceof IllegalStateException)return "invalid_state";
        return "other";
    }
    private final Handler main=new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler engine;
    private final SurfaceView view;
    private final Activity host;
    private final Runnable ready;
    private final Consumer<Throwable> error;
    private final Consumer<String> matchState,replay;
    private final Consumer<String> networkEvent;
    private final Consumer<String> operationLog;
    private volatile String networkConfig;
    private String pendingToken="",pendingPlatformMessage="",platformDestroy="";
    private volatile boolean destroyed,closing,initialized;
    private volatile long surfaceGeneration;
    private boolean loaded,failureReported,closed,servicesOwned;
    private volatile boolean surfaceAvailable,soundEnabled=true;
    private volatile long soundEpoch;
    private volatile float soundVolume=1;
    private volatile RuntimeSound sound;
    private volatile boolean paused;
    private volatile boolean nativeStarted; // engine thread, then observed only after close barrier
    private final CountDownLatch closeDone=new CountDownLatch(1);
    private final AtomicReference<Throwable> closeFailure=new AtomicReference<>();
    private final TestConfig test;
    private long loadRemaining,watchdogStarted;
    private boolean watchdogRunning;
    private static TestConfig nextTest;
    private static final class TestConfig {
        final Consumer<String> hook;final long timeout,wait;
        TestConfig(Consumer<String> hook,long timeout,long wait){this.hook=hook;this.timeout=timeout;this.wait=wait;}
    }
    /** Internal debug fault injection. Not part of the SDK API or enabled in release. */
    public static void configureForTests(Consumer<String> hook,long timeoutMs,long waitMs){
        requireMain();if(!BuildConfig.DEBUG)throw new IllegalStateException("Debug builds only");
        if(timeoutMs<50||timeoutMs>15000||waitMs<10||waitMs>500)throw new IllegalArgumentException("Invalid test deadline");
        nextTest=new TestConfig(hook,timeoutMs,waitMs);
    }
    public static boolean isAvailable(){requireMain();return active==null;}
    public static boolean isIdleForTests(){return isAvailable();}
    private void checkpoint(String stage){
        if(BuildConfig.DEBUG && !"frame".equals(stage)){diagnosticStage=stage;diagnostic("checkpoint","none");}
        if(test.hook!=null)test.hook.accept(stage);
    }
    private static void requireMain(){if(Looper.myLooper()!=Looper.getMainLooper())throw new IllegalStateException("Host main thread required");}
    private boolean usable(){return !destroyed&&!closing&&active==this;}
    private final Runnable loadTimeout=()->fail(new IllegalStateException("Cocos scene did not render before the load deadline"));
    private final Runnable frame=new Runnable(){public void run(){
        if(!usable())return;
        try{
            if(BuildConfig.DEBUG && ++diagnosticFramesEntered==1)diagnostic("first_frame_enter","none");
            checkpoint("frame");nativeFrame();
            if(BuildConfig.DEBUG && ++diagnosticFramesReturned==1)diagnostic("first_frame_return","none");
            if(usable())engine.postDelayed(this,16);
        }
        catch(Throwable failure){postFailure(failure);}
    }};
    public NativeRuntime(Activity host,Runnable ready,Consumer<Throwable> error,Consumer<String> matchState,Consumer<String> replay) {
        this(host,ready,error,matchState,replay,"",json->{},json->{});
    }
    public NativeRuntime(Activity host,Runnable ready,Consumer<Throwable> error,Consumer<String> matchState,Consumer<String> replay,String networkConfig,Consumer<String> networkEvent) {
        this(host,ready,error,matchState,replay,networkConfig,networkEvent,json->{});
    }
    public NativeRuntime(Activity host,Runnable ready,Consumer<Throwable> error,Consumer<String> matchState,Consumer<String> replay,String networkConfig,Consumer<String> networkEvent,Consumer<String> operationLog) {
        requireMain();if(active!=null)throw new BusyException();
        this.host=host;this.ready=ready;this.error=error;this.matchState=matchState;this.replay=replay;
        this.networkConfig=networkConfig;this.networkEvent=networkEvent;this.operationLog=operationLog;
        test=nextTest==null?new TestConfig(null,15000,500):nextTest;nextTest=null;
        // Allocate the View before claiming process-global Cocos resources.
        view=new SurfaceView(host);view.getHolder().addCallback(this);
        view.setOnTouchListener((v,e)->{
            if(!usable()||!initialized)return true;
            int a=e.getActionMasked();
            int code=a==MotionEvent.ACTION_DOWN||a==MotionEvent.ACTION_POINTER_DOWN?0:a==MotionEvent.ACTION_MOVE?1:a==MotionEvent.ACTION_CANCEL?3:2;
            if(a==MotionEvent.ACTION_MOVE)for(int i=0;i<e.getPointerCount();i++)touch(code,e,i);else touch(code,e,e.getActionIndex());
            return true;
        });
        active=this;diagnostic("created","none");
        loadRemaining=test.timeout;startWatchdog();
        // No library loading or native startup wait in the host load() call.
        main.post(this::start);
    }
    private void start(){
        if(!usable())return;
        try{
            checkpoint("before-services");servicesOwned=true;BilliardsPlatformServices.initialize(host);checkpoint("services");
            sound=new RuntimeSound(host.getAssets());
            thread=new HandlerThread("BilliardsCocos");thread.start();engine=new Handler(thread.getLooper());
            engine.post(()->{
                try{
                    checkpoint("init");if(!usable())return;
                    diagnosticStage="library_load";diagnostic("library_load","none");
                    System.loadLibrary("billiards_cocos");nativeStarted=true;
                    diagnosticStage="native_init";diagnostic("library_loaded","none");
                    nativeInit(host.getApplicationContext(),host,host.getAssets());checkpoint("initialized");
                    main.post(()->{if(usable()){stopWatchdog();initialized=true;loadRemaining=test.timeout;updateWatchdog();attachCurrentSurface();engine.post(frame);}});
                }catch(Throwable failure){postFailure(failure);}
            });
        }catch(Throwable failure){fail(failure);}
    }
    private void startWatchdog(){
        if(watchdogRunning)return;watchdogStarted=SystemClock.uptimeMillis();watchdogRunning=true;
        main.postDelayed(loadTimeout,Math.max(0,loadRemaining));
    }
    private void stopWatchdog(){
        if(watchdogRunning)loadRemaining=Math.max(0,loadRemaining-(SystemClock.uptimeMillis()-watchdogStarted));
        watchdogRunning=false;main.removeCallbacks(loadTimeout);
    }
    private void updateWatchdog(){
        if(!usable()||loaded){stopWatchdog();return;}
        // Native init has an independent deadline. Once initialized, only count
        // time when the host actually permits the first frame to be rendered.
        if(!initialized||(surfaceAvailable&&!paused))startWatchdog();else stopWatchdog();
    }
    private void touch(int action,MotionEvent e,int index){
        final int id=e.getPointerId(index);final float x=e.getX(index),y=e.getY(index);final long generation=surfaceGeneration;
        post(()->{if(generation==surfaceGeneration)nativeTouch(action,id,x,y);});
    }
    private void post(Runnable job){
        if(engine!=null)engine.post(()->{if(usable())try{job.run();}catch(Throwable failure){postFailure(failure);}});
    }
    private void postFailure(Throwable failure){main.post(()->fail(failure));}
    public SurfaceView getView(){requireMain();return view;}
    @Override public void surfaceCreated(SurfaceHolder holder){surfaceAvailable=true;++surfaceGeneration;diagnostic("surface_created","none");updateWatchdog();if(usable()&&initialized)attachCurrentSurface();}
    private void attachCurrentSurface(){
        if(!surfaceAvailable||!usable()||!view.getHolder().getSurface().isValid())return;
        // Acquire while Surface is valid on main; even canceled queued work releases this ref.
        final long handle=nativeAcquireSurface(view.getHolder().getSurface());
        if(handle==0){fail(new IllegalStateException("Cannot acquire game surface"));return;}
        final long generation=surfaceGeneration;
        engine.post(()->{
            boolean transferred=false;
            try{
                if(!usable()||generation!=surfaceGeneration)return;
                checkpoint("attach");if(!usable()||generation!=surfaceGeneration)return;
                // nativeAttach owns the reference even if it returns an initialization error.
                transferred=true;if(nativeAttach(handle)!=0)throw new IllegalStateException("Cocos initialization failed");
                checkpoint("attached");nativePause(paused);
            }catch(Throwable failure){postFailure(failure);}
            finally{if(!transferred)nativeReleaseSurface(handle);}
        });
    }
    @Override public void surfaceChanged(SurfaceHolder holder,int format,int width,int height){
        final long generation=surfaceGeneration;post(()->{if(generation==surfaceGeneration)nativeResize(width,height);});
    }
    @Override public void surfaceDestroyed(SurfaceHolder holder){
        surfaceAvailable=false;diagnostic("surface_destroyed","none");stopSound();++surfaceGeneration;updateWatchdog();if(nativeStarted)nativeInvalidateSurface();
        if(closing){if(await(closeDone,test.wait))finishClose();return;}
        if(!usable()||!initialized||engine==null)return;
        CountDownLatch done=new CountDownLatch(1);AtomicReference<Throwable> failure=new AtomicReference<>();
        engine.post(()->{try{nativeDetach();}catch(Throwable t){failure.set(t);}finally{done.countDown();}});
        if(!await(done,test.wait))fail(new IllegalStateException("Surface detach timed out; runtime quarantined until native cleanup completes"));
        else if(failure.get()!=null)fail(failure.get());
    }
    public void pause(boolean value){requireMain();if(usable()&&paused!=value){paused=value;if(value)stopSound();updateWatchdog();post(()->nativePause(value));}}
    public void setSoundEnabled(boolean value){requireMain();soundEnabled=value;if(!value)stopSound();}
    public void setSoundVolume(float value){requireMain();if(!Float.isFinite(value)||value<0||value>1)throw new IllegalArgumentException("Invalid volume");soundVolume=value;if(value==0)stopSound();}
    private void stopSound(){++soundEpoch;if(sound!=null)sound.stop();}
    public static boolean soundAllowed(){NativeRuntime r=active;return r!=null&&r.usable()&&r.soundEnabled&&!r.paused&&r.surfaceAvailable;}
    public static int soundStatus(){NativeRuntime r=active;return r==null||r.sound==null?0:r.sound.status();}
    public static void playSound(int kind,float volume){
        NativeRuntime r=active;if(r==null||!soundAllowed())return;long epoch=r.soundEpoch;
        r.main.post(()->{if(r.usable()&&epoch==r.soundEpoch&&r.soundEnabled&&!r.paused&&r.surfaceAvailable&&r.sound!=null)r.sound.play(kind,volume*r.soundVolume);});
    }
    public static void stopSounds(){NativeRuntime r=active;if(r!=null)r.main.post(()->{if(r.usable())r.stopSound();});}
    public static int[] debugSoundForTests(){requireMain();NativeRuntime r=active;return r==null||r.sound==null?new int[]{-2,0,0}:r.sound.diagnostics();}
    private void fail(Throwable failure){
        requireMain();if(!usable()||failureReported)return;
        failureReported=true;diagnostic("failure",diagnosticFailure(failure,initialized));beginClose(true);error.accept(failure);
    }
    public static void sceneReady(){
        NativeRuntime runtime=active;if(runtime==null)return;
        runtime.main.post(()->{if(runtime.usable()&&!runtime.loaded){runtime.loaded=true;runtime.diagnostic("scene_ready","none");runtime.stopWatchdog();if(!runtime.pendingToken.isEmpty()){runtime.networkCommand(0,runtime.pendingToken);runtime.pendingToken="";}if(!runtime.pendingPlatformMessage.isEmpty()){runtime.platformMessage(runtime.pendingPlatformMessage);runtime.pendingPlatformMessage="";}runtime.ready.run();}});
    }
    /** Read once by the scene before loading its core; credentials never enter JavaScript source text. */
    public static String networkConfiguration(){NativeRuntime r=active;return r!=null&&r.usable()?r.networkConfig:"";}
    public void updateNetworkToken(String config,String credential){
        requireMain();if(!usable())return;networkConfig=config;
        if(loaded)networkCommand(0,credential);else pendingToken=credential;
    }
    public void onClosed(Runnable completion){requireMain();if(closed)completion.run();else closedCallback=completion;}
    public void platformMessage(String json){
        platformMessage(json,null);
    }
    public void platformMessage(String json,Consumer<Boolean> completion){
        requireMain();if(!usable()){if(completion!=null)completion.accept(false);return;}
        try{org.json.JSONObject message=new org.json.JSONObject(json);
            if("destroy".equals(message.optString("type")))platformDestroy=json;
            if("ticket".equals(message.optString("type"))){org.json.JSONObject config=new org.json.JSONObject(networkConfig);config.put("token",message.getJSONObject("payload").getString("token"));networkConfig=config.toString();}
        }catch(org.json.JSONException e){throw new IllegalArgumentException("Invalid platform message");}
        if(!loaded){if(completion!=null)completion.accept(false);else pendingPlatformMessage=json;return;}
        post(()->{boolean accepted=nativePlatformDispatch(json);
            main.post(()->{if(usable()&&completion!=null)completion.accept(accepted);});
            if(!accepted&&completion==null)throw new IllegalStateException("V2 bridge rejected message");
        });
    }
    public void networkCommand(int command,String payload){
        requireMain();if(command<0||command>3)throw new IllegalArgumentException("Unknown network command");
        if(usable()&&loaded)post(()->nativeNetworkCommand(command,payload));
    }
    public static void networkChanged(String json){
        NativeRuntime r=active;if(r!=null)r.main.post(()->{if(r.usable())r.networkEvent.accept(json);});
    }
    /** Best-effort JSONL delivery. Invalid/late lines and host failures never affect the runtime. */
    public static void operationLog(String json){
        NativeRuntime r=active;
        if(r==null || json==null || json.indexOf('\n')>=0 || json.indexOf('\r')>=0 || json.getBytes(StandardCharsets.UTF_8).length>4096)return;
        r.main.post(()->{if(r.usable())try{r.operationLog.accept(json);}catch(Throwable ignored){}});
    }
    public void setLocalPlayerReady(int actor,boolean value,Consumer<Integer> result){
        requireMain();if(!usable()||!loaded){main.post(()->{if(!destroyed)result.accept(-1);});return;}
        post(()->{int code=nativeLocalReady(actor,value);main.post(()->{if(usable())result.accept(code);});});
    }
    public void exportReplay(){requireMain();if(usable()&&loaded)post(NativeRuntime::nativeExportReplay);}
    public static void matchChanged(String json){
        NativeRuntime runtime=active;if(runtime==null)return;
        runtime.main.post(()->{if(runtime.usable())runtime.matchState.accept(json);});
    }
    public static void replayExported(String json){
        NativeRuntime runtime=active;if(runtime==null)return;
        runtime.main.post(()->{if(runtime.usable())runtime.replay.accept(json);});
    }
    public void destroy(){requireMain();if(destroyed)return;destroyed=true;beginClose(true);}
    private void beginClose(boolean wait){
        if(closing)return;closing=true;networkConfig="";pendingToken="";stopSound();if(sound!=null)sound.release();++surfaceGeneration;if(nativeStarted)nativeInvalidateSurface();
        stopWatchdog();view.setOnTouchListener(null);
        if(engine==null){closeDone.countDown();finishClose();return;}
        engine.removeCallbacks(frame);
        // Never discard queued surface jobs: their finally blocks own acquired window refs.
        engine.post(()->{
            try{if(nativeStarted&&loaded){if(!platformDestroy.isEmpty())nativePlatformDispatch(platformDestroy);else nativeNetworkCommand(4,"");}pendingPlatformMessage="";platformDestroy="";checkpoint("dispose");if(nativeStarted)nativeDispose();}
            catch(Throwable failure){closeFailure.set(failure);}
            finally{closeDone.countDown();thread.quitSafely();main.post(this::finishClose);}
        });
        if(wait&&await(closeDone,test.wait))finishClose();
        // A timed-out native call cannot safely be killed. Keep exclusive ownership until it returns.
    }
    private void finishClose(){
        requireMain();if(closed)return;
        if(closeFailure.get()!=null){Log.e("BilliardsCocos","Native cleanup failed; retaining exclusive quarantine",closeFailure.get());return;}
        try{if(servicesOwned)BilliardsPlatformServices.destroy();}
        catch(Throwable failure){closeFailure.compareAndSet(null,failure);Log.e("BilliardsCocos","Platform cleanup failed; retaining exclusive quarantine",failure);return;}
        view.getHolder().removeCallback(this);servicesOwned=false;closed=true;if(active==this)active=null;
        Runnable completion=closedCallback;closedCallback=null;if(completion!=null)completion.run();
    }
    private static boolean await(CountDownLatch done,long ms){
        try{return done.await(ms,TimeUnit.MILLISECONDS);}catch(InterruptedException e){Thread.currentThread().interrupt();return false;}
    }
    /** Internal bounded diagnostic barrier. Not used in production lifecycle. */
    private double[] debugRead(boolean match){
        if(engine==null||!usable())throw new IllegalStateException("Runtime not available");
        CountDownLatch done=new CountDownLatch(1);double[][] result=new double[1][];
        engine.post(()->{try{result[0]=match?nativeDebugMatch():nativeDebugState();}finally{done.countDown();}});
        if(!await(done,1000))throw new IllegalStateException("Diagnostic timeout");return result[0];
    }
    public static double[] debugMatchForTests(){NativeRuntime r=active;if(r==null)throw new IllegalStateException("No runtime");return r.debugRead(true);}
    public static double[] debugStateForTests(){NativeRuntime r=active;if(r==null)throw new IllegalStateException("No runtime");return r.debugRead(false);}
    private static native int nativeLocalReady(int actor,boolean ready);
    private static native void nativeExportReplay();
    private static native boolean nativePlatformDispatch(String json);
    private static native void nativeNetworkCommand(int command,String payload);
    private static native double[] nativeDebugMatch();
    private static native double[] nativeDebugState();
    private static native void nativeInit(Context context,Activity activity,AssetManager assets);
    private static native void nativeInvalidateSurface();
    private static native long nativeAcquireSurface(Surface surface);
    private static native void nativeReleaseSurface(long surface);
    private static native int nativeAttach(long surface);
    private static native void nativeDetach();
    private static native void nativeFrame();
    private static native void nativeResize(int width,int height);
    private static native void nativeTouch(int action,int id,float x,float y);
    private static native void nativePause(boolean paused);
    private static native void nativeDispose();
}
