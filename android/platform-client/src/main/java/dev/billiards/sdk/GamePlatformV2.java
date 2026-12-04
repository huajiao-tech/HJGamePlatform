package dev.billiards.sdk;

import android.app.Activity;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.FrameLayout;
import dev.gameplatform.sdk.HJGameSdk;
import dev.gameplatform.sdk.GameSession;
import dev.gameplatform.sdk.GameRequest;
import dev.gameplatform.sdk.SessionListener;
import dev.gameplatform.sdk.ContentState;
import dev.gameplatform.sdk.SdkError;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

/** Vendor independent game platform. All methods/callbacks use the host main thread. */
public final class GamePlatformV2 {
    public static final int SESSION_BUSY=2101, INVALID_STATE=2102, TRANSPORT_ERROR=2103, RUNTIME_ERROR=2104;
    /** Host-owned HTTPS root. One immutable service is used for the whole session. */
    public static final class ServiceConfig {
        public final String baseUrl;
        public ServiceConfig(String baseUrl){this.baseUrl=baseUrl;}
    }
    public static final class InitParams {
        public final String appId,appKey,userId;
        public final ServiceConfig service;
        public final boolean showinfo;
        public InitParams(String appId,String appKey,String userId,ServiceConfig service){this(appId,appKey,userId,service,false);}
        public InitParams(String appId,String appKey,String userId,ServiceConfig service,boolean showinfo){this.appId=appId;this.appKey=appKey;this.userId=userId;this.service=service;this.showinfo=showinfo;}
    }
    public static final class LoadParams {
        public final String userId,roomId,code,language; public final long mgId;
        public LoadParams(String userId,String roomId,String code,long mgId,String language){this.userId=userId;this.roomId=roomId;this.code=code;this.mgId=mgId;this.language=language;}
    }
    public static final class GameInfo {
        public final long mgId; public final String name;
        GameInfo(long mgId,String name){this.mgId=mgId;this.name=name;}
    }
    public interface InitListener { void onSuccess(); void onError(int code,String message); }
    public interface SendListener { void onSuccess(); void onError(int code,String message); }
    public interface GameListener {
        default void onGameViewLayoutChanged(String json) {}
        void onGameStarted(); void onExpireCode(); void onGameDestroyed();
        void onGameStateChange(String state,String json); void onPlayerStateChange(String uid,String state,String json);
        void onError(int code,String message);
    }
    public static class GameListenerAdapter implements GameListener {
        public void onGameStarted(){} public void onExpireCode(){} public void onGameDestroyed(){}
        public void onGameStateChange(String state,String json){} public void onPlayerStateChange(String uid,String state,String json){}
        public void onError(int code,String message){}
    }
    private static long sequence;
    private static GameController active;
    private final Context context;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Http http=new Http();
    private InitParams params;
    private Configuration config;
    private List<GameInfo> games=Collections.emptyList();
    private long generation;
    private boolean initialized;
    public GamePlatformV2(Context context){this.context=context.getApplicationContext();}
    private static void mainThread(){HJGameSdk.requireMainThread();}
    private static long next(){mainThread();if(sequence>=9007199254740991L)throw new IllegalStateException("Generation exhausted");return ++sequence;}
    private static boolean opaque(String value,int max){
        if(value==null||value.isEmpty()||value.getBytes(StandardCharsets.UTF_8).length>max)return false;
        for(int i=0;i<value.length();i++){
            char c=value.charAt(i);if(Character.isISOControl(c))return false;
            if(Character.isHighSurrogate(c)){if(++i>=value.length()||!Character.isLowSurrogate(value.charAt(i)))return false;}
            else if(Character.isLowSurrogate(c))return false;
        }return true;
    }
    private static JSONObject object(Object... fields){try{JSONObject value=new JSONObject();for(int i=0;i<fields.length;i+=2)value.put((String)fields[i],fields[i+1]);return value;}catch(Exception e){throw new IllegalArgumentException("Invalid JSON");}}
    private static JSONObject parse(String raw){try{return new JSONObject(raw);}catch(Exception e){throw new IllegalArgumentException("Invalid JSON");}}
    private static boolean booleanField(JSONObject value,String key)throws Exception{Object raw=value.get(key);if(!(raw instanceof Boolean))throw new IllegalArgumentException("Expected boolean");return (Boolean)raw;}
    private static int integerField(JSONObject value,String key)throws Exception{Object raw=value.get(key);if(!(raw instanceof Integer))throw new IllegalArgumentException("Expected integer");return (Integer)raw;}
    private static String uuid(){return java.util.UUID.randomUUID().toString();}
    private static String text(JSONObject data,String key){return data.optString(key,"");}
    private static String runtimeEnvironment(JSONObject data)throws Failure {
        Object value=data.opt("environment");
        if(!(value instanceof String)||!opaque((String)value,32))throw new Failure(2013,"invalid_runtime_context");
        return (String)value;
    }
    private JSONObject versions(JSONObject body){try{body.put("sdk_version",HJGameSdk.sdkVersion()).put("runtime_version","2.0.0").put("resource_version","2.0.0").put("host_contract",2);}catch(Exception e){throw new IllegalStateException(e);}return body;}
    public void initSDK(InitParams parameters,InitListener listener){
        mainThread();if(listener==null)throw new IllegalArgumentException("Listener required");
        if(active!=null&&active.owner==this){listener.onError(INVALID_STATE,"destroy_before_initializing");return;}
        long epoch=generation=next();initialized=false;games=Collections.emptyList();http.cancel();config=null;params=null;
        if(parameters==null||!opaque(parameters.appId,128)||!opaque(parameters.appKey,256)||!opaque(parameters.userId,200)||parameters.service==null){
            listener.onError(2001,"invalid_argument");return;
        }
        HJGameSdk.ensureInitialized((android.app.Application)context.getApplicationContext());
        params=parameters;
        http.work(()->{
            Configuration candidate;try{candidate=Configuration.read(parameters.service);}catch(Exception e){throw new Failure(2001,"invalid_service_config");}
            JSONObject body=versions(object("app_id",parameters.appId,"app_key",parameters.appKey,"user_id",parameters.userId,"platform","android","package_id",context.getPackageName()));
            JSONObject data=http.post(candidate.origin+"/v2/sdk/init",body,"");
            if(data.optInt("host_contract")!=2||!text(data,"sdk_version").equals(HJGameSdk.sdkVersion()))throw new Failure(2013,"upgrade_required");
            candidate.environment=runtimeEnvironment(data);
            JSONArray list=data.getJSONArray("mg_info_list");List<GameInfo> accepted=new ArrayList<>();java.util.Set<Long> ids=new java.util.HashSet<>();
            for(int i=0;i<list.length();i++){
                JSONObject remote=Configuration.game(list.getJSONObject(i));String id=remote.getString("mg_id");
                long mg=Long.parseLong(id);
                if(mg<=0||!id.equals(Long.toString(mg))||!ids.add(mg))throw new Failure(2013,"upgrade_required");
                candidate.modules.put(id,remote);accepted.add(new GameInfo(mg,remote.getString("name")));
            }
            return new InitResult(candidate,Collections.unmodifiableList(accepted));
        },(result,failure)->{
            if(epoch!=generation)return;
            if(failure!=null){listener.onError(failure.code,failure.message);return;}
            InitResult ready=(InitResult)result;config=ready.config;games=ready.games;initialized=true;listener.onSuccess();
        });
    }
    public List<GameInfo> getMGList(){mainThread();return games;}
    public GameController loadMG(Activity host,LoadParams parameters,GameListener listener){
        mainThread();if(host==null||listener==null)throw new IllegalArgumentException("Host and listener required");
        GameController game=new GameController(this,host,parameters,listener);int error=0;
        if(active!=null)error=SESSION_BUSY;
        else if(!initialized||host.isDestroyed()||host.isFinishing())error=INVALID_STATE;
        else if(parameters==null||!opaque(parameters.userId,200)||!parameters.userId.equals(params.userId)||!opaque(parameters.roomId,128)||!opaque(parameters.code,8192)||parameters.mgId<=0)error=2001;
        else if(!"zh-CN".equals(parameters.language))error=2014;
        if(error!=0){final int code=error;main.post(()->game.fail(code,"load_rejected"));return game;}
        active=game;main.post(game::load);return game;
    }
    public void uninitSDK(){mainThread();if(active!=null&&active.owner==this)active.destroyMG();generation=next();initialized=false;params=null;config=null;games=Collections.emptyList();http.cancel();}
    private static final class InitResult {final Configuration config;final List<GameInfo> games;InitResult(Configuration c,List<GameInfo> g){config=c;games=g;}}
    private static final class Failure extends Exception {final int code;final String message;Failure(int code,String message){super(message);this.code=code;this.message=message;}}

    public static final class GameController {
        private final GamePlatformV2 owner;
        private final Handler main;
        private final Activity host;
        private final GameViewLayout view;
        private final GameListener listener;
        private LoadParams parameters;
        private final String clientId="android-"+uuid();
        private long generation=next(),request;
        private String sessionId="",ticket="",module="",pendingCode,currentCode;
        private long expires;
        private boolean destroyed,failed,sceneReady,connected,hasState,started,renewing,waitingCode,moduleLoaded;
        private GameSession runtime;
        private JSONObject snapshot,network,launch;
        private JSONObject pendingContentError,lastErrorReport;
        private String contentPhase="checking";
        private final Map<String,String> states=new HashMap<>();
        private final Map<String,Map<String,String>> players=new HashMap<>();
        private Runnable refreshTask,codeDeadline;
        private int retryAttempt;
        private GameController(GamePlatformV2 owner,Activity host,LoadParams parameters,GameListener listener){this.owner=owner;this.main=owner.main;this.host=host;this.parameters=parameters;this.currentCode=parameters==null?null:parameters.code;this.listener=listener;view=new GameViewLayout(host);
            view.bind(new GameViewLayout.Port(){
                public void changed(String json){if(!destroyed)listener.onGameViewLayoutChanged(json);}
                public void send(String json){if(runtime!=null&&!destroyed&&!failed)runtime.sendPlatformEvent("game-view-layout",json);}
                public void loading(int left,int top,int right,int bottom){if(runtime!=null&&!destroyed)dev.gameplatform.sdk.internal.PlatformSessions.setLoadingSafeInsets(runtime,left,top,right,bottom);}
            });
        }
        public void updateGameViewLayout(String json,GameViewLayoutCompletion completion){mainThread();if(failed){if(completion!=null)completion.onComplete(object("status","rejected","reason","invalid_state").toString());return;}view.update(json,completion);}
        public String getGameViewLayout(){mainThread();return view.snapshot();}
        public View getGameView(){mainThread();return view;}
        private JSONObject scope(){return object("generation",generation,"environment",owner.config.environment,"appId",owner.params.appId,"mgId",Long.toString(parameters.mgId),"roomId",parameters.roomId,"userId",parameters.userId,"sessionId",sessionId);}
        private void load(){
            if(destroyed||failed)return;
            final long epoch=generation,id=++request;
            InitParams init=owner.params;
            JSONObject body=owner.versions(object("app_id",init.appId,"app_key",init.appKey,"uid",parameters.userId,"room_id",parameters.roomId,"mg_id",Long.toString(parameters.mgId),"code",currentCode,"client_id",clientId,"platform","android","package_id",owner.context.getPackageName()));
            owner.http.work(()->owner.http.post(owner.config.origin+"/v2/sdk/session",body,""),(result,error)->{
                if(!current(epoch,id))return;if(error!=null){if(error.code==2009||error.code==2018)needCode();else fail(error.code,error.message);return;}
                if(!accept((JSONObject)result,false)){fail(TRANSPORT_ERROR,"invalid_session_response");return;}
                module=text(launch,"module");
                network=object("hostContract",2,"environment",owner.config.environment,"appId",init.appId,"mgId",Long.toString(parameters.mgId),"module",module,"endpoint",owner.config.endpoint,"roomId",parameters.roomId,"sessionId",sessionId,"token",ticket,"expectedUserId",parameters.userId,"clientId",clientId,"generation",generation);
                try {
                    String contentGameId=launch.getString("content_game_id");
                    runtime=dev.gameplatform.sdk.internal.PlatformSessions.create(host,contentGameId,"platform-v2-"+generation,
                        new dev.gameplatform.sdk.internal.ResolvedContent(new java.net.URI(launch.getJSONObject("resource").getString("url")),launch.getJSONObject("resource").getLong("size"),launch.getJSONObject("resource").getString("sha256"),launch.getJSONObject("resource").getString("platform")),new SessionListener(){
                        public void onStateChanged(ContentState stage,long completedBytes,long totalBytes){contentState(stage,completedBytes,totalBytes);}
                        public void onReady(String gameId,String version){
                            if(destroyed||failed)return;sceneReady=true;
                            loadRuntime();
                            maybeStarted();
                        }
                        public void onError(SdkError error){contentError(error);}
                        public void onEvent(String json){
                            if(destroyed||failed)return;
                            try {JSONObject e=parse(json);
                                String type=text(e,"type");
                                if("game-view-layout-capabilities".equals(type)){view.capability(e.optJSONObject("payload"));return;}
                                if("game-view-layout".equals(type)){view.acknowledge(e.optJSONObject("payload"));return;}
                                if("game-view-surface".equals(type)){view.surface(e.optBoolean("available"));return;}
                                if("network".equals(type))event(e.getJSONObject("payload").toString());
                                else if("game-state".equals(text(e,"type"))){JSONObject p=e.getJSONObject("payload");state(p.getString("state"),p.getJSONObject("value"));}
                                else if("player-state".equals(text(e,"type"))){JSONObject p=e.getJSONObject("payload");player(p.getString("uid"),p.getString("state"),p.getJSONObject("value"));}}
                            catch(Exception e){fail(RUNTIME_ERROR,"invalid_runtime_event");}
                        }
                    });
                    dev.gameplatform.sdk.internal.PlatformSessions.observeStartupEventsDrained(runtime,()->{if(!destroyed&&!failed)view.startupEventsDrained();});
                    runtime.configurePlatform(object("network",network).toString());
                    dev.gameplatform.sdk.internal.PlatformSessions.setRuntimeInfoVisible(runtime,init.showinfo,owner.config.environment);
                    view.addView(runtime.getView(),new FrameLayout.LayoutParams(-1,-1));view.refresh();runtime.load();
                } catch(SdkError e){fail(e.getCode()==SdkError.Code.SESSION_BUSY?SESSION_BUSY:RUNTIME_ERROR,"runtime_error");} catch(Exception e){fail(RUNTIME_ERROR,"runtime_error");}
            });
        }
        private boolean current(long epoch,long id){return !destroyed&&!failed&&generation==epoch&&request==id;}
        private boolean accept(JSONObject data,boolean same){
            try{
                JSONObject resolved=Configuration.game(data.getJSONObject("game"));
                if(!resolved.getString("mg_id").equals(Long.toString(parameters.mgId)))return false;
                if(!same)Configuration.resource(resolved.getJSONObject("resource"));
                if(same){for(String key:new String[]{"content_game_id","module","module_version","sdk_version"})if(!resolved.get(key).equals(launch.get(key)))return false;}
                else launch=resolved;
                String nextSession=data.getString("session_id"),nextTicket=data.getString("ticket");long until=data.getLong("expire_date"),delay=data.getLong("refresh_after_ms");
                if(!opaque(nextSession,128)||!opaque(nextTicket,2048)||until<=System.currentTimeMillis()||delay<0||!data.getString("room_id").equals(parameters.roomId)||!data.getString("mg_id").equals(Long.toString(parameters.mgId))||!data.getJSONObject("user_info").getString("uid").equals(parameters.userId)||same&&!nextSession.equals(sessionId))return false;
                sessionId=nextSession;ticket=nextTicket;expires=until;renewing=false;waitingCode=false;retryAttempt=0;
                if(codeDeadline!=null)main.removeCallbacks(codeDeadline);scheduleRefresh(Math.max(250,delay));return true;
            }catch(Exception e){return false;}
        }
        private void scheduleRefresh(long delay){if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}refreshTask=()->renew(null);main.postDelayed(refreshTask,delay);}
        private void retryRenew(String code){
            if(System.currentTimeMillis()>=expires){needCode();return;}
            long delay=Math.min(1000L << Math.min(retryAttempt++,3),Math.max(1,expires-System.currentTimeMillis()));
            if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}
            refreshTask=()->{if(System.currentTimeMillis()>=expires)needCode();else renew(code);};
            main.postDelayed(refreshTask,delay);
        }
        private void renew(String code){
            if(destroyed||failed)return;
            if(renewing){if(code!=null)pendingCode=code;return;}
            if(sessionId.isEmpty()){if(code!=null){currentCode=code;waitingCode=false;load();}else needCode();return;}
            if(waitingCode&&code==null)return;
            if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}renewing=true;
            long epoch=generation,id=++request;JSONObject body=object("session_id",sessionId);
            if(code!=null)try{body.put("code",code);}catch(Exception e){fail(2001,"invalid_argument");return;}
            final String bearer=ticket,path=code==null?"/v2/sdk/session/refresh":"/v2/sdk/session/reauthenticate";
            owner.http.work(()->owner.http.post(owner.config.origin+path,body,bearer),(result,error)->{
                if(!current(epoch,id))return;renewing=false;
                if(error!=null){
                    if(pendingCode!=null){String pending=pendingCode;pendingCode=null;renew(pending);return;}
                    if(error.code==2008||error.code==2009||error.code==2010||error.code==2018){needCode();return;}
                    if(error.code==TRANSPORT_ERROR||error.code==2016||error.code==2015){retryRenew(code);return;}
                    fail(error.code,error.message);return;
                }
                if(!accept((JSONObject)result,true)){fail(TRANSPORT_ERROR,"invalid_session_response");return;}
                connected=false;
                try{network.put("token",ticket);}catch(Exception e){fail(RUNTIME_ERROR,"invalid_ticket");return;}
                if(runtime!=null&&sceneReady){if(!moduleLoaded)loadRuntime();else sendPlatform(object("schema",2,"type","ticket","context",scope(),"payload",object("token",ticket,"expire_date",expires)).toString());}
                if(pendingCode!=null){String pending=pendingCode;pendingCode=null;renew(pending);}
            });
        }
        public void updateCode(String code){mainThread();if(destroyed||failed)return;if(!opaque(code,8192)){listener.onError(2001,"invalid_code");return;}renew(code);}
        private void needCode(){
            if(destroyed||failed)return;connected=false;
            if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}
            if(waitingCode){sessionState("needs_auth","needs_auth");return;}
            waitingCode=true;
            codeDeadline=()->{if(waitingCode)fail(2018,"authentication_deadline");};
            main.postDelayed(codeDeadline,30000);
            // The host may destroy or synchronously supply code from this callback.
            sessionState("needs_auth","needs_auth");
            if(!destroyed&&!failed&&waitingCode&&!renewing)listener.onExpireCode();
        }
        private void event(String raw){
            if(destroyed||failed)return;
            try{
                JSONObject e=new JSONObject(raw),c=scope();if(e.optInt("schema")!=2)return;
                java.util.Iterator<String> keys=c.keys();while(keys.hasNext()){String k=keys.next();if("generation".equals(k)?c.getLong(k)!=e.optLong(k):!c.get(k).equals(e.opt(k)))return;}
                switch(e.getString("type")){
                    case "connection":
                        String state=e.getString("state");connected="connected".equals(state);
                        if(connected){sessionState("connected","");maybeStarted();}
                        else if("reconnecting".equals(state)||"connecting".equals(state)||"authenticating".equals(state)||"synchronizing".equals(state))sessionState("reconnecting",state);
                        else if("credential-required".equals(state))renew(null);
                        else if("error".equals(state))fail(TRANSPORT_ERROR,"connection_failed");
                        break;
                    case "credential-required":renew(null);break;
                    case "state":
                        snapshot=e.getJSONObject("room");if(!snapshot.getString("id").equals(parameters.roomId)||snapshot.getLong("revision")<1)throw new IllegalArgumentException();
                        hasState=true;
                        state("gp_module_state",snapshot);
                        maybeStarted();break;
                    case "error":
                        String reason=e.getString("code");
                        if("needs_auth".equals(reason)||"unauthenticated".equals(reason)){needCode();break;}
                        if("compute_busy".equals(reason)||"stale_state".equals(reason)||"invalid_phase".equals(reason)||"room_full".equals(reason)){listener.onError(RUNTIME_ERROR,reason);break;}
                        fail("maintenance".equals(reason)?2017:"upgrade_required".equals(reason)?2013:RUNTIME_ERROR,reason);break;
                    default:break;
                }
            }catch(Exception e){fail(RUNTIME_ERROR,"invalid_runtime_event");}
        }
        private void player(String uid,String state,JSONObject value){
            if(destroyed)return;Map<String,String> entries=players.computeIfAbsent(uid,k->new HashMap<>());String json=value.toString();
            if(json.equals(entries.get(state)))return;entries.put(state,json);listener.onPlayerStateChange(uid,state,json);
        }
        private void state(String key,JSONObject value){if(destroyed)return;String json=value.toString();if(json.equals(states.get(key)))return;states.put(key,json);listener.onGameStateChange(key,json);}
        private void contentState(ContentState stage,long completedBytes,long totalBytes){
            if(destroyed||failed)return;
            JSONObject progress=object("stage",stage.name().toLowerCase(Locale.ROOT),"completedBytes",completedBytes,"totalBytes",totalBytes,"retryable",stage==ContentState.RETRYABLE_ERROR);
            if(stage==ContentState.RETRYABLE_ERROR||stage==ContentState.TERMINAL_ERROR){pendingContentError=progress;return;}
            contentPhase=stage.name().toLowerCase(Locale.ROOT);
            state("gp_loading",progress);
        }
        private void contentError(SdkError error){
            if(destroyed||failed)return;
            lastErrorReport=dev.gameplatform.sdk.internal.ErrorCatalogGenerated.report("core",error.getCode().name(),RUNTIME_ERROR,contentPhase,error.isRetryable());
            JSONObject pending=pendingContentError;pendingContentError=null;
            if(pending!=null){try{pending.put("error_report",lastErrorReport);}catch(org.json.JSONException impossible){throw new IllegalStateException(impossible);}state("gp_loading",pending);}
            fail(RUNTIME_ERROR,"runtime_error");
        }
        private void sessionState(String state,String reason){if(!destroyed)state("gp_session",object("state",state,"reason",reason));}
        private void maybeStarted(){if(!destroyed&&!failed&&!started&&sceneReady&&connected&&hasState&&!waitingCode&&System.currentTimeMillis()<expires){started=true;listener.onGameStarted();}}
        public void notifyStateChange(String state,String json,SendListener completion){
            mainThread();int code=0;String kind=null;JSONObject payload=object();
            try{
                if(destroyed||failed||!started||!connected||System.currentTimeMillis()>=expires)throw new Failure(INVALID_STATE,"invalid_state");
                JSONObject input=parse(json);
                if("app_common_open_sound".equals(state))setAudio(object("enabled",booleanField(input,"isOpen")));
                else if("app_common_game_sound_volume".equals(state)){int volume=integerField(input,"volume");if(volume<0||volume>100)throw new Failure(2001,"invalid_argument");setAudio(object("volume",volume/100f));}
                else {
                    if(!state.matches("[a-z][a-z0-9_]{0,127}"))throw new Failure(2001,"invalid_argument");
                    sendPlatform(object("schema",2,"type","command","context",scope(),"payload",object("name",state,"payload",input)).toString());
                }
            }catch(Failure e){code=e.code;}catch(Exception e){code=2001;}
            if(completion!=null){if(code==0)completion.onSuccess();else completion.onError(code,"command_rejected");}
        }
        public String getGameState(String state){mainThread();return states.getOrDefault(state,"{}");}
        public String getPlayerState(String uid,String state){mainThread();return players.containsKey(uid)?players.get(uid).getOrDefault(state,"{}"):"{}";}
        private void loadRuntime(){
            if(moduleLoaded||!sceneReady||waitingCode||System.currentTimeMillis()>=expires||destroyed||failed)return;
            try{network.put("token",ticket);moduleLoaded=true;sendPlatform(object("schema",2,"type","load","context",scope(),"payload",network).toString());}
            catch(Exception e){fail(RUNTIME_ERROR,"invalid_runtime_load");}
        }
        private void sendPlatform(String json){
            if(runtime==null||!sceneReady||destroyed)return;
            runtime.sendPlatformEvent("platform",json);
        }
        private void setAudio(JSONObject value){runtime.sendPlatformEvent("set-audio",value.toString());}
        public void pauseMG(){mainThread();view.pause(true);if(runtime!=null&&!destroyed)runtime.pause();}
        public void playMG(){mainThread();if(runtime!=null&&!destroyed)runtime.resume();view.pause(false);}
        private void fail(int code,String message){if(destroyed||failed)return;failed=true;connected=false;if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}if(codeDeadline!=null)main.removeCallbacks(codeDeadline);state("gp_session",object("state","failed","reason",message,"error_code",code,"error_report",lastErrorReport!=null?lastErrorReport:dev.gameplatform.sdk.internal.ErrorCatalogGenerated.report("platform",message,code,"session",null)));if(!destroyed)listener.onError(code,message);}
        public void destroyMG(){
            mainThread();if(destroyed)return;
            view.closeLayout();
            try {
                if(runtime!=null&&network!=null&&sceneReady)sendPlatform(object("schema",2,"type","destroy","context",scope(),"payload",object()).toString());
            } catch(SdkError error) {
                // Core also follows Activity destruction. Its terminal callback still
                // proves release; an already-destroyed Core needs no JS notification.
                if(error.getCode()!=SdkError.Code.SESSION_DESTROYED)throw error;
                android.util.Log.d("GamePlatformV2","Core lifecycle cleanup preceded platform teardown");
            }
            destroyed=true;generation=next();++request;
            if(refreshTask!=null){main.removeCallbacks(refreshTask);refreshTask=null;}if(codeDeadline!=null)main.removeCallbacks(codeDeadline);
            owner.http.cancel();
            if(!sessionId.isEmpty()&&!ticket.isEmpty()&&owner.config!=null){
                String origin=owner.config.origin,id=sessionId,bearer=ticket;
                Http revoke=owner.new Http();
                revoke.work(()->revoke.post(origin+"/v2/sdk/session/destroy",object("session_id",id),bearer),(v,e)->revoke.executor.shutdown());
            }
            boolean[] completed={false};
            Runnable deadline=()->{if(!completed[0])listener.onError(RUNTIME_ERROR,"destroy_not_confirmed");};
            main.postDelayed(deadline,8000);
            Runnable released=()->{if(completed[0])return;completed[0]=true;main.removeCallbacks(deadline);if(active==this)active=null;listener.onGameDestroyed();};
            GameSession old=runtime;runtime=null;
            view.removeAllViews();if(view.getParent() instanceof android.view.ViewGroup)((android.view.ViewGroup)view.getParent()).removeView(view);
            ticket="";sessionId="";currentCode=null;pendingCode=null;network=null;snapshot=null;states.clear();players.clear();parameters=null;
            if(old!=null)old.destroy(released);else released.run();
        }
    }

    private static final class Configuration {
        String origin,endpoint,environment;final Map<String,JSONObject> modules=new HashMap<>();
        static Configuration read(ServiceConfig service) throws Exception {
            URI h=new URI(service.baseUrl);
            if(!"https".equals(h.getScheme())||h.getHost()==null||h.getUserInfo()!=null||h.getQuery()!=null||h.getFragment()!=null||!(h.getPath().isEmpty()||h.getPath().equals("/"))||h.getPort() < -1||h.getPort()==0||h.getPort()>65535)throw new IllegalArgumentException("HTTPS root required");
            String host=h.getHost().toLowerCase(Locale.ROOT);int port=h.getPort()==443?-1:h.getPort();
            Configuration c=new Configuration();c.origin=new URI("https",null,host,port,"",null,null).toASCIIString();
            c.endpoint=new URI("wss",null,host,port,"/v2/ws",null,null).toASCIIString();return c;
        }
        static JSONObject game(JSONObject game)throws Exception {
            for(String key:new String[]{"mg_id","name","module","module_version","content_game_id","sdk_version"})if(!(game.opt(key) instanceof String))throw new Failure(2013,"invalid_game_descriptor");
            String id=game.getString("mg_id");long number=Long.parseLong(id);
            if(!game.getString("module_version").matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}")||number<=0||!id.equals(Long.toString(number))||!game.getString("sdk_version").equals(HJGameSdk.sdkVersion())||!game.getString("content_game_id").matches("[A-Za-z0-9][A-Za-z0-9._-]{0,127}")||!game.getString("module").matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}"))throw new Failure(2013,"invalid_game_descriptor");
            return game;
        }
        static void resource(JSONObject resource)throws Exception {
            for(String key:new String[]{"url","sha256","platform"})if(!(resource.opt(key) instanceof String))throw new Failure(2013,"invalid_game_resource");
            Object size=resource.get("size");if(!(size instanceof Long)&&!(size instanceof Integer))throw new Failure(2013,"invalid_game_resource");
            URI url=new URI(resource.getString("url"));long bytes=((Number)size).longValue();
            if(!"https".equals(url.getScheme())||url.getHost()==null||url.getUserInfo()!=null||url.getFragment()!=null||bytes<=0||bytes>64L*1024*1024||!resource.getString("sha256").matches("[0-9a-f]{64}")||!"android".equals(resource.getString("platform")))throw new Failure(2013,"invalid_game_resource");
        }
    }
    private static byte[] read(InputStream stream,int limit)throws Exception{
        if(stream==null)throw new Failure(TRANSPORT_ERROR,"invalid_response");
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();byte[] buffer=new byte[4096];int n;
        while((n=stream.read(buffer))!=-1){if(bytes.size()+n>limit)throw new Failure(TRANSPORT_ERROR,"response_too_large");bytes.write(buffer,0,n);}return bytes.toByteArray();
    }
    private interface Task { Object run() throws Exception; }
    private interface Completion { void done(Object result,Failure error); }
    private final class Http {
        final ThreadPoolExecutor executor=new ThreadPoolExecutor(0,2,15,TimeUnit.SECONDS,new ArrayBlockingQueue<>(4),r->{Thread t=new Thread(r,"GamePlatformV2-HTTP");t.setDaemon(true);return t;});
        final java.util.Set<HttpsURLConnection> connections=Collections.synchronizedSet(new java.util.HashSet<>());
        final ThreadLocal<AtomicBoolean> currentWork=new ThreadLocal<>();
        final Map<HttpsURLConnection,AtomicBoolean> owners=Collections.synchronizedMap(new HashMap<>());
        final java.util.Set<AtomicBoolean> completions=Collections.synchronizedSet(new java.util.HashSet<>());
        void work(Task task,Completion completion){
            AtomicBoolean finished=new AtomicBoolean();completions.add(finished);
            Runnable timeout=()->{if(finished.compareAndSet(false,true)){completions.remove(finished);synchronized(owners){for(Map.Entry<HttpsURLConnection,AtomicBoolean> entry:owners.entrySet())if(entry.getValue()==finished)entry.getKey().disconnect();}completion.done(null,new Failure(TRANSPORT_ERROR,"request_timeout"));}};
            main.postDelayed(timeout,8000);
            try{executor.execute(()->{
                if(finished.get())return;currentWork.set(finished);
                Object value=null;Failure error=null;
                try{value=task.run();}catch(Failure e){error=e;}catch(Exception e){error=new Failure(TRANSPORT_ERROR,"transport_error");}
                currentWork.remove();final Object result=value;final Failure failure=error;
                main.post(()->{main.removeCallbacks(timeout);completions.remove(finished);if(finished.compareAndSet(false,true))completion.done(result,failure);});
            });}catch(java.util.concurrent.RejectedExecutionException e){main.removeCallbacks(timeout);completions.remove(finished);if(finished.compareAndSet(false,true))completion.done(null,new Failure(2015,"rate_limited"));}
        }
        JSONObject post(String url,JSONObject body,String ticket)throws Exception{
            HttpsURLConnection c=(HttpsURLConnection)new java.net.URL(url).openConnection();connections.add(c);owners.put(c,currentWork.get());
            try{
                if(currentWork.get()!=null&&currentWork.get().get())throw new Failure(TRANSPORT_ERROR,"request_cancelled");
                c.setInstanceFollowRedirects(false);c.setRequestMethod("POST");c.setConnectTimeout(3000);c.setReadTimeout(3000);c.setUseCaches(false);c.setDoOutput(true);
                c.setRequestProperty("Content-Type","application/json");if(!ticket.isEmpty())c.setRequestProperty("Authorization","Bearer "+ticket);
                byte[] request=body.toString().getBytes(StandardCharsets.UTF_8);if(request.length>65536)throw new Failure(2001,"invalid_argument");
                c.setFixedLengthStreamingMode(request.length);try(java.io.OutputStream out=c.getOutputStream()){out.write(request);}
                int status=c.getResponseCode();if(status>=300&&status<400)throw new Failure(TRANSPORT_ERROR,"redirect_rejected");
                byte[] bytes;try(InputStream in=status>=400?c.getErrorStream():c.getInputStream()){bytes=read(in,256*1024);}
                JSONObject result=new JSONObject(new String(bytes,StandardCharsets.UTF_8));Object code=result.get("ret_code");
                if(!(code instanceof Integer))throw new Failure(TRANSPORT_ERROR,"invalid_response");
                if((Integer)code!=0){int known=(Integer)code;throw new Failure(known>=2001&&known<=2019?known:TRANSPORT_ERROR,known==2018?"needs_auth":"request_rejected");}
                if(status<200||status>=300)throw new Failure(TRANSPORT_ERROR,"invalid_response");
                return result.has("data")?result.getJSONObject("data"):new JSONObject();
            }finally{owners.remove(c);connections.remove(c);c.disconnect();}
        }
        void cancel(){synchronized(completions){for(AtomicBoolean complete:completions)complete.set(true);completions.clear();}executor.getQueue().clear();synchronized(connections){for(HttpsURLConnection c:connections)c.disconnect();connections.clear();}}
    }
}
