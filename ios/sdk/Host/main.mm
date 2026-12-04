#import <UIKit/UIKit.h>
#import <AVFoundation/AVFoundation.h>
#import "GamePlatformV2.h"
#import <HJGameCore/HJGameCore-Swift.h>
#import "PlatformV2Tests.h"

// The application test host obtains app codes. SDK params never receive URLs.
@interface GPTestController : UIViewController <GPGameListener,NSURLSessionTaskDelegate>
@property(nonatomic,strong) UIView *container;
@property(nonatomic,strong) UILabel *status;
@property(nonatomic,strong) GamePlatformV2 *sdk;
@property(nonatomic,strong) GPGameController *game;
@property(nonatomic,strong) NSURLSession *remote;
@property(nonatomic,strong) NSDictionary *fixture;
@property(nonatomic,strong) NSMutableArray *events;
@property(nonatomic,copy) NSString *loginToken,*audioCategory;
@property(nonatomic) NSUInteger generation,starts,destroys,expires,cycle;
@property(nonatomic) BOOL finished,hadState,waitingDestroy;
@end
@implementation GPTestController
- (NSURL *)document:(NSString *)name { return [[NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:name]; }
- (void)viewDidLoad {
    [super viewDidLoad];self.view.backgroundColor=UIColor.systemBackgroundColor;self.events=[NSMutableArray new];
    self.container=[UIView new];[self.view addSubview:self.container];self.status=[UILabel new];self.status.numberOfLines=3;self.status.font=[UIFont systemFontOfSize:12];[self.view addSubview:self.status];
    self.audioCategory=AVAudioSession.sharedInstance.category;
}
- (void)viewDidLayoutSubviews { [super viewDidLayoutSubviews];self.status.frame=CGRectMake(16,60,self.view.bounds.size.width-32,70);self.container.frame=CGRectMake(0,140,self.view.bounds.size.width,MAX(0,self.view.bounds.size.height-180)); }
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];if(self.sdk || self.finished)return;
    if([NSProcessInfo.processInfo.arguments containsObject:@"-platform-v2-contract"]){self.finished=YES;self.status.text=GPPlatformRunContractTests([self document:@"platform-v2-result.json"])?@"Contract PASS":@"Contract FAIL";return;}
    NSData *bytes=[NSData dataWithContentsOfURL:[self document:@"platform-fixture.json"]];id fixture=bytes?[NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil]:nil;
    if(![fixture isKindOfClass:NSDictionary.class]){[self finish:NO reason:@"private fixture missing"];return;}self.fixture=fixture;
    for(NSString *key in @[@"appId",@"appKey",@"environment",@"userId",@"roomId",@"mockOrigin",@"password"])
        if(![fixture[key] isKindOfClass:NSString.class] || ![fixture[key] length]){[self finish:NO reason:@"invalid fixture"];return;}
    NSURLComponents *mock=[NSURLComponents componentsWithString:fixture[@"mockOrigin"]];
    if(![mock.scheme isEqual:@"https"] || !mock.host.length || mock.user || mock.password || mock.query || mock.fragment || (mock.path.length && ![mock.path isEqual:@"/"])){[self finish:NO reason:@"invalid mock HTTPS origin"];return;}
    NSString *scenario=fixture[@"scenario"]?:@"load";
    if(![@[@"load",@"lifecycle",@"renewal",@"switch"] containsObject:scenario]){[self finish:NO reason:@"unsupported host scenario"];return;}
    NSURLSessionConfiguration *configuration=NSURLSessionConfiguration.ephemeralSessionConfiguration;configuration.timeoutIntervalForRequest=8;configuration.timeoutIntervalForResource=10;configuration.URLCache=nil;configuration.HTTPCookieStorage=nil;
    self.remote=[NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:NSOperationQueue.mainQueue];NSError *coreError=nil;
    static HJGameConfig *coreConfiguration; if(!coreConfiguration)coreConfiguration=[HJGameConfig new];
    if(![HJGameSDK initialize:coreConfiguration error:&coreError]){[self finish:NO reason:@"Core configuration unavailable"];return;}
    self.sdk=[GamePlatformV2 new];
    __weak __typeof__(self) weak=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,120*NSEC_PER_SEC),dispatch_get_main_queue(),^{if(!weak.finished)[weak finish:NO reason:@"journey timeout"];});
    [self.sdk initSDK:[[GPInitParams alloc] initWithAppId:fixture[@"appId"] appKey:fixture[@"appKey"] userId:fixture[@"userId"] service:[[GPServiceConfig alloc] initWithBaseURL:fixture[@"baseUrl"]]] completion:^(NSInteger code,NSString *message){
        if(code){[weak finish:NO reason:[NSString stringWithFormat:@"init %ld %@",(long)code,message]];return;}
        [weak record:@"initialized"];
        [weak request:@"/app/login" body:@{@"uid":fixture[@"userId"],@"password":fixture[@"password"]} completion:^(NSDictionary *data){
            if(![data[@"access_token"] isKindOfClass:NSString.class]){[weak finish:NO reason:@"mock login failed"];return;}
            weak.loginToken=data[@"access_token"];[weak load];
        }];
    }];
}
- (void)request:(NSString *)path body:(NSDictionary *)body completion:(void (^)(NSDictionary *))completion {
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:[NSURL URLWithString:[self.fixture[@"mockOrigin"] stringByAppendingString:path]]];request.HTTPMethod=@"POST";request.HTTPBody=[NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    if(self.loginToken.length)[request setValue:[@"Bearer " stringByAppendingString:self.loginToken] forHTTPHeaderField:@"Authorization"];
    NSUInteger generation=self.generation;__weak __typeof__(self) weak=self;
    [[self.remote dataTaskWithRequest:request completionHandler:^(NSData *data,NSURLResponse *response,NSError *error){dispatch_async(dispatch_get_main_queue(),^{
        GPTestController *owner=weak;if(!owner || owner.finished || owner.generation!=generation)return;
        id envelope=(!error && data.length<=256*1024)?[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]:nil;
        if([(NSHTTPURLResponse *)response statusCode]!=200 || ![envelope isKindOfClass:NSDictionary.class] || ![envelope[@"ret_code"] isEqual:@0] || ![envelope[@"data"] isKindOfClass:NSDictionary.class]){[owner finish:NO reason:@"mock request rejected"];return;}
        completion(envelope[@"data"]);
    });}] resume];
}
- (void)load {
    self.hadState=NO;__weak __typeof__(self) weak=self;
    [self request:@"/app/code" body:@{} completion:^(NSDictionary *data){
        if(![data[@"code"] isKindOfClass:NSString.class]){[weak finish:NO reason:@"mock code missing"];return;}
        int64_t mg=[weak.fixture[@"mgId"] longLongValue];if(mg<=0)mg=1001;
        if([weak.fixture[@"scenario"] isEqual:@"switch"])mg=weak.cycle==1?1002:1001;
        weak.game=[weak.sdk loadMG:[[GPLoadParams alloc] initWithUserId:weak.fixture[@"userId"] roomId:weak.fixture[@"roomId"] code:data[@"code"] mgId:mg language:@"zh-CN"] listener:weak];
        UIView *view=[weak.game getGameView];view.frame=weak.container.bounds;view.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;[weak.container addSubview:view];
    }];
}
- (void)record:(NSString *)event {
    if(!NSThread.isMainThread){[self finish:NO reason:@"callback not on main"];return;}
    [self.events addObject:@{@"event":event,@"time_ms":@((int64_t)(NSDate.date.timeIntervalSince1970*1000)),@"cycle":@(self.cycle)}];self.status.text=event;
}
- (void)onGameStarted {
    self.starts++;[self record:@"started"];
    if(!self.hadState){[self finish:NO reason:@"started before authority state"];return;}
    NSString *scenario=self.fixture[@"scenario"]?:@"load";if([scenario isEqual:@"renewal"])return;
    __weak __typeof__(self) weak=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,300*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        if(weak.finished)return;[weak.game pauseMG];[weak.game playMG];
        if(![AVAudioSession.sharedInstance.category isEqual:weak.audioCategory]){[weak finish:NO reason:@"host audio category changed"];return;}
        weak.waitingDestroy=YES;
        GPGameController *old=weak.game;[old destroyMG];[old destroyMG];[old updateCode:@"late-code"];
        // Only onGameDestroyed may start the next game or finish this journey.
    });
}
- (void)onExpireCode {
    self.expires++;[self record:@"expire_code"];GPGameController *game=self.game;NSUInteger generation=self.generation;__weak __typeof__(self) weak=self;
    [self request:@"/app/code" body:@{} completion:^(NSDictionary *data){if(weak.game==game && weak.generation==generation && [data[@"code"] isKindOfClass:NSString.class])[game updateCode:data[@"code"]];}];
}
- (void)onGameDestroyed {
    self.destroys++;[self record:@"destroyed"];
    if(self.finished || !self.waitingDestroy)return;
    self.waitingDestroy=NO;self.game=nil;self.cycle++;
    NSString *scenario=self.fixture[@"scenario"];
    if(([scenario isEqual:@"lifecycle"] || [scenario isEqual:@"switch"]) && self.cycle<3)[self load];
    else [self finish:self.starts==self.destroys reason:@"load, authority, main callbacks and confirmed idempotent destroy"];
}
- (void)onGameStateChange:(NSString *)state dataJson:(NSString *)json {
    if([state isEqual:@"mg_common_game_state"] || [state isEqual:@"gp_module_state"]){
        if([self.fixture[@"scenario"] isEqual:@"switch"]){
            BOOL probe=self.cycle==1;
            if(probe != [state isEqual:@"gp_module_state"]){[self finish:NO reason:@"state from wrong game module"];return;}
            if(probe){
                NSDictionary *data=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
                if(![data[@"id"] isEqual:self.fixture[@"roomId"]] || ![data[@"module"] isEqual:@"lobby-probe"]){[self finish:NO reason:@"probe scope mismatch"];return;}
            }
        }
        self.hadState=YES;[self record:[state isEqual:@"gp_module_state"]?@"probe_authority":@"billiards_authority"];
    }
    if([state isEqual:@"gp_session"]){
        NSDictionary *data=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        if([data[@"state"] isEqual:@"connected"] && self.expires && [self.fixture[@"scenario"] isEqual:@"renewal"]){
            if(self.starts!=1){[self finish:NO reason:@"renewal repeated started"];return;}[self finish:YES reason:@"code renewal returned to connected"];
        }
    }
}
- (void)onPlayerStateChange:(NSString *)uid state:(NSString *)state dataJson:(NSString *)json { [self record:@"player_state"]; }
- (void)onError:(NSInteger)code message:(NSString *)message { [self finish:NO reason:[NSString stringWithFormat:@"SDK %ld %@",(long)code,message]]; }
- (void)finish:(BOOL)success reason:(NSString *)reason {
    if(self.finished)return;self.finished=YES;self.generation++;[self.remote invalidateAndCancel];self.remote=nil;
    [self.game destroyMG];self.game=nil;[self.sdk uninitSDK];
    NSDictionary *result=@{@"result":success?@"PASS":@"FAIL",@"scope":@"standalone-ios-real-platform",@"reason":reason,@"started":@(self.starts),@"destroyed":@(self.destroys),@"expireCode":@(self.expires),@"events":self.events?:@[]};
    [[NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingPrettyPrinted error:nil] writeToURL:[self document:@"platform-v2-result.json"] atomically:YES];self.status.text=reason;
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler { completionHandler(nil); }
@end
@interface GPTestApp : UIResponder <UIApplicationDelegate>
@property(nonatomic,strong) UIWindow *window;
@end
@implementation GPTestApp
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window=[[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];self.window.rootViewController=[GPTestController new];[self.window makeKeyAndVisible];return YES;
}
@end
int main(int argc,char **argv){@autoreleasepool{return UIApplicationMain(argc,argv,nil,NSStringFromClass(GPTestApp.class));}}
