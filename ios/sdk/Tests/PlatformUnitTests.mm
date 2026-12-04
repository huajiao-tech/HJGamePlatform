#import "PlatformV2Tests.h"
#import "GPLaunchDescriptor.h"
#import <HJGameCore/HJGameCore-Swift.h>
#import "GamePlatformV2.h"
#import <objc/runtime.h>
#include "ErrorCatalogGenerated.inc"

static NSUInteger coreInitializations;
static BOOL coreInitializationFails;
static NSMutableArray<NSDictionary *> *layoutRequests;
static HJGameSession *sessionToCreate;
@implementation HJGameSession
- (instancetype)init { if ((self=[super init])) _view=[UIView new]; return self; }
- (BOOL)observeStartupEventsDrained:(void (^)(void))observer error:(NSError **)error { return YES; }
- (void)setLoadingSafeInsets:(UIEdgeInsets)insets {}
- (void)setRuntimeInfoVisible:(BOOL)visible environment:(NSString *)environment {}
- (BOOL)configurePlatform:(NSString *)json error:(NSError **)error { return YES; }
- (BOOL)sendPlatformEvent:(NSString *)event payloadJSON:(NSString *)json error:(NSError **)error {
    if ([event isEqual:@"game-view-layout"]) [layoutRequests addObject:[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]];
    return YES;
}
- (BOOL)loadAndReturnError:(NSError **)error { return YES; }
- (BOOL)pauseAndReturnError:(NSError **)error { return YES; }
- (BOOL)resumeAndReturnError:(NSError **)error { return YES; }
- (BOOL)destroyWithCompletion:(void (^)(void))completion error:(NSError **)error { completion();return YES; }
@end
@implementation UIView
- (UIView *)window { return self; }
- (void)layoutSubviews {}
- (void)didMoveToWindow {}
- (BOOL)pointInside:(CGPoint)point withEvent:(UIEvent *)event { return CGRectContainsPoint(self.bounds,point); }
- (void)addSubview:(UIView *)view {}
- (void)removeFromSuperview {}
@end
@implementation HJGameSDK
+ (NSString *)sdkVersion { return @"2.0.0-1111111111111111-ios-debug"; }
+ (BOOL)ensureInitializedAndReturnError:(NSError **)error {
    NSCAssert(NSThread.isMainThread,@"Core initializes on main");coreInitializations++;
    if(coreInitializationFails && error)*error=[NSError errorWithDomain:@"CoreTest" code:1 userInfo:nil];
    return !coreInitializationFails;
}
+ (HJGameSession *)createSessionWithRequest:(HJGameRequest *)request listener:(id<HJSessionListener>)listener error:(NSError **)error { return sessionToCreate; }
@end
@implementation HJResolvedContent
- (instancetype)initWithResourceURL:(NSURL *)url size:(int64_t)size sha256:(NSString *)sha256 platform:(NSString *)platform error:(NSError **)error { return [super init]; }
- (instancetype)initWithCatalogURL:(NSURL *)url catalogChannel:(NSString *)channel error:(NSError **)error { return [super init]; }
@end
@implementation HJGameRequest
- (instancetype)initWithGameID:(NSString *)game launchID:(NSString *)launch contentSource:(HJResolvedContent *)source error:(NSError **)error { return [super init]; }
@end

// Replace only service lookup and the HTTP boundary. The production
// initSDK callback must validate the response and initialize Core itself.
static id initConfiguration;
static void (^initResponse)(NSDictionary *,NSInteger,NSString *);
static id testEnvironment(id object,SEL selector,NSString *environment) { return initConfiguration; }
static void testInitPost(id object,SEL selector,NSString *path,NSDictionary *body,NSString *ticket,void (^reply)(NSDictionary *,NSInteger,NSString *)) {
    NSCAssert([path isEqual:@"/v2/sdk/init"],@"Only SDK initialization is intercepted");
    NSCAssert(body[@"environment"]==nil && body[@"service"]==nil && body[@"baseUrl"]==nil,@"Host configuration is not request data");initResponse=[reply copy];
}
static void initializationChecks(NSDictionary *game) {
    Class configClass=NSClassFromString(@"GPConfiguration");
    initConfiguration=[configClass new];[initConfiguration setValue:[NSURL URLWithString:@"https://platform.example.test"] forKey:@"origin"];
    Method environment=class_getClassMethod(configClass,NSSelectorFromString(@"readService:"));
    Method post=class_getInstanceMethod(NSClassFromString(@"GPHTTPClient"),NSSelectorFromString(@"post:body:ticket:completion:"));
    IMP oldEnvironment=method_setImplementation(environment,(IMP)testEnvironment),oldPost=method_setImplementation(post,(IMP)testInitPost);
    void (^check)(BOOL)=^(BOOL ok){NSCAssert(ok,@"SDK-owned Core initialization failed");};
    @try {
        GamePlatformV2 *sdk=[GamePlatformV2 new];
        GPInitParams *params=[[GPInitParams alloc] initWithAppId:@"10000001" appKey:@"public-key" userId:@"user" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://platform.example"]];
        NSDictionary *valid=@{@"environment":@"test",@"host_contract":@2,@"sdk_version":HJGameSDK.sdkVersion,@"mg_info_list":@[game]};
        __block NSInteger code=-1;
        [sdk initSDK:params completion:^(NSInteger value,NSString *message){code=value;}];
        initResponse(nil,2008,@"denied");check(code==2008 && coreInitializations==0 && sdk.getMGList.count==0);
        [sdk initSDK:params completion:^(NSInteger value,NSString *message){code=value;}];
        initResponse(@{},0,@"");check(code!=0 && coreInitializations==0);
        NSDictionary *vectors=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:@"contracts/game-platform-v2/service-config-vectors.json"] options:0 error:nil];
        NSMutableArray *invalid=[vectors[@"invalidEnvironments"] mutableCopy];[invalid addObject:@"missing-sentinel"];
        for(id value in invalid){
            NSMutableDictionary *response=[valid mutableCopy];
            if([value isEqual:@"missing-sentinel"])[response removeObjectForKey:@"environment"];else response[@"environment"]=value;
            [sdk initSDK:params completion:^(NSInteger result,NSString *message){code=result;}];
            initResponse(response,0,@"");check(code==2013 && coreInitializations==0 && sdk.getMGList.count==0);
        }
        [sdk initSDK:params completion:^(NSInteger value,NSString *message){code=value;}];
        initResponse(valid,0,@"");check(code==0 && coreInitializations==1 && sdk.getMGList.count==1);
        [sdk uninitSDK];
        coreInitializationFails=YES;
        [sdk initSDK:params completion:^(NSInteger value,NSString *message){code=value;}];
        initResponse(valid,0,@"");check(code==GPClientErrorRuntime && coreInitializations==2 && sdk.getMGList.count==0);
        coreInitializationFails=NO;
        code=-1;
        [sdk initSDK:params completion:^(NSInteger value,NSString *message){code=value;}];
        void (^late)(NSDictionary *,NSInteger,NSString *)=[initResponse copy];
        [sdk uninitSDK];late(valid,0,@"");check(code==-1 && coreInitializations==2);
        for(NSString *value in vectors[@"validEnvironments"]){
            NSMutableDictionary *response=[valid mutableCopy];response[@"environment"]=value;
            [sdk initSDK:params completion:^(NSInteger result,NSString *message){code=result;}];
            initResponse(response,0,@"");check(code==0 && [[initConfiguration valueForKey:@"environment"] isEqual:value]);[sdk uninitSDK];
        }
    } @finally {
        method_setImplementation(environment,oldEnvironment);method_setImplementation(post,oldPost);
        initResponse=nil;initConfiguration=nil;coreInitializationFails=NO;
    }
}

static void serviceConfigurationChecks(void) {
    NSDictionary *vectors=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:@"contracts/game-platform-v2/service-config-vectors.json"] options:0 error:nil];
    NSCAssert(vectors!=nil,@"Shared service vectors exist");
    Class cls=NSClassFromString(@"GPConfiguration");SEL selector=NSSelectorFromString(@"readService:");
    id (*read)(id,SEL,id)=(id (*)(id,SEL,id))[cls methodForSelector:selector];
    for(NSDictionary *value in vectors[@"validServices"]){
        id config=read(cls,selector,[[GPServiceConfig alloc] initWithBaseURL:value[@"baseUrl"]]);
        NSCAssert([[config valueForKey:@"origin"] isEqual:value[@"origin"]] && [[config valueForKey:@"endpoint"] isEqual:value[@"endpoint"]],@"Service root and WSS use shared vectors");
    }
    for(NSString *value in vectors[@"invalidServices"]) NSCAssert(read(cls,selector,[[GPServiceConfig alloc] initWithBaseURL:value])==nil,@"Invalid service rejected without environment assets");
}


@interface GPGameController (LayoutTesting)
- (void)applyLayout;
- (void)attach;
- (void)gameEvent:(NSString *)json;
- (void)gameFailed:(NSError *)error;
@end

@interface GPLoadingInsetsSession : HJGameSession
@property(nonatomic) UIEdgeInsets loadingInsets;
@property(nonatomic) NSUInteger insetUpdates,loads;
@property(nonatomic,copy) void (^startupObserver)(void);
@property(nonatomic,copy) void (^insetsChanged)(void);
@property(nonatomic,strong) NSMutableArray<NSString *> *calls;
@end
@implementation GPLoadingInsetsSession
- (instancetype)init { if((self=[super init]))_calls=[NSMutableArray new];return self; }
- (void)setLoadingSafeInsets:(UIEdgeInsets)insets { self.loadingInsets=insets;self.insetUpdates++;[self.calls addObject:@"insets"];if(self.insetsChanged)self.insetsChanged(); }
- (BOOL)observeStartupEventsDrained:(void (^)(void))observer error:(NSError **)error { self.startupObserver=observer;return YES; }
- (BOOL)loadAndReturnError:(NSError **)error { self.loads++;[self.calls addObject:@"load"];return YES; }
@end

@interface GPLoadingInsetsListener : NSObject <GPGameListener>
@property(nonatomic,copy) void (^layoutChanged)(NSString *);
@property(nonatomic) NSUInteger layoutChanges;
@end
@implementation GPLoadingInsetsListener
- (void)onGameStarted {}
- (void)onExpireCode {}
- (void)onGameDestroyed {}
- (void)onGameStateChange:(NSString *)state dataJson:(NSString *)json {}
- (void)onPlayerStateChange:(NSString *)uid state:(NSString *)state dataJson:(NSString *)json {}
- (void)onError:(NSInteger)code message:(NSString *)message {}
- (void)onGameViewLayoutChanged:(NSString *)json { self.layoutChanges++;if(self.layoutChanged)self.layoutChanged(json); }
@end

static GPGameController *loadingInsetsController(GPLoadingInsetsSession *runtime) {
    GPGameController *owner=[GPGameController new];owner.getGameView.bounds=CGRectMake(0,0,390,844);
    if(runtime)[owner setValue:runtime forKey:@"runtime"];
    return owner;
}
static void prepareLoadingAttach(GPGameController *owner) {
    [owner setValue:@{@"content_game_id":@"unit-content",@"resource":@{@"url":@"https://example.test/game.zip",@"size":@123,@"sha256":[@"" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],@"platform":@"ios"}} forKey:@"launch"];
    [owner setValue:[[GPInitParams alloc] initWithAppId:@"app" appKey:@"unit-key" userId:@"user" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://example.test"]] forKey:@"initial"];
    [owner setValue:[[GPLoadParams alloc] initWithUserId:@"user" roomId:@"room" code:@"unit-code" mgId:1001 language:@"zh-CN"] forKey:@"parameters"];
    id configuration=[NSClassFromString(@"GPConfiguration") new];
    [configuration setValue:@"test" forKey:@"environment"];[configuration setValue:@"wss://example.test/ws" forKey:@"endpoint"];
    [owner setValue:configuration forKey:@"configuration"];[owner setValue:@"unit-module" forKey:@"module"];
    [owner setValue:@"unit-session" forKey:@"sessionID"];[owner setValue:@"unit-ticket" forKey:@"ticket"];
}
static void loadingInsetsChecks(void) {
    layoutRequests=[NSMutableArray new];
    NSString *options=@"{\"safeInsets\":{\"top\":110,\"bottom\":260},\"autoScale\":1}";
    GPLoadingInsetsSession *runtime=[GPLoadingInsetsSession new];GPGameController *owner=loadingInsetsController(runtime);
    [owner applyLayout];NSCAssert(runtime.insetUpdates==0,@"Unconfigured loading keeps its existing layout");
    owner.getGameView.safeAreaInsets=UIEdgeInsetsMake(44,16,34,8);
    __block NSUInteger completed=0;[owner updateGameViewLayout:options completion:^(NSString *json){completed++;}];
    NSCAssert(UIEdgeInsetsEqualToEdgeInsets(runtime.loadingInsets,UIEdgeInsetsMake(110,16,260,8)),@"Before ready, loading merges business and system insets in pt");
    NSCAssert(runtime.insetUpdates==1&&layoutRequests.count==0&&completed==0,@"Loading update does not send game layout or complete negotiation");
    owner.getGameView.safeAreaInsets=UIEdgeInsetsMake(120,20,34,8);owner.getGameView.bounds=CGRectMake(0,0,844,390);
    [owner.getGameView layoutSubviews];[owner.getGameView didMoveToWindow];
    NSCAssert(runtime.insetUpdates==3&&runtime.loadingInsets.top==120&&runtime.loadingInsets.left==20&&layoutRequests.count==0,@"Measurement and remount refresh loading before ready");
    [owner pauseMG];[owner updateGameViewLayout:@"{\"safeInsets\":{\"top\":140}}" completion:nil];
    NSCAssert(runtime.loadingInsets.top==140&&layoutRequests.count==0,@"Paused loading still receives the latest insets");
    NSUInteger validUpdates=runtime.insetUpdates;
    [owner updateGameViewLayout:@"{\"safeInsets\":{\"top\":-1}}" completion:nil];
    NSCAssert(runtime.insetUpdates==validUpdates&&runtime.loadingInsets.top==140,@"Invalid options preserve loading insets");
    [owner gameFailed:[NSError errorWithDomain:@"CoreTest" code:1 userInfo:@{NSLocalizedDescriptionKey:@"download failed"}]];
    [owner applyLayout];
    NSCAssert(runtime.loadingInsets.top==140&&runtime.loads==0&&layoutRequests.count==0,@"Failure without ready retains loading insets without restarting");

    GPLoadingInsetsSession *legacyRuntime=[GPLoadingInsetsSession new];GPGameController *legacy=loadingInsetsController(legacyRuntime);
    [legacy setValue:@YES forKey:@"layoutStartupComplete"];[legacy updateGameViewLayout:options completion:nil];
    NSCAssert(legacyRuntime.loadingInsets.top==110&&[legacy.getGameViewLayout containsString:@"unsupported"]&&[legacy.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Unsupported games keep old input while Native loading uses insets");

    GPGameController *deferred=loadingInsetsController(nil);GPLoadingInsetsListener *listener=[GPLoadingInsetsListener new];
    [deferred setValue:listener forKey:@"listener"];
    [deferred updateGameViewLayout:@"{\"safeInsets\":{\"top\":20}}" completion:nil];
    [deferred updateGameViewLayout:options completion:nil];prepareLoadingAttach(deferred);
    GPLoadingInsetsSession *created=[GPLoadingInsetsSession new];NSUInteger notifications=listener.layoutChanges;
    sessionToCreate=created;
    @try { [deferred attach]; } @finally { sessionToCreate=nil; }
    NSCAssert(([created.calls isEqual:@[@"insets",@"load"]])&&created.loadingInsets.top==110&&created.loadingInsets.bottom==260,@"Session creation applies the latest deferred insets before its first load");
    NSCAssert(listener.layoutChanges==notifications&&layoutRequests.count==0,@"Attach only synchronizes loading, without extra layout notifications");
    [deferred gameEvent:@"{\"type\":\"game-view-layout-capabilities\",\"payload\":{\"version\":1}}"];
    created.startupObserver();
    NSCAssert(layoutRequests.count==1&&[deferred.getGameViewLayout containsString:@"pending"],@"Game layout still waits for startup draining and a drawing reply");

    GPGameController *cancelled=loadingInsetsController(nil);[cancelled updateGameViewLayout:options completion:nil];prepareLoadingAttach(cancelled);
    GPLoadingInsetsSession *cancelledRuntime=[GPLoadingInsetsSession new];__weak GPGameController *weakCancelled=cancelled;
    cancelledRuntime.insetsChanged=^{
        // Disable best-effort server revocation: this fixture owns no real session.
        [weakCancelled setValue:@"" forKey:@"sessionID"];[weakCancelled setValue:@"" forKey:@"ticket"];
        [weakCancelled destroyMG];
    };
    sessionToCreate=cancelledRuntime;
    @try { [cancelled attach]; } @finally { sessionToCreate=nil; }
    NSCAssert(([cancelledRuntime.calls isEqual:@[@"insets"]])&&cancelledRuntime.loads==0&&layoutRequests.count==1,@"Synchronous destruction during initial inset synchronization prevents the first load");

    GPLoadingInsetsSession *replacementRuntime=[GPLoadingInsetsSession new];GPGameController *replacement=loadingInsetsController(replacementRuntime);
    GPLoadingInsetsListener *replaceListener=[GPLoadingInsetsListener new];[replacement setValue:replaceListener forKey:@"listener"];
    __weak GPGameController *weakReplacement=replacement;__block BOOL replaced=NO;
    replaceListener.layoutChanged=^(NSString *json){if(!replaced){replaced=YES;[weakReplacement updateGameViewLayout:@"{\"safeInsets\":{\"top\":220}}" completion:nil];}};
    NSUInteger requests=layoutRequests.count;[replacement updateGameViewLayout:options completion:nil];
    NSCAssert(replacementRuntime.loadingInsets.top==220&&replacementRuntime.insetUpdates==2&&layoutRequests.count==requests,@"Synchronous replacement keeps the newest loading configuration without sending a stale request");

    GPLoadingInsetsSession *destroyedRuntime=[GPLoadingInsetsSession new];GPGameController *destroyed=loadingInsetsController(destroyedRuntime);
    GPLoadingInsetsListener *destroyListener=[GPLoadingInsetsListener new];[destroyed setValue:destroyListener forKey:@"listener"];
    __weak GPGameController *weakDestroyed=destroyed;destroyListener.layoutChanged=^(NSString *json){[weakDestroyed destroyMG];};
    [destroyed updateGameViewLayout:options completion:nil];NSUInteger updates=destroyedRuntime.insetUpdates;
    [destroyed applyLayout];[destroyed updateGameViewLayout:options completion:nil];
    NSCAssert(updates==1&&destroyedRuntime.insetUpdates==updates&&destroyedRuntime.loads==0&&layoutRequests.count==requests,@"Synchronous destruction prevents further inset updates, loads and game layout requests");
    printf("PASS: iOS loading insets before ready, deferred attach, measurement, failure, legacy input and synchronous reentry (Foundation doubles; not UIKit/device)\n");
}

static NSString *layoutJSON(id value) { return [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:value options:0 error:nil] encoding:NSUTF8StringEncoding]; }
static void layoutChecks(void) {
    layoutRequests=[NSMutableArray new];
    GPGameController *old=[GPGameController new];old.getGameView.bounds=CGRectMake(0,0,390,844);
    [old updateGameViewLayout:@"{}" completion:nil];
    NSCAssert([old.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Unknown capability preserves old input");
    [old setValue:@YES forKey:@"layoutStartupComplete"];[old applyLayout];
    NSCAssert([old.getGameViewLayout containsString:@"unsupported"]&&[old.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Unsupported preserves old input");
    GPGameController *owner=[GPGameController new];owner.getGameView.bounds=CGRectMake(0,0,390,844);
    [owner setValue:[HJGameSession new] forKey:@"runtime"];
    [owner gameEvent:@"{\"type\":\"game-view-layout-capabilities\",\"payload\":{\"version\":1}}"];
    [owner updateGameViewLayout:@"{\"autoScale\":1}" completion:nil];
    [owner setValue:@YES forKey:@"layoutStartupComplete"];[owner applyLayout];
    NSCAssert(layoutRequests.count==1, @"One request after startup events");
    NSCAssert(![owner.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Pending new protocol blocks input");
    NSDictionary *rect=@{@"x":@0,@"y":@0,@"width":@390,@"height":@844};
    NSMutableDictionary *ack=[layoutRequests.lastObject mutableCopy];[ack addEntriesFromDictionary:@{@"status":@"applied",@"reason":@"",@"scale":@1,@"safeRect":rect,@"contentRect":rect,@"inputRegions":@[rect]}];
    [owner gameEvent:layoutJSON(@{@"type":@"game-view-layout",@"payload":ack})];
    NSCAssert([owner.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Valid reply enables accepted region");
    [owner applyLayout];NSCAssert(layoutRequests.count==1,@"Measurement does not replay same revision");
    NSString *before=owner.getGameViewLayout;__block NSString *invalid;
    [owner updateGameViewLayout:@"{\"autoScale\":true}" completion:^(NSString *value){invalid=value;}];
    NSCAssert([invalid containsString:@"invalid_argument"]&&[owner.getGameViewLayout isEqual:before],@"Invalid replacement preserves valid state");
    [owner updateGameViewLayout:@"{\"autoScale\":1,\"inputEnabled\":false}" completion:nil];
    [owner gameEvent:layoutJSON(@{@"type":@"game-view-layout",@"payload":ack})];
    NSCAssert([owner.getGameViewLayout containsString:@"pending"],@"Stale revision cannot override new request");
    ack=[layoutRequests.lastObject mutableCopy];[ack addEntriesFromDictionary:@{@"status":@"applied",@"reason":@"",@"scale":@1,@"safeRect":rect,@"contentRect":rect,@"inputEnabled":@YES,@"inputRegions":@[rect]}];
    [owner gameEvent:layoutJSON(@{@"type":@"game-view-layout",@"payload":ack})];
    NSCAssert([owner.getGameViewLayout containsString:@"invalid_layout_result"]&&![owner.getGameView pointInside:CGPointMake(120,120) withEvent:nil],@"Illegal current input reply rejects layout only");
    [owner updateGameViewLayout:@"{\"autoScale\":0}" completion:nil];
    ack=[layoutRequests.lastObject mutableCopy];[ack addEntriesFromDictionary:@{@"status":@"insufficient_space",@"reason":@"",@"scale":@1,@"safeRect":rect,@"contentRect":@{@"x":@0,@"y":@(-75),@"width":@390,@"height":@844},@"inputEnabled":@NO,@"inputRegions":@[]}];
    [owner gameEvent:layoutJSON(@{@"type":@"game-view-layout",@"payload":ack})];
    NSCAssert([owner.getGameViewLayout containsString:@"insufficient_space"],@"Positive insufficient-space diagnostic geometry remains valid");
    printf("PASS: iOS layout negotiation, legacy input, reply validation and stale callbacks (Foundation doubles; not UIKit/device)\n");
}

int main(int argc, const char **argv) { @autoreleasepool {
    NSDictionary *valid=@{@"mg_id":@"20000002",@"name":@"五子棋",@"module":@"gomoku",@"module_version":@"1",
        @"content_game_id":@"gomoku",@"sdk_version":HJGameSDK.sdkVersion};
    layoutChecks();
    loadingInsetsChecks();
    serviceConfigurationChecks();
    initializationChecks(valid);
    NSUInteger checks=0;
    void (^check)(BOOL)=^(BOOL value){if(!value)@throw [NSException exceptionWithName:@"Descriptor" reason:@"validation failed" userInfo:nil];};
    check(GPValidLaunchDescriptor(valid,HJGameSDK.sdkVersion));checks++;
    NSDictionary *badValues=@{@"mg_id":@[@"0",@"01",@"9223372036854775808",@1], @"name":@[@1],
        @"module":@[@"",@"../game",@1], @"module_version":@[@"",@"1\n",@1], @"content_game_id":@[@"",@"../content",@1],
        @"catalog_channel":@[@"",@"legacy",@"test\n",@1], @"sdk_version":@[@"2.0.0",@1],
        @"catalog_url":@[@"http://content.example.test/catalog",@"https://u:p@content.example.test/catalog",@"https://content.example.test/catalog#f",@1]};
    for(NSString *key in valid){
        NSMutableDictionary *missing=[valid mutableCopy];[missing removeObjectForKey:key];check(!GPValidLaunchDescriptor(missing,HJGameSDK.sdkVersion));checks++;
        for(id bad in badValues[key]){NSMutableDictionary *game=[valid mutableCopy];game[key]=bad;check(!GPValidLaunchDescriptor(game,HJGameSDK.sdkVersion));checks++;}
    }
    for(NSString *key in @[@"module",@"module_version",@"content_game_id",@"sdk_version"]){
        NSMutableDictionary *rotated=[valid mutableCopy];rotated[key]=@"changed";check(!GPSameLaunchDescriptor(valid,rotated));checks++;
    }
    NSDictionary *resource=@{@"url":@"https://example.test/game.zip",@"size":@123,@"sha256":[@"" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],@"platform":@"ios"};
    check(GPValidResource(resource));checks++;
    for(NSString *key in resource){NSMutableDictionary *missing=[resource mutableCopy];[missing removeObjectForKey:key];check(!GPValidResource(missing));checks++;}
    for(id bad in @[@0,@(-1),@67108865,@1.5,@YES,@"123"]){NSMutableDictionary *changed=[resource mutableCopy];changed[@"size"]=bad;check(!GPValidResource(changed));checks++;}
    for(NSString *bad in @[@"http://example.test/a",@"https://u:p@example.test/a",@"https://example.test/a#f"]){NSMutableDictionary *changed=[resource mutableCopy];changed[@"url"]=bad;check(!GPValidResource(changed));checks++;}
    // Development-only expected values; the compiled lookup itself receives no JSON.
    NSDictionary *catalog=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:@"contracts/game-platform-v2/error-catalog.json"] options:0 error:nil];
    check([catalog[@"errors"] count]>0);
    NSUInteger errorBindings=0;
    for(NSDictionary *entry in catalog[@"errors"]) for(NSDictionary *binding in entry[@"bindings"]){
        if(![binding[@"platform"] isEqual:@"ios"])continue;
        NSDictionary *report=GPErrorReport(binding[@"source"],binding[@"code"],[binding[@"legacyCode"] integerValue],@"checking",nil);
        for(NSString *field in @[@"key",@"category",@"message"])check([report[field] isEqual:entry[field]]);
        check([report[@"catalogSha256"] isEqual:GPErrorCatalogSHA256] && report[@"sourceRetryable"]==nil);
        errorBindings++;
    }
    printf("PASS: %lu compiled iOS error bindings (Foundation lookup, not final Framework)\n",(unsigned long)errorBindings);
    NSURL *output=[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]]];
    if(!GPPlatformRunContractTests(output)){fprintf(stderr,"Facade transition tests failed; inspect result JSON\n");return 1;}
    NSDictionary *result=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfURL:output] options:0 error:nil];
    printf("PASS: %lu launch descriptor checks; %lu facade transition checks (Foundation doubles for UIKit/Core)\n",(unsigned long)checks,(unsigned long)[result[@"checks"] count]);
    return 0;
} }
