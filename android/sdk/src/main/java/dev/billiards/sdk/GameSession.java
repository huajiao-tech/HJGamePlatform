package dev.billiards.sdk;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Application;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import dev.billiards.sdk.internal.CallbackGate;
import dev.billiards.runtime.NativeRuntime;

/** Ordinary host container backed by a Cocos SurfaceView runtime. */
public final class GameSession implements AutoCloseable {
    static final String LOADING_OVERLAY_TAG = "billiards-native-loading";
    static final String LOADING_PROGRESS_TAG = "billiards-native-loading-progress";
    public interface Listener {
        void onLoadProgress(float progress);
        void onError(SdkException error);
        default void onMatchState(String json) {}
        default void onMatchEnded(String json) {}
        default void onReplayExported(String json) {}
        default void onLocalReadyResult(int actor,int result) {}
        /** Schema 1 connection, credential-required, error, ack and compact room events; always main thread. */
        default void onNetworkEvent(String json) {}
    }
    private FrameLayout view;
    private NativeRuntime runtime;
    // A failed runtime may still own native state after the bounded destroy wait.
    private NativeRuntime closingRuntime;
    private boolean hostPaused;
    private boolean renderingPaused;
    private final Handler main = new Handler(Looper.getMainLooper());
    private View loadingOverlay;
    private FrameLayout loadingTrack;
    private FrameLayout loadingFill;
    private View loadingStripes;
    private TextView loadingLabel;
    private ValueAnimator loadingProgressAnimator;
    private ValueAnimator loadingStripeAnimator;
    private View.OnLayoutChangeListener loadingLayoutListener;
    private int loadingPercent;
    private final CallbackGate<Listener> callbacks;
    private final Object token;
    private Application application;
    private final Application.ActivityLifecycleCallbacks lifecycle = new Application.ActivityLifecycleCallbacks() {
        @Override public void onActivityDestroyed(Activity host) {
            if (!destroyed && view.getContext() == host) { if(platformHostDestroyed!=null)platformHostDestroyed.run();else destroy(); }
        }
        @Override public void onActivityCreated(Activity host, Bundle state) {}
        @Override public void onActivityStarted(Activity host) {}
        @Override public void onActivityResumed(Activity host) { if(!destroyed && view.getContext()==host){hostPaused=false;applyPause();} }
        @Override public void onActivityPaused(Activity host) { if(!destroyed && view.getContext()==host){hostPaused=true;applyPause();} }
        @Override public void onActivityStopped(Activity host) {}
        @Override public void onActivitySaveInstanceState(Activity host, Bundle state) {}
    };
    private Runnable platformHostDestroyed;
    private boolean destroyed;
    private boolean loadRequested;
    private int loadEpoch;
    private boolean soundEnabled;
    private final java.net.URI serverUrl;
    private final BilliardsSdk.OperationLogSink operationLogSink;
    private org.json.JSONObject networkConfig;
    private boolean operationSessionStarted;
    private boolean operationSessionStopped;
    GameSession(Activity activity, Listener listener, boolean soundEnabled, Object token) {
        this(activity,listener,soundEnabled,token,null,null);
    }
    GameSession(Activity activity, Listener listener, boolean soundEnabled, Object token, java.net.URI serverUrl) {
        this(activity,listener,soundEnabled,token,serverUrl,null);
    }
    GameSession(Activity activity, Listener listener, boolean soundEnabled, Object token, java.net.URI serverUrl,
                BilliardsSdk.OperationLogSink operationLogSink) {
        view = new FrameLayout(activity);
        callbacks = new CallbackGate<>(listener, job -> main.post(job));
        this.soundEnabled = soundEnabled;
        this.token = token;
        this.serverUrl = serverUrl;
        this.operationLogSink = operationLogSink;
        application = activity.getApplication();
        application.registerActivityLifecycleCallbacks(lifecycle);
    }
    private void requireAlive() {
        BilliardsSdk.requireMainThread();
        if (destroyed) throw new SdkException(SdkException.Code.DESTROYED, "Session has been destroyed");
    }
    /** Ordinary View container; dimensions belong to the host. No engine Activity. */
    public FrameLayout getGameView() { requireAlive(); return view; }
    /** Configure before load. Enters as an observer; the player explicitly joins in the game. */
    public void configureNetwork(String roomId,String credential) {
        throw new UnsupportedOperationException("V1 online entry was removed; use GamePlatformV2");
    }
    void configurePlatformV2(org.json.JSONObject config,Runnable onHostDestroyed) {
        requireAlive();if(loadRequested)throw new IllegalStateException("Configure before load");
        if(config.optInt("hostContract")!=2)throw new IllegalArgumentException("V2 required");
        networkConfig=config;platformHostDestroyed=onHostDestroyed;
    }
    void platformMessage(String json){requireAlive();if(runtime!=null)runtime.platformMessage(json);}
    void platformMessage(String json,java.util.function.Consumer<Boolean> completion){requireAlive();if(runtime!=null)runtime.platformMessage(json,completion);else completion.accept(false);}
    void destroyPlatformV2(Runnable completion){
        BilliardsSdk.requireMainThread();
        NativeRuntime old=runtime!=null?runtime:closingRuntime;
        // onClosed may run synchronously; finish Java cleanup before releasing the host.
        destroy();
        if(old!=null)old.onClosed(completion);else completion.run();
    }
    private static void validateCredential(String credential) {
        if(credential==null || credential.isEmpty() || credential.length()>2048)throw new IllegalArgumentException("Invalid credential");
    }
    /** Supply a new room-scoped credential from the host's trusted provider. */
    public void updateNetworkToken(String credential) {
        requireAlive();validateCredential(credential);
        if(networkConfig==null)throw new IllegalStateException("Not an online session");
        try {networkConfig.put("token",credential);}
        catch(org.json.JSONException e){throw new IllegalArgumentException("Invalid credential");}
        if(runtime!=null)runtime.updateNetworkToken(networkConfig.toString(),credential);
    }
    public void synchronizeNetwork() {requireAlive();if(runtime!=null&&networkConfig!=null)runtime.networkCommand(1,"");}
    /** Request an authoritative seat release; success arrives as an ack and updated room event. */
    public void leaveNetworkSeat() {requireAlive();if(runtime!=null&&networkConfig!=null)runtime.networkCommand(2,"");}
    /** Query a completed match in this authenticated room; response is a result network event. */
    public void queryNetworkResult(String matchId) {
        requireAlive();
        if(networkConfig==null || matchId==null || !matchId.matches("[a-zA-Z0-9_.-]{1,128}"))throw new IllegalArgumentException("Invalid online match");
        if(runtime!=null)runtime.networkCommand(3,matchId);
    }
    private final java.util.Set<String> endedMatches = new java.util.HashSet<>();
    private boolean localEnded;
    private int dp(float value) {
        return Math.round(value * view.getResources().getDisplayMetrics().density);
    }
    private GradientDrawable gradient(GradientDrawable.Orientation orientation,int... colors) {
        return new GradientDrawable(orientation,colors);
    }
    private void showLoadingOverlay(int epoch) {
        clearLoadingOverlay();
        FrameLayout overlay=new FrameLayout(view.getContext());
        overlay.setTag(LOADING_OVERLAY_TAG);
        overlay.setClickable(true);
        overlay.setFocusable(true);
        overlay.setBackground(gradient(GradientDrawable.Orientation.TOP_BOTTOM,Color.rgb(23,60,24),Color.rgb(63,117,31),Color.rgb(23,60,24)));

        LinearLayout content=new LinearLayout(view.getContext());
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        overlay.addView(content,new FrameLayout.LayoutParams(-1,-2,Gravity.CENTER));

        ImageView crest=new ImageView(view.getContext());
        crest.setScaleType(ImageView.ScaleType.FIT_CENTER);
        crest.setAdjustViewBounds(true);
        crest.setImageResource(R.drawable.billiards_loading_crest);
        content.addView(crest,new LinearLayout.LayoutParams(dp(1),dp(1)));

        FrameLayout track=new FrameLayout(view.getContext());
        GradientDrawable trackBackground=new GradientDrawable();
        trackBackground.setColor(Color.rgb(38,49,34));
        trackBackground.setCornerRadius(dp(15));
        trackBackground.setStroke(dp(2),Color.rgb(215,214,107));
        track.setBackground(trackBackground);
        track.setClipToOutline(true);
        LinearLayout.LayoutParams trackParams=new LinearLayout.LayoutParams(dp(1),dp(30));
        trackParams.topMargin=dp(14);
        content.addView(track,trackParams);

        FrameLayout fill=new FrameLayout(view.getContext());
        GradientDrawable fillBackground=gradient(GradientDrawable.Orientation.LEFT_RIGHT,Color.rgb(255,189,66),Color.rgb(255,129,38));
        fillBackground.setCornerRadius(dp(13));
        fill.setBackground(fillBackground);
        fill.setClipToOutline(true);
        FrameLayout.LayoutParams fillParams=new FrameLayout.LayoutParams(0,dp(26));
        fillParams.leftMargin=dp(2);fillParams.topMargin=dp(2);
        track.addView(fill,fillParams);

        ImageView stripes=new ImageView(view.getContext());
        int stripeSize=dp(28),stripeHeight=dp(26);
        Bitmap pattern=Bitmap.createBitmap(stripeSize,stripeHeight,Bitmap.Config.ARGB_8888);
        Canvas canvas=new Canvas(pattern);Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.argb(70,255,255,255));paint.setStrokeWidth(dp(8));
        canvas.drawLine(-dp(7),stripeHeight,dp(11),0,paint);
        canvas.drawLine(dp(14),stripeHeight,dp(32),0,paint);
        BitmapDrawable stripeDrawable=new BitmapDrawable(view.getResources(),pattern);
        stripeDrawable.setTileModeX(Shader.TileMode.REPEAT);
        stripeDrawable.setTileModeY(Shader.TileMode.CLAMP);
        stripes.setBackground(stripeDrawable);
        fill.addView(stripes,new FrameLayout.LayoutParams(stripeSize,-1));

        TextView label=new TextView(view.getContext());
        label.setTag(LOADING_PROGRESS_TAG);
        label.setTextColor(Color.WHITE);
        label.setTextSize(14);
        label.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        label.setGravity(Gravity.CENTER);
        track.addView(label,new FrameLayout.LayoutParams(-1,-1));

        loadingOverlay=overlay;loadingTrack=track;loadingFill=fill;loadingStripes=stripes;loadingLabel=label;loadingPercent=0;
        loadingLayoutListener=(changed,left,top,right,bottom,oldLeft,oldTop,oldRight,oldBottom)->{
            if(loadingOverlay!=changed || destroyed || epoch!=loadEpoch)return;
            content.setTranslationY(-changed.getHeight()*0.02f);
            int width=Math.min(dp(240),Math.round(changed.getWidth()*0.52f));
            int height=Math.min(Math.round(changed.getHeight()*0.32f),Math.round(width*1138f/1382f));
            width=Math.round(height*1382f/1138f);
            LinearLayout.LayoutParams crestParams=(LinearLayout.LayoutParams)crest.getLayoutParams();
            crestParams.width=Math.max(1,width);crestParams.height=Math.max(1,height);crest.setLayoutParams(crestParams);
            LinearLayout.LayoutParams barParams=(LinearLayout.LayoutParams)track.getLayoutParams();
            barParams.width=Math.min(dp(280),Math.round(changed.getWidth()*0.72f));track.setLayoutParams(barParams);
            updateLoadingProgress(epoch,loadingPercent);
        };
        overlay.addOnLayoutChangeListener(loadingLayoutListener);
        view.addView(overlay,new FrameLayout.LayoutParams(-1,-1));
        updateLoadingProgress(epoch,0);

        loadingProgressAnimator=ValueAnimator.ofInt(0,90);
        loadingProgressAnimator.setDuration(8000);
        loadingProgressAnimator.setInterpolator(new DecelerateInterpolator());
        loadingProgressAnimator.addUpdateListener(animation->updateLoadingProgress(epoch,(Integer)animation.getAnimatedValue()));
        loadingProgressAnimator.start();
        loadingStripeAnimator=ValueAnimator.ofFloat(0,-stripeSize);
        loadingStripeAnimator.setDuration(700);
        loadingStripeAnimator.setRepeatCount(ValueAnimator.INFINITE);
        loadingStripeAnimator.addUpdateListener(animation->{if(loadingOverlay==overlay)stripes.setTranslationX((Float)animation.getAnimatedValue());});
        loadingStripeAnimator.start();
    }
    private void updateLoadingProgress(int epoch,int percent) {
        if(destroyed || epoch!=loadEpoch || loadingOverlay==null)return;
        loadingPercent=Math.max(0,Math.min(100,percent));
        loadingLabel.setText(String.format(java.util.Locale.SIMPLIFIED_CHINESE,"正在加载... (%d%%)",loadingPercent));
        int available=Math.max(0,loadingTrack.getWidth()-dp(4));
        ViewGroup.LayoutParams params=loadingFill.getLayoutParams();
        params.width=Math.round(available*loadingPercent/100f);
        loadingFill.setLayoutParams(params);
        ViewGroup.LayoutParams stripeParams=loadingStripes.getLayoutParams();
        stripeParams.width=params.width+dp(28);loadingStripes.setLayoutParams(stripeParams);
    }
    private static long loadingCompletionDurationMs(int percent) {
        int remaining=100-Math.max(0,Math.min(100,percent));
        return Math.min(1200,Math.max(450,Math.round(remaining*1000f/60f)));
    }
    private void completeLoadingOverlay(int epoch) {
        if(destroyed || epoch!=loadEpoch || loadingOverlay==null)return;
        if(loadingProgressAnimator!=null)loadingProgressAnimator.cancel();
        final View overlay=loadingOverlay;
        long completionDuration=loadingCompletionDurationMs(loadingPercent);
        loadingProgressAnimator=ValueAnimator.ofInt(loadingPercent,100);
        loadingProgressAnimator.setDuration(completionDuration);
        loadingProgressAnimator.setInterpolator(new LinearInterpolator());
        loadingProgressAnimator.addUpdateListener(animation->updateLoadingProgress(epoch,(Integer)animation.getAnimatedValue()));
        loadingProgressAnimator.start();
        overlay.animate().alpha(0).setStartDelay(completionDuration).setDuration(180).withEndAction(()->{
            if(loadingOverlay==overlay)clearLoadingOverlay();
        }).start();
    }
    private void clearLoadingOverlay() {
        if(loadingProgressAnimator!=null){loadingProgressAnimator.cancel();loadingProgressAnimator.removeAllUpdateListeners();loadingProgressAnimator=null;}
        if(loadingStripeAnimator!=null){loadingStripeAnimator.cancel();loadingStripeAnimator.removeAllUpdateListeners();loadingStripeAnimator=null;}
        View overlay=loadingOverlay;
        if(overlay!=null){
            overlay.animate().cancel();
            if(loadingLayoutListener!=null)overlay.removeOnLayoutChangeListener(loadingLayoutListener);
            if(overlay.getParent() instanceof ViewGroup)((ViewGroup)overlay.getParent()).removeView(overlay);
        }
        loadingOverlay=null;loadingTrack=null;loadingFill=null;loadingStripes=null;loadingLabel=null;loadingLayoutListener=null;loadingPercent=0;
    }
    public void load() {
        requireAlive();
        if (loadRequested) return;
        loadRequested = true;
        final int epoch=++loadEpoch;
        emit(epoch,listener -> listener.onLoadProgress(0));
        showLoadingOverlay(epoch);
        try {
            runtime = new NativeRuntime((Activity)view.getContext(),
                () -> emit(epoch,listener -> {
                    // Keep completion and notification in one gated main-thread job.
                    // A failure may have invalidated this load while it was queued.
                    if(!loadRequested || runtime==null)return;
                    completeLoadingOverlay(epoch);
                    listener.onLoadProgress(1);
                }),
                error -> loadFailed(epoch,error,true),
                json -> emit(epoch,listener -> {
                    listener.onMatchState(json);
                    try {
                        org.json.JSONObject state=new org.json.JSONObject(json);
                        if(networkConfig!=null) {
                            if(!destroyed && state.getInt("phase")==4 && endedMatches.add(state.getString("matchId"))) listener.onMatchEnded(json);
                        } else {
                            boolean ended=state.getInt("phase")==4;
                            if(!destroyed && ended && !localEnded)listener.onMatchEnded(json);
                            localEnded=ended;
                        }
                    }
                    catch(org.json.JSONException e){
                        if(com.cocos.lib.BuildConfig.DEBUG)android.util.Log.i("BilliardsSessionDiag","event=match_state_invalid epoch="+epoch);
                        listener.onError(new SdkException(SdkException.Code.ENGINE_UNAVAILABLE,"Invalid match state"));
                    }
                }),
                json -> emit(epoch,listener -> listener.onReplayExported(json)),
                networkConfig==null?"":networkConfig.toString(),
                json -> emit(epoch,listener -> listener.onNetworkEvent(json)),
                json -> {
                    if(destroyed || operationLogSink==null)return;
                    try{
                        org.json.JSONObject line=new org.json.JSONObject(json);
                        String event=line.optString("event");
                        if("session_start".equals(event)){operationSessionStarted=true;operationSessionStopped=false;}
                        else if("session_stop".equals(event))operationSessionStopped=true;
                        operationLogSink.write(json);
                    }catch(Throwable ignored){}
                });
            // Construction succeeded only after the previous native owner was released.
            closingRuntime=null;
            runtime.setSoundEnabled(soundEnabled);applyPause();
            view.addView(runtime.getView(),0,new FrameLayout.LayoutParams(-1,-1));
        } catch (RuntimeException | LinkageError error) {
            loadFailed(epoch,error,false);
        }
    }
    private void emit(int epoch,java.util.function.Consumer<Listener> event){
        callbacks.post(listener -> {if(!destroyed&&epoch==loadEpoch)event.accept(listener);});
    }
    private void loadFailed(int epoch,Throwable error,boolean deferViewCleanup){
        if(Looper.myLooper()!=Looper.getMainLooper()){main.post(()->loadFailed(epoch,error,deferViewCleanup));return;}
        if(destroyed||epoch!=loadEpoch)return;
        NativeRuntime failed=runtime;runtime=null;loadRequested=false;
        if(failed!=null){closingRuntime=failed;failed.destroy();}
        SdkException.Code code=error instanceof NativeRuntime.BusyException?SdkException.Code.SESSION_BUSY:SdkException.Code.ENGINE_UNAVAILABLE;
        if(com.cocos.lib.BuildConfig.DEBUG)android.util.Log.i("BilliardsSessionDiag","event=load_failed epoch="+epoch+" code="+code.name()+
            " exception_kind="+(error instanceof LinkageError?"linkage":error instanceof SecurityException?"security":
            error instanceof NullPointerException?"null_pointer":error instanceof IllegalArgumentException?"invalid_argument":
            error instanceof IllegalStateException?"invalid_state":"other"));
        // A runtime failure can arrive inside SurfaceView's detach callback while
        // Android is iterating this container's children. Invalidate this load now
        // (including any queued ready event), but mutate the view tree afterwards.
        // Constructor rejection has no attached runtime and retains immediate cleanup.
        Runnable cleanup=()->{
            if(destroyed)return;
            if(failed!=null)view.removeView(failed.getView());
            if(epoch!=loadEpoch)return;
            clearLoadingOverlay();
            emit(epoch,listener -> listener.onError(new SdkException(code,error.toString())));
        };
        if(deferViewCleanup)main.post(cleanup);else cleanup.run();
    }
    /** Marks one of the two local players ready; no network authentication is implied. */
    public void setLocalPlayerReady(int actor,boolean ready) {
        requireAlive();
        if(runtime==null||networkConfig!=null){callbacks.post(listener -> listener.onLocalReadyResult(actor,-1));return;}
        final int epoch=loadEpoch;
        runtime.setLocalPlayerReady(actor,ready,result -> emit(epoch,listener -> listener.onLocalReadyResult(actor,result)));
    }
    /** Exports a versioned local replay through Listener.onReplayExported. */
    public void exportReplay() { requireAlive(); if(runtime!=null)runtime.exportReplay(); }
    private void applyPause() { if(runtime!=null)runtime.pause(hostPaused || renderingPaused); }
    public void pauseRendering() { requireAlive(); renderingPaused=true;applyPause(); }
    public void resumeRendering() { requireAlive(); renderingPaused=false;applyPause(); }
    /** Records preference; never changes AudioManager routing or requests focus. */
    public void setSoundEnabled(boolean enabled) { requireAlive(); soundEnabled = enabled;if(runtime!=null)runtime.setSoundEnabled(enabled); }
    void setSoundVolume(float value){requireAlive();if(runtime!=null)runtime.setSoundVolume(value);}
    public boolean isSoundEnabled() { requireAlive(); return soundEnabled; }
    private void writeMissingSessionStop() {
        if(operationLogSink==null || !operationSessionStarted || operationSessionStopped)return;
        try {
            org.json.JSONObject line=new org.json.JSONObject()
                    .put("schema",1)
                    .put("clientTimeMs",System.currentTimeMillis())
                    .put("event","session_stop")
                    .put("result","host_destroy");
            if(networkConfig!=null)line.put("roomId",networkConfig.optString("roomId"));
            operationLogSink.write(line.toString());
            operationSessionStopped=true;
        } catch(Throwable ignored) {}
    }
    public void destroy() {
        BilliardsSdk.requireMainThread();
        if (destroyed) return;
        // Native teardown invokes the Cocos stop hook on the engine thread while the
        // main thread waits for cleanup. Its posted callback is therefore late by
        // definition; emit one de-duplicated terminal record before closing the gate.
        writeMissingSessionStop();
        destroyed = true;
        networkConfig=null;
        callbacks.close();
        main.removeCallbacksAndMessages(null);
        clearLoadingOverlay();
        try {
            application.unregisterActivityLifecycleCallbacks(lifecycle);
            if(runtime!=null)runtime.destroy();
        } finally {
            application=null;runtime=null;closingRuntime=null;
            try {
                if(view.getParent() instanceof ViewGroup)((ViewGroup)view.getParent()).removeView(view);
                view.removeAllViews();
            } finally {view=null;BilliardsSdk.releaseSession(token);}
        }
    }
    @Override public void close() { destroy(); }
}
