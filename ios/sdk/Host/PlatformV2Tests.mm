#import "PlatformV2Tests.h"
#import "GamePlatformV2.h"
#import <HJGameCore/HJGameCore-Swift.h>

@interface GPContractListener : NSObject <GPGameListener>
@property(nonatomic) NSUInteger errors,destroyed,started,expired;
@property(nonatomic,copy) void (^stateHandler)(NSString *,NSString *);
@end
@implementation GPContractListener
- (void)onGameStarted { self.started++; }
- (void)onExpireCode { self.expired++; }
- (void)onGameDestroyed { NSCAssert(NSThread.isMainThread,@"main callback");self.destroyed++; }
- (void)onGameStateChange:(NSString *)state dataJson:(NSString *)json { if(self.stateHandler)self.stateHandler(state,json); }
- (void)onPlayerStateChange:(NSString *)uid state:(NSString *)state dataJson:(NSString *)json {}
- (void)onError:(NSInteger)code message:(NSString *)message { NSCAssert(NSThread.isMainThread,@"main callback");self.errors++; }
@end
// Test-only access to real transitions; no test method is exported by the SDK.
@interface GPGameController (ContractReentry)
- (void)requireCode;
- (void)renew:(NSString *)code;
- (NSDictionary *)context;
- (void)event:(NSString *)event data:(NSDictionary *)data;
- (void)loadRuntime;
- (BOOL)acceptSession:(NSDictionary *)data sameSession:(BOOL)same;
- (void)maybeStarted;
- (void)gameEvent:(NSString *)json;
- (void)gameFailed:(NSError *)error;
- (void)contentStateChanged:(HJContentState)state completedBytes:(int64_t)completedBytes totalBytes:(int64_t)totalBytes;
@end
@interface GPContractHTTP : NSObject
@property(nonatomic,strong) NSMutableArray<NSString *> *paths;
@property(nonatomic,copy) void (^pending)(NSDictionary *,NSInteger,NSString *);
@property(nonatomic,strong) NSDictionary *inlineResponse;
@end
@implementation GPContractHTTP
- (instancetype)init { if((self=[super init]))_paths=[NSMutableArray new];return self; }
- (void)post:(NSString *)path body:(NSDictionary *)body ticket:(NSString *)ticket completion:(void (^)(NSDictionary *,NSInteger,NSString *))completion {
    [self.paths addObject:path];self.pending=completion;
    if(self.inlineResponse){NSDictionary *response=self.inlineResponse;self.inlineResponse=nil;self.pending=nil;completion(response,0,@"");}
}
- (void)cancel { self.pending=nil; }
@end
// SDK boundary double delays the same public completion used by the real Core.
// Core's delivery/runtime ownership and native pause tests run separately.
@interface GPContractRuntime : NSObject
@property(nonatomic,copy) void (^released)(void);
@property(nonatomic,strong) NSMutableArray *messages;
- (BOOL)sendPlatformEvent:(NSString *)event payloadJSON:(NSString *)payload error:(NSError **)error;
- (BOOL)destroyWithCompletion:(void (^)(void))completion error:(NSError **)error;
@end
@implementation GPContractRuntime
- (BOOL)sendPlatformEvent:(NSString *)event payloadJSON:(NSString *)payload error:(NSError **)error {if(!self.messages)self.messages=[NSMutableArray new];[self.messages addObject:[NSJSONSerialization JSONObjectWithData:[payload dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]];return YES;}
- (BOOL)destroyWithCompletion:(void (^)(void))completion error:(NSError **)error {self.released=completion;return YES;}
@end
static void GPRuntimeReleaseChecks(void (^check)(BOOL,NSString *)) {
    GPContractListener *listener=[GPContractListener new];GPGameController *game=[GPGameController new];
    GPContractRuntime *runtime=[GPContractRuntime new];
    [game setValue:listener forKey:@"listener"];[game setValue:runtime forKey:@"runtime"];
    [game destroyMG];[game destroyMG];
    check(listener.destroyed==0 && runtime.released!=nil,@"V2 destruction waits for the Core release completion");
    runtime.released();runtime.released();
    check(listener.destroyed==1 && [game valueForKey:@"runtime"]==nil,@"Core completion releases V2 exactly once");
}
static NSDictionary *GPTestLaunch(void) {
    return @{@"mg_id":@"1001",@"name":@"unit game",@"module":@"unit-module",@"module_version":@"1",@"content_game_id":@"unit-content",
        @"catalog_url":@"https://content.example.test/catalog",@"catalog_channel":@"unit-channel",@"sdk_version":HJGameSDK.sdkVersion};
}
static GPGameController *GPReentryController(GPContractListener *listener,GPContractHTTP *http,BOOL hasSession) {
    GPGameController *game=[GPGameController new];
    [game setValue:listener forKey:@"listener"];[game setValue:http forKey:@"http"];[game setValue:GPTestLaunch() forKey:@"launch"];
    [game setValue:[GPContractRuntime new] forKey:@"runtime"];
    [game setValue:[[GPInitParams alloc] initWithAppId:@"app" appKey:@"key" userId:@"test-user" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://platform.example"]] forKey:@"initial"];
    id configuration=[NSClassFromString(@"GPConfiguration") new];[configuration setValue:@"test" forKey:@"environment"];[game setValue:configuration forKey:@"configuration"];
    [game setValue:[[GPLoadParams alloc] initWithUserId:@"test-user" roomId:@"test-room" code:@"test-code" mgId:1001 language:@"zh-CN"] forKey:@"parameters"];
    [game setValue:hasSession?@"test-session":@"" forKey:@"sessionID"];
    [game setValue:@"" forKey:@"ticket"];
    [game setValue:@((int64_t)(NSDate.date.timeIntervalSince1970*1000)+60000) forKey:@"expires"];
    return game;
}
static void GPDestroyContractController(GPGameController *game) {
    // This is a controller/HTTP boundary test: never send a real best-effort revoke.
    id runtime=[game valueForKey:@"runtime"];
    [game setValue:@"" forKey:@"ticket"];[game destroyMG];
    if([runtime isKindOfClass:GPContractRuntime.class] && [(GPContractRuntime *)runtime released]) [(GPContractRuntime *)runtime released]();
}
static void GPReentryContractChecks(void (^check)(BOOL,NSString *)) {
    {
        GPContractListener *listener=[GPContractListener new];GPGameController *game=[GPGameController new];
        [game setValue:listener forKey:@"listener"];__block NSDictionary *failure=nil;
        listener.stateHandler=^(NSString *state,NSString *json){if([state isEqual:@"gp_session"])failure=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];};
        [game gameFailed:[NSError errorWithDomain:@"future" code:999 userInfo:nil]];
        check([failure[@"error_code"] integerValue]==2104 && [failure[@"error_report"][@"key"] isEqual:@"UNKNOWN"],@"unknown Core failure preserves the legacy code and uses the compiled fallback");
        check(failure[@"error_report"][@"sourceRetryable"]==nil && [failure[@"error_report"][@"catalogSha256"] length]==64,@"unknown retryability stays absent and catalog identity is compiled");
        [game destroyMG];
    }
    {
        GPContractListener *listener=[GPContractListener new];GPGameController *game=[GPGameController new];
        [game setValue:listener forKey:@"listener"];__block NSUInteger callbacks=0;__block NSDictionary *last=nil;
        listener.stateHandler=^(NSString *state,NSString *json){if([state isEqual:@"gp_loading"]){callbacks++;last=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];}};
        [game contentStateChanged:HJContentStateDownloading completedBytes:100 totalBytes:1000];
        check([last[@"stage"] isEqual:@"downloading"] && [last[@"completedBytes"] longLongValue]==100 && [last[@"totalBytes"] longLongValue]==1000 && ![last[@"retryable"] boolValue],@"public loading forwards actual Core bytes");
        [game contentStateChanged:HJContentStateReady completedBytes:1000 totalBytes:1000];
        check(listener.started==0,@"Core ready is not authoritative game started");
        [game contentStateChanged:HJContentStateRetryableError completedBytes:0 totalBytes:0];
        check([last[@"stage"] isEqual:@"ready"],@"failed progress waits for its concrete Core error in the same callback chain");
        [game gameFailed:[NSError errorWithDomain:@"HJGameSDK" code:14 userInfo:@{@"codeName":@"NETWORK",@"retryable":@YES}]];
        check([last[@"retryable"] boolValue],@"Core retryability is preserved");
        check([last[@"error_report"][@"key"] isEqual:@"RESOURCE_NETWORK"] && [last[@"error_report"][@"sourceRetryable"] boolValue],@"compiled error report is available before terminal progress can destroy the host");
        NSUInteger count=callbacks;[game setValue:@YES forKey:@"terminalFailure"];
        [game contentStateChanged:HJContentStateChecking completedBytes:0 totalBytes:0];
        check(callbacks==count,@"terminal controller ignores late progress");
        [game destroyMG];[game contentStateChanged:HJContentStateDownloading completedBytes:200 totalBytes:1000];
        check(callbacks==count,@"destroyed controller ignores late progress");
    }

    {
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);GPContractRuntime *runtime=[GPContractRuntime new];
        id config=[NSClassFromString(@"GPConfiguration") new];[config setValue:@"test" forKey:@"environment"];[config setValue:@"wss://platform.invalid/v2/ws" forKey:@"endpoint"];
        [game setValue:config forKey:@"configuration"];[game setValue:@"billiards" forKey:@"module"];[game setValue:runtime forKey:@"runtime"];[game setValue:@YES forKey:@"attached"];
        [game setValue:@"latest-after-download" forKey:@"ticket"];
        [game loadRuntime];check(runtime.messages.count==0,@"V2 must wait for Core scene ready");
        [game setValue:@YES forKey:@"sceneReady"];[game setValue:@1 forKey:@"expires"];[game loadRuntime];check(runtime.messages.count==0,@"expired initial ticket cannot start network");
        [game setValue:@((int64_t)(NSDate.date.timeIntervalSince1970*1000)+60000) forKey:@"expires"];
        [game loadRuntime];[game loadRuntime];
        check(runtime.messages.count==1 && [runtime.messages[0][@"type"] isEqual:@"load"] && [runtime.messages[0][@"payload"][@"token"] isEqual:@"latest-after-download"],@"first ready load uses latest ticket exactly once");
        [game setValue:@"" forKey:@"ticket"];[game destroyMG];runtime.released();
    }

    {
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);
        NSDictionary *response=@{@"game":GPTestLaunch(),@"session_id":@"test-session",@"ticket":@"ticket",@"expire_date":@((int64_t)(NSDate.date.timeIntervalSince1970*1000)+60000),
            @"refresh_after_ms":@10000,@"room_id":@"test-room",@"mg_id":@"1001",@"user_info":@{@"uid":@"test-user"}};
        check([game acceptSession:response sameSession:YES],@"renewal accepts identical authorized descriptor");
        for(NSString *key in @[@"module",@"module_version",@"content_game_id",@"sdk_version"]){
            NSMutableDictionary *mutated=[response mutableCopy],*descriptor=[GPTestLaunch() mutableCopy];
            descriptor[key]=[key isEqual:@"catalog_url"]?@"https://other.example.test/catalog":@"changed";mutated[@"game"]=descriptor;
            check(![game acceptSession:mutated sameSession:YES],@"renewal cannot switch authorized content identity");
        }
        check(![game acceptSession:response sameSession:NO],@"first session requires resource even if legacy catalog exists");
        NSMutableDictionary *first=[response mutableCopy],*selected=[GPTestLaunch() mutableCopy];
        selected[@"resource"]=@{@"url":@"https://example.test/game.zip",@"size":@123,@"sha256":[@"" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],@"platform":@"ios"};first[@"game"]=selected;
        check([game acceptSession:first sameSession:NO],@"first session admits authenticated direct resource");
        check([game acceptSession:response sameSession:YES],@"renewal needs no resource");
        check([[[game valueForKey:@"launch"] objectForKey:@"resource"] isEqual:selected[@"resource"]],@"renewal retains initial selected resource");
        [game setValue:@YES forKey:@"sceneReady"];[game maybeStarted];check(listener.started==0,@"scene alone cannot start game");
        [game setValue:@YES forKey:@"connected"];[game maybeStarted];check(listener.started==0,@"connection requires authority state");
        NSMutableDictionary *event=[[game context] mutableCopy];event[@"schema"]=@2;event[@"type"]=@"state";event[@"room"]=@{@"id":@"test-room",@"revision":@1};
        [game event:@"networkChanged" data:event];[game maybeStarted];check(listener.started==1,@"first authority state starts exactly once");
        [game gameEvent:@"{\"type\":\"game-state\",\"payload\":{\"state\":\"mg_common_game_state\",\"value\":{\"gameState\":2}}}"];
        check([[game getGameState:@"mg_common_game_state"] containsString:@"2"],@"game bundle owns game-state projection");
        GPDestroyContractController(game);
    }
    for(NSNumber *hasSession in @[@NO,@YES]){
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,hasSession.boolValue);
        __weak GPGameController *weak=game;
        listener.stateHandler=^(NSString *state,NSString *json){if([state isEqual:@"gp_session"])[weak updateCode:@"replacement-code"];};
        @try {
            [game requireCode];
            check(http.paths.count==1 && [http.paths.firstObject isEqual:hasSession.boolValue?@"/v2/sdk/session/reauthenticate":@"/v2/sdk/session"],@"synchronous code starts exactly one authentication request");
            check(listener.expired==0,@"synchronous code suppresses duplicate expiry callback");
            check([[game valueForKey:@"credentialTimer"] isValid],@"inflight authentication retains original credential deadline");
        }@finally{GPDestroyContractController(game);}
    }
    {
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);__weak GPGameController *weak=game;
        http.inlineResponse=@{@"session_id":@"test-session",@"ticket":@"test-ticket",@"expire_date":@((int64_t)(NSDate.date.timeIntervalSince1970*1000)+60000),
            @"game":GPTestLaunch(),@"refresh_after_ms":@10000,@"room_id":@"test-room",@"mg_id":@"1001",@"user_info":@{@"uid":@"test-user"}};
        listener.stateHandler=^(NSString *state,NSString *json){if([state isEqual:@"gp_session"])[weak updateCode:@"replacement-code"];};
        @try {
            [game requireCode];
            check(http.paths.count==1 && listener.expired==0,@"inline successful authentication does not emit late expiry");
            check([game valueForKey:@"credentialTimer"]==nil,@"accepted session removes preinstalled credential deadline");
        }@finally{GPDestroyContractController(game);}
    }
    for(NSNumber *failure in @[@2008,@2009,@2010,@2018]){
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);
        @try {
            [game renew:nil];http.pending(nil,failure.integerValue,@"credential_failure");
            check(![[game valueForKey:@"terminalFailure"] boolValue] && listener.expired==1,@"renewal credential failures retain renewable controller");
            NSTimer *deadline=[game valueForKey:@"credentialTimer"];NSUInteger count=http.paths.count;
            [game updateCode:@""];
            check(listener.errors==1 && ![[game valueForKey:@"terminalFailure"] boolValue],@"invalid updateCode is an operation error");
            check([game valueForKey:@"credentialTimer"]==deadline && http.paths.count==count,@"invalid code preserves original deadline and sends no HTTP");
            NSMutableDictionary *event=[[game context] mutableCopy];event[@"schema"]=@2;event[@"type"]=@"credential-required";
            [game event:@"networkChanged" data:event];check(http.paths.count==count,@"duplicate credential event does not refresh while waiting for code");
            [game updateCode:@"replacement"];http.pending(@{@"session_id":@"test-session",@"ticket":@"new-ticket",@"expire_date":@((int64_t)(NSDate.date.timeIntervalSince1970*1000)+60000),
                @"game":GPTestLaunch(),@"refresh_after_ms":@10000,@"room_id":@"test-room",@"mg_id":@"1001",@"user_info":@{@"uid":@"test-user"}},0,@"");
            check(![[game valueForKey:@"waitingCode"] boolValue] && [game valueForKey:@"credentialTimer"]==nil,@"valid replacement recovers same session after rejected input");
        }@finally{GPDestroyContractController(game);}
    }
    {
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);
        @try {
            NSMutableDictionary *event=[[game context] mutableCopy];event[@"schema"]=@2;event[@"type"]=@"credential-required";
            [game event:@"networkChanged" data:event];[game event:@"networkChanged" data:event];
            check(http.paths.count==1 && listener.expired==0,@"credential-required attempts one refresh before asking host");
            [game setValue:@YES forKey:@"started"];[game setValue:@YES forKey:@"connected"];
            for(NSString *json in @[@"{\"isOpen\":true}",@"{\"isOpen\":false}"]){
                __block NSInteger result=-1;[game notifyStateChange:@"app_common_open_sound" dataJson:json completion:^(NSInteger code,NSString *message){result=code;}];
                check(result==0,@"both sound boolean values are accepted");
            }
            GPContractRuntime *audioRuntime=[game valueForKey:@"runtime"];
            check(audioRuntime.messages.count==2 && [audioRuntime.messages[0][@"enabled"] isEqual:@YES] && [audioRuntime.messages[1][@"enabled"] isEqual:@NO],@"audio values travel through the generic platform boundary");
            for(NSString *json in @[@"{\"volume\":-1}",@"{\"volume\":101}",@"{\"volume\":true}"]){
                __block NSInteger result=-1;[game notifyStateChange:@"app_common_game_sound_volume" dataJson:json completion:^(NSInteger code,NSString *message){result=code;}];
                check(result==2001,@"invalid supported sound parameters report invalid_argument");
            }
        }@finally{GPDestroyContractController(game);}
    }
    for(NSNumber *destroy in @[@YES,@NO]){
        GPContractListener *listener=[GPContractListener new];GPContractHTTP *http=[GPContractHTTP new];
        GPGameController *game=GPReentryController(listener,http,YES);__weak GPGameController *weak=game;
        listener.stateHandler=^(NSString *state,NSString *json){
            if(![state isEqual:@"gp_session"])return;
            if(destroy.boolValue)GPDestroyContractController(weak);else [weak updateCode:@"replacement-code"];
        };
        @try {
            [game renew:nil];void (^response)(NSDictionary *,NSInteger,NSString *)=http.pending;
            http.pending=nil;check(response!=nil,@"refresh request uses controlled HTTP completion");
            response(nil,GPClientErrorTransport,@"temporary_transport");
            check([game valueForKey:@"refreshTimer"]==nil,@"obsolete refresh response cannot install retry timer after host callback");
            check(listener.expired==0 && listener.errors==0,@"reentrant transient error emits no expiry or terminal error");
            check(destroy.boolValue?(listener.destroyed==1):(http.paths.count==2),@"host destroy or replacement request completes once");
        }@finally{GPDestroyContractController(game);}
    }
}
BOOL GPPlatformRunContractTests(NSURL *output) {
    NSMutableArray *checks=[NSMutableArray new];
    void (^check)(BOOL,NSString *)=^(BOOL condition,NSString *name){if(!condition)@throw [NSException exceptionWithName:@"GPContract" reason:name userInfo:nil];[checks addObject:name];};
    @try {
        GPRuntimeReleaseChecks(check);
        GPReentryContractChecks(check);
        GamePlatformV2 *sdk=[GamePlatformV2 new];check(sdk.getMGList.count==0,@"uninitialized catalog is empty");
        __block NSInteger initCode=0;
        [sdk initSDK:[[GPInitParams alloc] initWithAppId:@"app" appKey:@"key" userId:@"\n" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://platform.example"]] completion:^(NSInteger code,NSString *message){check(NSThread.isMainThread,@"init callback main");initCode=code;}];
        check(initCode==2001,@"invalid identity rejected before network");
        initCode=0;
        [sdk initSDK:[[GPInitParams alloc] initWithAppId:@"app" appKey:@"key" userId:@"用户/alpha" service:[[GPServiceConfig alloc] initWithBaseURL:@"http://invalid.example"]] completion:^(NSInteger code,NSString *message){initCode=code;}];
        check(initCode==2001,@"invalid service cannot fallback");
        GPInitParams *params=[[GPInitParams alloc] initWithAppId:@"app" appKey:@"key" userId:@"用户/alpha" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://platform.example"]];
        check([params.userId isEqual:@"用户/alpha"],@"opaque user preserved");
        check(![params respondsToSelector:NSSelectorFromString(@"endpoint")] && ![params respondsToSelector:NSSelectorFromString(@"serverURL")],@"no independent auth or WebSocket URL parameter");
        GPContractListener *listener=[GPContractListener new];
        GPGameController *game=[sdk loadMG:[[GPLoadParams alloc] initWithUserId:@"用户" roomId:@"房间" code:@"code" mgId:1001 language:@"zh-CN"] listener:listener];
        check([game getGameView]!=nil,@"controller returns embeddable view");
        __block NSInteger notification=0;
        [game notifyStateChange:@"app_common_self_in" dataJson:@"{\"isIn\":true}" completion:^(NSInteger code,NSString *message){notification=code;}];
        check(notification==GPClientErrorInvalidState,@"commands rejected before authoritative start");
        check([[game getGameState:@"mg_common_game_state"] isEqual:@"{}"],@"no invented state");
        [game destroyMG];[game destroyMG];[game updateCode:@"late-code"];
        check(listener.destroyed==1 && listener.started==0,@"destroy exactly once; no synthetic start");
        NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:.05];while([deadline timeIntervalSinceNow]>0)[NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:deadline];
        check(listener.errors==0,@"destroy fences queued callback");[sdk uninitSDK];
        NSData *data=[NSJSONSerialization dataWithJSONObject:@{@"result":@"PASS",@"scope":@"native-api-contract-only",@"checks":checks} options:NSJSONWritingPrettyPrinted error:nil];
        return [data writeToURL:output atomically:YES];
    }@catch(NSException *exception){
        NSData *data=[NSJSONSerialization dataWithJSONObject:@{@"result":@"FAIL",@"reason":exception.reason?:@"exception",@"checks":checks} options:NSJSONWritingPrettyPrinted error:nil];[data writeToURL:output atomically:YES];return NO;
    }
}
