package dev.billiards.sdk;
import android.app.Activity;
import android.view.View;
import dev.gameplatform.sdk.GameSession;
import dev.gameplatform.sdk.ContentState;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import java.lang.reflect.*;
import static org.junit.Assert.*;
@RunWith(RobolectricTestRunner.class) @Config(sdk=34, manifest=Config.NONE)
public class PlatformLifecycleTest {
 static class Listener extends GamePlatformV2.GameListenerAdapter {int starts,destroys,loading; String lastLoading; public void onGameStateChange(String state,String json){if(state.equals("gp_loading")){loading++;lastLoading=json;}} public void onGameStarted(){starts++;}public void onGameDestroyed(){destroys++;}}
 static class Runtime implements GameSession {
  Runnable released; int events; String payload; public View getView(){return null;}public void configurePlatform(String json){}public void sendPlatformEvent(String event,String json){events++;payload=json;}
  public void load(){}public void pause(){}public void resume(){}public void destroy(){}public void destroy(Runnable completion){released=completion;}public void close(){}
 }
 static void set(Object target,String key,Object value)throws Exception {Field f=target.getClass().getDeclaredField(key);f.setAccessible(true);f.set(target,value);}
 static GamePlatformV2.GameController game(Activity host,Listener listener)throws Exception {
  Constructor<GamePlatformV2.GameController> c=GamePlatformV2.GameController.class.getDeclaredConstructor(GamePlatformV2.class,Activity.class,GamePlatformV2.LoadParams.class,GamePlatformV2.GameListener.class);c.setAccessible(true);
  GamePlatformV2 owner=new GamePlatformV2(host);set(owner,"config",configuration());return c.newInstance(owner,host,new GamePlatformV2.LoadParams("user","room","code",1001,"zh-CN"),listener);
 }
 @Test public void releaseWaitsForCoreAndNotifiesOnce()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();Listener listener=new Listener();GamePlatformV2.GameController game=game(host,listener);Runtime runtime=new Runtime();set(game,"runtime",runtime);
  Field active=GamePlatformV2.class.getDeclaredField("active");active.setAccessible(true);active.set(null,game);
  try {game.destroyMG();game.destroyMG();assertEquals(0,listener.destroys);assertSame(game,active.get(null));assertNotNull(runtime.released);
   runtime.released.run();runtime.released.run();assertEquals(1,listener.destroys);assertNull(active.get(null));
  }finally {active.set(null,null);host.finish();}
 }
 @Test public void destroyingAfterCoreActivityCleanupStillAwaitsAndConfirmsRelease()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();Listener listener=new Listener();GamePlatformV2.GameController game=game(host,listener);
  Runtime runtime=new Runtime(){@Override public void sendPlatformEvent(String event,String json){throw new dev.gameplatform.sdk.SdkError(dev.gameplatform.sdk.SdkError.Code.SESSION_DESTROYED,"already destroyed by Activity");}};
  set(game,"runtime",runtime);set(game,"sceneReady",true);set(game,"network",new org.json.JSONObject());
  Field ownerField=game.getClass().getDeclaredField("owner");ownerField.setAccessible(true);Object owner=ownerField.get(game);set(owner,"params",new GamePlatformV2.InitParams("app","key","user",new GamePlatformV2.ServiceConfig("https://platform.example")));
  Field active=GamePlatformV2.class.getDeclaredField("active");active.setAccessible(true);active.set(null,game);
  try {game.destroyMG();assertNotNull(runtime.released);assertEquals(0,listener.destroys);assertSame(game,active.get(null));runtime.released.run();runtime.released.run();assertEquals(1,listener.destroys);assertNull(active.get(null));}
  finally {active.set(null,null);host.finish();}
 }
 @Test public void startRequiresSceneConnectionStateAndCurrentCredential()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();Listener listener=new Listener();GamePlatformV2.GameController game=game(host,listener);
  Method ready=game.getClass().getDeclaredMethod("maybeStarted");ready.setAccessible(true);
  set(game,"sceneReady",true);set(game,"connected",true);set(game,"hasState",true);set(game,"expires",1L);ready.invoke(game);assertEquals(0,listener.starts);
  set(game,"expires",System.currentTimeMillis()+60000);set(game,"waitingCode",true);ready.invoke(game);assertEquals(0,listener.starts);
  set(game,"waitingCode",false);set(game,"hasState",false);ready.invoke(game);assertEquals(0,listener.starts);
  set(game,"hasState",true);ready.invoke(game);ready.invoke(game);assertEquals(1,listener.starts);game.destroyMG();host.finish();
 }
 @Test public void firstLoadUsesCurrentTicketOnlyAfterReady()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();Listener listener=new Listener();GamePlatformV2.GameController game=game(host,listener);Runtime runtime=new Runtime();set(game,"runtime",runtime);
  Field ownerField=game.getClass().getDeclaredField("owner");ownerField.setAccessible(true);Object owner=ownerField.get(game);
  set(owner,"params",new GamePlatformV2.InitParams("app","key","user",new GamePlatformV2.ServiceConfig("https://platform.example")));
  set(game,"sessionId","session");set(game,"ticket","latest-after-download");set(game,"network",new org.json.JSONObject().put("token","old-before-download"));
  Method load=game.getClass().getDeclaredMethod("loadRuntime");load.setAccessible(true);
  set(game,"expires",System.currentTimeMillis()+60000);load.invoke(game);assertEquals(0,runtime.events);
  set(game,"sceneReady",true);set(game,"expires",1L);load.invoke(game);assertEquals(0,runtime.events);
  set(game,"expires",System.currentTimeMillis()+60000);load.invoke(game);load.invoke(game);
  assertEquals(1,runtime.events);org.json.JSONObject message=new org.json.JSONObject(runtime.payload);
  assertEquals("load",message.getString("type"));assertEquals("latest-after-download",message.getJSONObject("payload").getString("token"));
  game.destroyMG();runtime.released.run();host.finish();
 }

 @Test public void publicLoadingUsesCoreProgressAndStopsAfterDestroy()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();Listener listener=new Listener();GamePlatformV2.GameController game=game(host,listener);
  Method state=game.getClass().getDeclaredMethod("contentState",ContentState.class,long.class,long.class);state.setAccessible(true);
  state.invoke(game,ContentState.DOWNLOADING,100L,1000L);
  org.json.JSONObject data=new org.json.JSONObject(listener.lastLoading);assertEquals("downloading",data.getString("stage"));assertEquals(100L,data.getLong("completedBytes"));assertEquals(1000L,data.getLong("totalBytes"));assertFalse(data.getBoolean("retryable"));
  state.invoke(game,ContentState.DOWNLOADING,100L,1000L);assertEquals(1,listener.loading);
  state.invoke(game,ContentState.DOWNLOADING,200L,1000L);assertEquals(2,listener.loading);
  state.invoke(game,ContentState.READY,1000L,1000L);assertEquals(0,listener.starts);
  state.invoke(game,ContentState.RETRYABLE_ERROR,0L,0L);
  assertEquals("ready",new org.json.JSONObject(listener.lastLoading).getString("stage"));
  Method error=game.getClass().getDeclaredMethod("contentError",dev.gameplatform.sdk.SdkError.class);error.setAccessible(true);
  error.invoke(game,new dev.gameplatform.sdk.SdkError(dev.gameplatform.sdk.SdkError.Code.NETWORK,"fixture",true,null));
  assertTrue(new org.json.JSONObject(listener.lastLoading).getBoolean("retryable"));
  assertEquals("RESOURCE_NETWORK",new org.json.JSONObject(listener.lastLoading).getJSONObject("error_report").getString("key"));
  int events=listener.loading;set(game,"failed",true);state.invoke(game,ContentState.CHECKING,0L,0L);assertEquals(events,listener.loading);
  set(game,"failed",false);game.destroyMG();state.invoke(game,ContentState.DOWNLOADING,500L,1000L);assertEquals(events,listener.loading);host.finish();
 }

 @Test @Config(sdk=28, manifest=Config.NONE) public void serverDescriptorUsesSdkReleaseAndHasNoLocalGameWhitelist()throws Exception {
  Class<?> configuration=Class.forName("dev.billiards.sdk.GamePlatformV2$Configuration");Method parse=configuration.getDeclaredMethod("game",org.json.JSONObject.class);parse.setAccessible(true);
  org.json.JSONObject descriptor=new org.json.JSONObject().put("mg_id","20000001").put("name","Billiards").put("module","registered-module").put("module_version","7").put("content_game_id","server-content").put("catalog_url","https://content.example.test/catalog").put("catalog_channel","release-a").put("sdk_version",dev.gameplatform.sdk.HJGameSdk.sdkVersion());
  assertSame(descriptor,parse.invoke(null,descriptor));
  descriptor.put("sdk_version","wrong-release");
  try{parse.invoke(null,descriptor);fail("Wrong SDK release must be rejected");}catch(InvocationTargetException expected){assertEquals("invalid_game_descriptor",expected.getCause().getMessage());}
 }
 @Test public void initialSessionRequiresResourceAndRenewalCannotReselectIt()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();GamePlatformV2.GameController game=game(host,new Listener());
  org.json.JSONObject launch=new org.json.JSONObject().put("mg_id","1001").put("name","Game").put("module","gomoku").put("module_version","1").put("content_game_id","gomoku").put("sdk_version",dev.gameplatform.sdk.HJGameSdk.sdkVersion());
  org.json.JSONObject response=new org.json.JSONObject().put("game",launch).put("session_id","s").put("ticket","ticket").put("expire_date",System.currentTimeMillis()+60000).put("refresh_after_ms",10000).put("room_id","room").put("mg_id","1001").put("user_info",new org.json.JSONObject().put("uid","user"));
  Method accept=game.getClass().getDeclaredMethod("accept",org.json.JSONObject.class,boolean.class);accept.setAccessible(true);
  assertFalse((Boolean)accept.invoke(game,response,false));
  org.json.JSONObject resource=new org.json.JSONObject().put("url","https://example.test/g.zip").put("size",123).put("sha256",new String(new char[64]).replace('\0','a')).put("platform","android");launch.put("resource",resource);
  assertTrue((Boolean)accept.invoke(game,response,false));
  org.json.JSONObject renewal=new org.json.JSONObject(launch.toString());renewal.remove("resource");response.put("game",renewal).put("ticket","next");
  assertTrue((Boolean)accept.invoke(game,response,true));
  Field selected=game.getClass().getDeclaredField("launch");selected.setAccessible(true);assertSame(resource,((org.json.JSONObject)selected.get(game)).getJSONObject("resource"));
  game.destroyMG();host.finish();
 }
 @Test public void loadDelegatesAuthorizationToGoEvenWhenInitListIsEmpty()throws Exception {
  Activity host=Robolectric.buildActivity(Activity.class).setup().get();GamePlatformV2 owner=new GamePlatformV2(host);set(owner,"initialized",true);set(owner,"params",new GamePlatformV2.InitParams("app","key","user",new GamePlatformV2.ServiceConfig("https://platform.example")));
  Listener listener=new Listener();GamePlatformV2.GameController game=owner.loadMG(host,new GamePlatformV2.LoadParams("user","room","code",20000002,"zh-CN"),listener);
  Field failed=game.getClass().getDeclaredField("failed");failed.setAccessible(true);assertFalse(failed.getBoolean(game));
  Field active=GamePlatformV2.class.getDeclaredField("active");active.setAccessible(true);assertSame(game,active.get(null));
  game.destroyMG();active.set(null,null);host.finish();
 }

 static Object configuration()throws Exception {
  Class<?> type=Class.forName("dev.billiards.sdk.GamePlatformV2$Configuration");Method read=type.getDeclaredMethod("read",GamePlatformV2.ServiceConfig.class);read.setAccessible(true);
  Object value=read.invoke(null,new GamePlatformV2.ServiceConfig("https://platform.example"));set(value,"environment","test");return value;
 }
 @Test public void hostServiceContractUsesSharedVectorsWithoutEnvironmentAssets()throws Exception {
  java.nio.file.Path file=java.nio.file.Paths.get("../contracts/game-platform-v2/service-config-vectors.json");
  if(!java.nio.file.Files.exists(file))file=java.nio.file.Paths.get("../../contracts/game-platform-v2/service-config-vectors.json");
  org.json.JSONObject vectors=new org.json.JSONObject(new String(java.nio.file.Files.readAllBytes(file),java.nio.charset.StandardCharsets.UTF_8));
  Class<?> type=Class.forName("dev.billiards.sdk.GamePlatformV2$Configuration");Method read=type.getDeclaredMethod("read",GamePlatformV2.ServiceConfig.class);read.setAccessible(true);
  org.json.JSONArray valid=vectors.getJSONArray("validServices");
  for(int i=0;i<valid.length();i++){
   org.json.JSONObject expected=valid.getJSONObject(i);Object actual=read.invoke(null,new GamePlatformV2.ServiceConfig(expected.getString("baseUrl")));
   for(String field:new String[]{"origin","endpoint"}){Field f=type.getDeclaredField(field);f.setAccessible(true);assertEquals(expected.getString(field),f.get(actual));}
  }
  org.json.JSONArray invalid=vectors.getJSONArray("invalidServices");
  for(int i=0;i<invalid.length();i++)try{read.invoke(null,new GamePlatformV2.ServiceConfig(invalid.getString(i)));fail("Invalid service accepted");}catch(InvocationTargetException expected){assertTrue(expected.getCause() instanceof Exception);}
  Method environment=GamePlatformV2.class.getDeclaredMethod("runtimeEnvironment",org.json.JSONObject.class);environment.setAccessible(true);
  valid=vectors.getJSONArray("validEnvironments");for(int i=0;i<valid.length();i++)assertEquals(valid.get(i),environment.invoke(null,new org.json.JSONObject().put("environment",valid.get(i))));
  invalid=vectors.getJSONArray("invalidEnvironments");
  for(int i=-1;i<invalid.length();i++){
   org.json.JSONObject body=new org.json.JSONObject();if(i>=0)body.put("environment",invalid.get(i));
   try{environment.invoke(null,body);fail("Invalid runtime environment accepted");}catch(InvocationTargetException expected){assertEquals("invalid_runtime_context",expected.getCause().getMessage());Field code=expected.getCause().getClass().getDeclaredField("code");code.setAccessible(true);assertEquals(2013,code.getInt(expected.getCause()));}
  }
 }

}
