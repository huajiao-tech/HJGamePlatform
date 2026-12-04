#import "GamePlatformV2.h"
#import "GPLaunchDescriptor.h"
#import <HJGameCore/HJGameCore-Swift.h>
#import <CoreFoundation/CoreFoundation.h>
#include <limits.h>
#include "ErrorCatalogGenerated.inc"

static void GPMain(void) { NSCAssert(NSThread.isMainThread, @"GamePlatformV2 requires the main thread"); }
static BOOL GPString(id value, NSUInteger limit) {
    if(![value isKindOfClass:NSString.class] || ![value canBeConvertedToEncoding:NSUTF8StringEncoding] || [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]==0 || [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>limit)return NO;
    for(NSUInteger i=0;i<[value length];i++){unichar c=[value characterAtIndex:i];if(c<=0x1f || (c>=0x7f && c<=0x9f))return NO;}
    return YES;
}
static BOOL GPInteger(id value) {
    return [value isKindOfClass:NSNumber.class] && CFGetTypeID((__bridge CFTypeRef)value)!=CFBooleanGetTypeID() &&
        isfinite([value doubleValue]) && floor([value doubleValue])==[value doubleValue];
}
static BOOL GPBool(id value) { return [value isKindOfClass:NSNumber.class] && CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID(); }
static NSString *GPJSON(id value) {
    NSData *data=[NSJSONSerialization dataWithJSONObject:value?:@{} options:0 error:nil];
    return data?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:@"{}";
}
static NSDictionary *GPObject(NSData *data) {
    if(!data || data.length>256*1024)return nil;
    id value=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [value isKindOfClass:NSDictionary.class]?value:nil;
}
static NSUInteger GPNextGeneration(void) {
    static NSUInteger generation=0; GPMain();
    NSCAssert(generation<9007199254740991ULL,@"Platform generation exhausted");return ++generation;
}

@implementation GPServiceConfig
- (instancetype)initWithBaseURL:(NSString *)baseURL { if((self=[super init]))_baseURL=[baseURL copy];return self; }
@end
@implementation GPInitParams
- (instancetype)initWithAppId:(NSString *)appId appKey:(NSString *)appKey userId:(NSString *)userId service:(GPServiceConfig *)service {
    return [self initWithAppId:appId appKey:appKey userId:userId service:service showinfo:NO];
}
- (instancetype)initWithAppId:(NSString *)appId appKey:(NSString *)appKey userId:(NSString *)userId service:(GPServiceConfig *)service showinfo:(BOOL)showinfo {
    if((self=[super init])){_appId=[appId copy];_appKey=[appKey copy];_service=service;_userId=[userId copy];_showinfo=showinfo;}return self;
}
@end
@implementation GPLoadParams
- (instancetype)initWithUserId:(NSString *)userId roomId:(NSString *)roomId code:(NSString *)code mgId:(int64_t)mgId language:(NSString *)language {
    if((self=[super init])){_userId=[userId copy];_roomId=[roomId copy];_code=[code copy];_mgId=mgId;_language=[language copy];}return self;
}
@end
@interface GPGameInfo ()
@property(nonatomic, readwrite) int64_t mgId;
@property(nonatomic, copy, readwrite) NSString *name;
@property(nonatomic, copy) NSDictionary *launch;
@end
@implementation GPGameInfo @end

/// Each request has bounded streaming response storage. No cookies, URL cache,
/// credential persistence, redirects or custom trust exceptions are enabled.
typedef void (^GPHTTPResult)(NSDictionary * _Nullable data, NSInteger code, NSString *message);
@interface GPHTTPTask : NSObject
@property(nonatomic, strong) NSMutableData *body;
@property(nonatomic, copy) GPHTTPResult completion;
@property(nonatomic) NSInteger status;
@property(nonatomic) BOOL rejected;
@end
@implementation GPHTTPTask @end
@interface GPHTTPClient : NSObject <NSURLSessionDataDelegate>
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, GPHTTPTask *> *requests;
@property(nonatomic, copy) NSString *origin;
- (instancetype)initWithOrigin:(NSString *)origin;
- (void)post:(NSString *)path body:(NSDictionary *)body ticket:(nullable NSString *)ticket completion:(GPHTTPResult)completion;
- (void)cancel;
@end
@implementation GPHTTPClient
- (instancetype)initWithOrigin:(NSString *)origin {
    if((self=[super init])) {
        _origin=[origin copy];_requests=[NSMutableDictionary new];
        NSURLSessionConfiguration *configuration=NSURLSessionConfiguration.ephemeralSessionConfiguration;
        configuration.URLCache=nil;configuration.HTTPCookieStorage=nil;configuration.URLCredentialStorage=nil;
        configuration.HTTPShouldSetCookies=NO;configuration.timeoutIntervalForRequest=8;configuration.timeoutIntervalForResource=10;
        configuration.HTTPMaximumConnectionsPerHost=2;configuration.requestCachePolicy=NSURLRequestReloadIgnoringLocalCacheData;
        _session=[NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:NSOperationQueue.mainQueue];
    }return self;
}
- (void)post:(NSString *)path body:(NSDictionary *)body ticket:(NSString *)ticket completion:(GPHTTPResult)completion {
    GPMain();
    NSData *bytes=[NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    if(!self.session || !bytes || bytes.length>64*1024 || self.requests.count>=4){completion(nil,GPClientErrorInvalidState,@"invalid_state");return;}
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:[NSURL URLWithString:[self.origin stringByAppendingString:path]]];
    request.HTTPMethod=@"POST";request.HTTPBody=bytes;request.timeoutInterval=8;
    [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    if(ticket.length)[request setValue:[@"Bearer " stringByAppendingString:ticket] forHTTPHeaderField:@"Authorization"];
    GPHTTPTask *record=[GPHTTPTask new];record.body=[NSMutableData new];record.completion=completion;
    NSURLSessionDataTask *task=[self.session dataTaskWithRequest:request];self.requests[@(task.taskIdentifier)]=record;[task resume];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
    self.requests[@(task.taskIdentifier)].rejected=YES;completionHandler(nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    GPHTTPTask *record=self.requests[@(task.taskIdentifier)];
    record.status=[response isKindOfClass:NSHTTPURLResponse.class]?[(NSHTTPURLResponse *)response statusCode]:0;
    if(!record || response.expectedContentLength>256*1024 || ![response.MIMEType isEqual:@"application/json"]){record.rejected=YES;completionHandler(NSURLSessionResponseCancel);return;}
    completionHandler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    GPHTTPTask *record=self.requests[@(task.taskIdentifier)];
    if(record.body.length+data.length>256*1024){record.rejected=YES;[task cancel];return;}[record.body appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    GPHTTPTask *record=self.requests[@(task.taskIdentifier)];if(!record)return;
    [self.requests removeObjectForKey:@(task.taskIdentifier)];GPHTTPResult completion=record.completion;record.completion=nil;
    if(error || record.rejected){completion(nil,GPClientErrorTransport,@"transport_error");return;}
    NSDictionary *result=GPObject(record.body);
    if(!result || !GPInteger(result[@"ret_code"]) || ![result[@"ret_msg"] isKindOfClass:NSString.class]){completion(nil,GPClientErrorTransport,@"invalid_response");return;}
    NSInteger code=[result[@"ret_code"] integerValue];
    if(code!=0){completion(nil,code,result[@"ret_msg"]);return;}
    if(record.status<200 || record.status>=300 || (result[@"data"] && ![result[@"data"] isKindOfClass:NSDictionary.class])){completion(nil,GPClientErrorTransport,@"invalid_response");return;}
    completion(result[@"data"]?:@{},0,@"");
}
- (void)cancel { GPMain();[self.requests removeAllObjects];[self.session invalidateAndCancel];self.session=nil; }
@end

@interface GPConfiguration : NSObject
@property(nonatomic, copy) NSString *origin,*endpoint,*environment;
+ (nullable instancetype)readService:(GPServiceConfig *)service;
@end
@implementation GPConfiguration
+ (instancetype)readService:(GPServiceConfig *)service {
    if(![service isKindOfClass:GPServiceConfig.class] || ![service.baseURL isKindOfClass:NSString.class] || [service.baseURL rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location!=NSNotFound)return nil;
    NSURLComponents *https=[NSURLComponents componentsWithString:service.baseURL];
    if(![https.scheme isEqual:@"https"] || !https.host.length || https.user || https.password || https.query || https.fragment || (https.path.length && ![https.path isEqual:@"/"]) || (https.port && (https.port.integerValue<1 || https.port.integerValue>65535)))return nil;
    https.host=https.host.lowercaseString;if(https.port.integerValue==443)https.port=nil;
    https.path=@"";if(!https.URL)return nil;
    GPConfiguration *configuration=[self new];configuration.origin=https.URL.absoluteString;
    https.scheme=@"wss";https.path=@"/v2/ws";configuration.endpoint=https.URL.absoluteString;return configuration;
}
@end

@class GamePlatformV2;
@interface GPGameController () <HJSessionListener>
@property(nonatomic, strong) HJGameSession *runtime;
@property(nonatomic, strong) UIView *view;
@property(nonatomic, strong) id<GPGameListener> listener;
@property(nonatomic, weak) GamePlatformV2 *owner;
@property(nonatomic, strong) GPConfiguration *configuration;
@property(nonatomic, strong) GPInitParams *initial;
@property(nonatomic, strong) GPLoadParams *parameters;
@property(nonatomic, strong) GPHTTPClient *http;
@property(nonatomic, strong) NSTimer *refreshTimer,*credentialTimer;
@property(nonatomic, copy) NSString *clientID,*sessionID,*ticket,*pendingCode;
@property(nonatomic, copy) NSString *module;
@property(nonatomic, copy) NSDictionary *launch;
@property(nonatomic, strong) NSMutableDictionary *gameStates;
@property(nonatomic) BOOL hasState;
@property(nonatomic, strong) NSDictionary *snapshot;
@property(nonatomic, strong) NSDictionary *pendingContentError, *lastErrorReport;
@property(nonatomic, copy) NSString *contentPhase;
@property(nonatomic, strong) NSMutableDictionary *playerStates;
@property(nonatomic) NSUInteger generation,requestGeneration,retryAttempt;
@property(nonatomic, strong) NSTimer *destroyTimer;
@property(nonatomic) BOOL releaseCompleted;
@property(nonatomic) BOOL terminalFailure;
@property(nonatomic) int64_t expires;
@property(nonatomic) BOOL destroyed,attached,sceneReady,connected,started,waitingCode,renewing,moduleLoaded;
@property(nonatomic,copy) NSDictionary *layoutOptions,*layoutResult,*layoutRequest;
@property(nonatomic,copy) GPLayoutCompletion layoutCompletion;
@property(nonatomic) NSUInteger layoutRevision,layoutSurface;
@property(nonatomic) BOOL layoutCapable,layoutPaused,layoutStartupComplete;
- (void)start;
- (void)fail:(NSInteger)code message:(NSString *)message;
- (void)beginSession:(NSString *)code;
- (void)event:(NSString *)event data:(NSDictionary *)data;
@end
// The coordinator retains the owner until explicit destroy. A host dropping its
// controller reference cannot unlock a still-running process-global engine.
static GPGameController *GPActiveGame;
@interface GamePlatformV2 ()
@property(nonatomic, strong) GPInitParams *parameters;
@property(nonatomic, strong) GPConfiguration *configuration;
@property(nonatomic, strong) GPHTTPClient *http;
@property(nonatomic, copy) NSArray<GPGameInfo *> *games;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) BOOL initialized;
@end


static BOOL GPLayoutNumber(id value) { return [value isKindOfClass:NSNumber.class]&&!GPBool(value)&&isfinite([value doubleValue]); }
static BOOL GPLayoutRect(id value) {
    if(![value isKindOfClass:NSDictionary.class])return NO;
    for(NSString *key in @[@"x",@"y",@"width",@"height"])if(!GPLayoutNumber(value[key]))return NO;
    return [value[@"width"] doubleValue]>=0&&[value[@"height"] doubleValue]>=0;
}
static BOOL GPValidLayoutResult(NSDictionary *result,NSDictionary *request) {
    id size=result[@"viewSize"],regions=result[@"inputRegions"];
    if(!GPInteger(result[@"version"])||![result[@"version"] isEqual:@1]||![@[@"applied",@"insufficient_space"] containsObject:result[@"status"]?:@""]||![result[@"reason"] isKindOfClass:NSString.class]||!GPInteger(result[@"autoScale"])||![result[@"autoScale"] isEqual:request[@"autoScale"]]||!GPBool(result[@"inputEnabled"])||![size isKindOfClass:NSDictionary.class]||![regions isKindOfClass:NSArray.class])return NO;
    for(NSString *key in @[@"width",@"height"])if(!GPLayoutNumber(size[key])||![size[key] isEqual:request[@"viewSize"][key]])return NO;
    if(!GPLayoutRect(result[@"safeRect"])||!GPLayoutRect(result[@"contentRect"])||!GPLayoutNumber(result[@"scale"])||[result[@"scale"] doubleValue]<=0)return NO;
    BOOL input=[result[@"inputEnabled"] boolValue];
    if((![request[@"inputEnabled"] boolValue]||[result[@"status"] isEqual:@"insufficient_space"])&&input)return NO;
    if(!input&&[regions count])return NO;
    for(id rect in regions){if(!GPLayoutRect(rect))return NO;
        if([rect[@"x"] doubleValue]<-1e-6||[rect[@"y"] doubleValue]<-1e-6||[rect[@"x"] doubleValue]+[rect[@"width"] doubleValue]>[size[@"width"] doubleValue]+1e-6||[rect[@"y"] doubleValue]+[rect[@"height"] doubleValue]>[size[@"height"] doubleValue]+1e-6)return NO;
    }
    return YES;
}

@interface GPLayoutView : UIView
@property(nonatomic,copy) void (^measure)(void);
@property(nonatomic,copy) NSArray<NSDictionary *> *regions;
@property(nonatomic) BOOL layoutEnabled;
@property(nonatomic) CGSize previousSize;
@property(nonatomic) UIEdgeInsets previousInsets;
@end
@implementation GPLayoutView
- (void)layoutSubviews {
    [super layoutSubviews];
    UIEdgeInsets safe=self.safeAreaInsets;
    if(!CGSizeEqualToSize(self.previousSize,self.bounds.size)||!UIEdgeInsetsEqualToEdgeInsets(self.previousInsets,safe)){
        self.previousSize=self.bounds.size;self.previousInsets=safe;if(self.measure)self.measure();
    }
}
- (void)didMoveToWindow { [super didMoveToWindow];if(self.measure)self.measure(); }
- (BOOL)pointInside:(CGPoint)p withEvent:(UIEvent *)event {
    if(!self.layoutEnabled)return [super pointInside:p withEvent:event];
    for(NSDictionary *r in self.regions)if(CGRectContainsPoint(CGRectMake([r[@"x"] doubleValue],[r[@"y"] doubleValue],[r[@"width"] doubleValue],[r[@"height"] doubleValue]),p))return YES;
    return NO;
}
@end
@interface GPGameController (LayoutInternal)
- (void)applyLayout;
- (void)layoutEvent:(NSDictionary *)event;
@end
@implementation GPGameController
- (instancetype)init { if((self=[super init])){
    GPLayoutView *view=[GPLayoutView new];_view=view;view.clipsToBounds=YES;
    __weak GPGameController *weak=self;view.measure=^{GPGameController *owner=weak;if(owner.layoutOptions&&!owner.destroyed){owner.layoutSurface++;owner.layoutRevision++;owner.layoutRequest=nil;[owner applyLayout];}};
    _playerStates=[NSMutableDictionary new];_gameStates=[NSMutableDictionary new];_generation=GPNextGeneration();_clientID=[@"ios-" stringByAppendingString:NSUUID.UUID.UUIDString.lowercaseString];
}return self; }
- (UIView *)getGameView { GPMain();return self.view; }

- (NSDictionary *)layoutStatus:(NSString *)state reason:(NSString *)reason {
    return @{@"version":@1,@"revision":@(self.layoutRevision),@"surface":@(MAX(1,self.layoutSurface)),@"status":state,@"reason":reason};
}
- (NSString *)getGameViewLayout { GPMain();return GPJSON(self.layoutResult?:[self layoutStatus:@"pending" reason:@"not_configured"]); }
- (void)publishLayout:(NSDictionary *)result terminal:(BOOL)terminal {
    if(self.destroyed)return;self.layoutResult=result;
    GPLayoutCompletion callback=terminal?self.layoutCompletion:(GPLayoutCompletion)nil;if(terminal)self.layoutCompletion=nil;
    if([self.listener respondsToSelector:@selector(onGameViewLayoutChanged:)])[self.listener onGameViewLayoutChanged:GPJSON(result)];
    if(callback&&!self.destroyed)callback(GPJSON(result));
}
- (void)updateGameViewLayout:(NSString *)json completion:(GPLayoutCompletion)completion {
    GPMain();NSDictionary *input=[json isKindOfClass:NSString.class]?GPObject([json dataUsingEncoding:NSUTF8StringEncoding]):nil;
    id safe=input[@"safeInsets"]?:@{};NSMutableDictionary *insets=[NSMutableDictionary new];BOOL valid=input!=nil&&[safe isKindOfClass:NSDictionary.class];
    for(NSString *key in @[@"left",@"top",@"right",@"bottom"]){id n=valid?safe[key]:nil;n=n?:@0;if(![n isKindOfClass:NSNumber.class]||GPBool(n)||!isfinite([n doubleValue])||[n doubleValue]<0)valid=NO;else insets[key]=n;}
    id scale=input[@"autoScale"]?:@0,enabled=input[@"inputEnabled"]?:@YES;
    valid=valid&&GPInteger(scale)&&([scale integerValue]==0||[scale integerValue]==1)&&GPBool(enabled);
    if(!valid||self.destroyed||self.terminalFailure){if(completion)completion(GPJSON([self layoutStatus:@"rejected" reason:(self.destroyed||self.terminalFailure)?@"invalid_state":@"invalid_argument"]));return;}
    GPLayoutCompletion old=self.layoutCompletion;NSDictionary *superseded=[self layoutStatus:@"superseded" reason:@"replaced"];
    self.layoutOptions=@{@"safeInsets":insets,@"autoScale":scale,@"inputEnabled":enabled};self.layoutCompletion=completion;
    self.layoutRevision++;NSUInteger current=self.layoutRevision;self.layoutSurface=MAX(1,self.layoutSurface);self.layoutRequest=nil;
    if(old)old(GPJSON(superseded));
    if(!self.destroyed&&self.layoutRevision==current)[self applyLayout];
}
- (UIEdgeInsets)mergedLayoutInsets {
    NSDictionary *safe=self.layoutOptions[@"safeInsets"];UIEdgeInsets system=self.view.safeAreaInsets;
    return UIEdgeInsetsMake(MAX([safe[@"top"] doubleValue],system.top),MAX([safe[@"left"] doubleValue],system.left),MAX([safe[@"bottom"] doubleValue],system.bottom),MAX([safe[@"right"] doubleValue],system.right));
}
- (void)syncLoadingSafeInsets {
    if(!self.layoutOptions||!self.runtime||self.destroyed)return;
    // Native loading exists before game startup/capability negotiation completes.
    [self.runtime setLoadingSafeInsets:[self mergedLayoutInsets]];
}
- (void)applyLayout {
    if(!self.layoutOptions||self.destroyed)return;
    [self syncLoadingSafeInsets];
    if(self.destroyed)return;
    GPLayoutView *view=(GPLayoutView *)self.view;
    view.layoutEnabled=self.layoutStartupComplete&&self.layoutCapable;
    if(self.layoutStartupComplete&&!self.layoutCapable){[self publishLayout:[self layoutStatus:@"unsupported" reason:@"layout_protocol_unavailable"] terminal:YES];return;}
    if(self.layoutRequest&&!self.layoutPaused)return;
    view.regions=@[];
    NSUInteger revision=self.layoutRevision;
    [self publishLayout:[self layoutStatus:@"pending" reason:self.layoutPaused?@"background":@"awaiting_frame"] terminal:NO];
    if(self.destroyed||revision!=self.layoutRevision||!self.layoutStartupComplete||self.layoutPaused||!view.window||view.bounds.size.width<=0||view.bounds.size.height<=0)return;
    UIEdgeInsets merged=[self mergedLayoutInsets];
    NSDictionary *request=@{@"version":@1,@"revision":@(revision),@"surface":@(self.layoutSurface),@"viewSize":@{@"width":@(view.bounds.size.width),@"height":@(view.bounds.size.height)},@"safeInsets":@{@"left":@(merged.left),@"top":@(merged.top),@"right":@(merged.right),@"bottom":@(merged.bottom)},@"autoScale":self.layoutOptions[@"autoScale"],@"inputEnabled":self.layoutOptions[@"inputEnabled"]};
    self.layoutRequest=request;
    if(![self.runtime sendPlatformEvent:@"game-view-layout" payloadJSON:GPJSON(request) error:nil])[self publishLayout:[self layoutStatus:@"rejected" reason:@"bridge_rejected"] terminal:YES];
}
- (void)layoutEvent:(NSDictionary *)event {
    id payload=event[@"payload"];
    if([event[@"type"] isEqual:@"game-view-layout-capabilities"]){if(!self.layoutStartupComplete)self.layoutCapable=[payload isKindOfClass:NSDictionary.class]&&GPInteger(payload[@"version"])&&[payload[@"version"] isEqual:@1];return;}
    if(![payload isKindOfClass:NSDictionary.class]||self.layoutPaused||!self.layoutRequest||![self.layoutResult[@"status"] isEqual:@"pending"]||!self.layoutCapable||!self.layoutStartupComplete||!GPInteger(payload[@"revision"])||!GPInteger(payload[@"surface"])||[payload[@"revision"] unsignedIntegerValue]!=self.layoutRevision||[payload[@"surface"] unsignedIntegerValue]!=self.layoutSurface)return;
    if(!GPValidLayoutResult(payload,self.layoutRequest)){
        ((GPLayoutView *)self.view).regions=@[];
        [self publishLayout:[self layoutStatus:@"rejected" reason:@"invalid_layout_result"] terminal:YES];return;
    }
    ((GPLayoutView *)self.view).regions=payload[@"inputRegions"];
    [self publishLayout:payload terminal:YES];
}

- (NSDictionary *)context {
    return @{@"generation":@(self.generation),@"environment":self.configuration.environment,@"appId":self.initial.appId,
             @"mgId":[NSString stringWithFormat:@"%lld",self.parameters.mgId],@"roomId":self.parameters.roomId,
             @"userId":self.parameters.userId,@"sessionId":self.sessionID?:@""};
}
- (BOOL)dispatch:(NSString *)type payload:(NSDictionary *)payload {
    if(self.destroyed || self.terminalFailure || !self.attached || !self.sceneReady)return NO;
    return [self.runtime sendPlatformEvent:@"platform" payloadJSON:GPJSON(@{@"schema":@2,@"type":type,@"context":[self context],@"payload":payload?:@{}}) error:nil];
}
- (void)sessionState:(NSString *)state reason:(NSString *)reason {
    if(!self.destroyed)[self.listener onGameStateChange:@"gp_session" dataJson:GPJSON(@{@"state":state,@"reason":reason?:@""})];
}
- (void)fail:(NSInteger)code message:(NSString *)message {
    if(self.destroyed || self.terminalFailure)return;
    self.terminalFailure=YES;self.connected=NO;++self.requestGeneration;
    [self.refreshTimer invalidate];self.refreshTimer=nil;[self.credentialTimer invalidate];self.credentialTimer=nil;
    [self.http cancel];[self.listener onGameStateChange:@"gp_session" dataJson:GPJSON(@{@"state":@"failed",@"reason":message?:@"",@"error_code":@(code),@"error_report":self.lastErrorReport ?: GPErrorReport(@"platform",message ?: @"",code,@"session",nil)})];if(!self.destroyed)[self.listener onError:code message:message];
}
- (void)start {
    if(self.destroyed || self.terminalFailure)return;
    if([self.listener respondsToSelector:@selector(onGameLoadingProgress:)])[self.listener onGameLoadingProgress:0];
    if(!self.destroyed)[self beginSession:self.parameters.code];
}
- (NSDictionary *)versions {
    return @{@"sdk_version":HJGameSDK.sdkVersion,@"runtime_version":@"2.0.0",@"resource_version":@"2.0.0",@"host_contract":@2};
}
- (void)beginSession:(NSString *)code {
    NSMutableDictionary *body=[[self versions] mutableCopy];
    [body addEntriesFromDictionary:@{@"app_id":self.initial.appId,@"app_key":self.initial.appKey,
        @"uid":self.parameters.userId,@"room_id":self.parameters.roomId,@"mg_id":[NSString stringWithFormat:@"%lld",self.parameters.mgId],
        @"code":code,@"client_id":self.clientID,@"platform":@"ios",@"package_id":NSBundle.mainBundle.bundleIdentifier?:@""}];
    NSUInteger generation=self.generation,request=++self.requestGeneration;__weak __typeof__(self) weak=self;
    [self.http post:@"/v2/sdk/session" body:body ticket:nil completion:^(NSDictionary *data,NSInteger error,NSString *message){
        GPGameController *owner=weak;if(!owner || owner.destroyed || owner.terminalFailure || owner.generation!=generation || owner.requestGeneration!=request)return;
        if(error){if(error==2009 || error==2018)[owner requireCode];else [owner fail:error message:message];return;}
        if(![owner acceptSession:data sameSession:NO]){[owner fail:GPClientErrorTransport message:@"invalid_session_response"];return;}
        [owner attach];
    }];
}
- (BOOL)acceptSession:(NSDictionary *)data sameSession:(BOOL)sameSession {
    NSDictionary *user=data[@"user_info"], *launch=data[@"game"];
    if(!GPValidLaunchDescriptor(launch,HJGameSDK.sdkVersion) ||
       ![launch[@"mg_id"] isEqual:[NSString stringWithFormat:@"%lld",self.parameters.mgId]] ||
       (sameSession && !GPSameLaunchDescriptor(launch,self.launch)) || (!sameSession && !GPValidResource(launch[@"resource"])))return NO;
    if(!GPString(data[@"session_id"],128) || !GPString(data[@"ticket"],2048) || !GPInteger(data[@"expire_date"]) || !GPInteger(data[@"refresh_after_ms"]) ||
       [data[@"expire_date"] longLongValue]<=(int64_t)(NSDate.date.timeIntervalSince1970*1000) || [data[@"refresh_after_ms"] longLongValue]<0 ||
       ![data[@"room_id"] isEqual:self.parameters.roomId] || ![data[@"mg_id"] isEqual:[NSString stringWithFormat:@"%lld",self.parameters.mgId]] ||
       ![user isKindOfClass:NSDictionary.class] || ![user[@"uid"] isEqual:self.parameters.userId] ||
       (sameSession && ![data[@"session_id"] isEqual:self.sessionID]))return NO;
    if(!sameSession)self.launch=[launch copy];self.module=launch[@"module"];
    self.sessionID=data[@"session_id"];self.ticket=data[@"ticket"];self.expires=[data[@"expire_date"] longLongValue];
    self.waitingCode=NO;self.renewing=NO;self.retryAttempt=0;[self.credentialTimer invalidate];self.credentialTimer=nil;
    // Retain no app code once exchanged; app credentials never enter the JS bridge.
    self.parameters=[[GPLoadParams alloc] initWithUserId:self.parameters.userId roomId:self.parameters.roomId code:@"" mgId:self.parameters.mgId language:self.parameters.language];
    NSTimeInterval delay=MAX(.25,[data[@"refresh_after_ms"] doubleValue]/1000.0);
    [self scheduleRefresh:delay];return YES;
}
- (void)scheduleRefresh:(NSTimeInterval)delay {
    [self.refreshTimer invalidate];NSUInteger generation=self.generation;__weak __typeof__(self) weak=self;
    self.refreshTimer=[NSTimer scheduledTimerWithTimeInterval:delay repeats:NO block:^(NSTimer *timer){
        GPGameController *owner=weak;if(owner && !owner.destroyed && owner.generation==generation)[owner renew:nil];
    }];
}
- (NSDictionary *)networkOptions {
    return @{@"hostContract":@2,@"environment":self.configuration.environment,@"appId":self.initial.appId,
        @"mgId":[NSString stringWithFormat:@"%lld",self.parameters.mgId],@"endpoint":self.configuration.endpoint,
        @"roomId":self.parameters.roomId,@"sessionId":self.sessionID,@"token":self.ticket,@"expectedUserId":self.parameters.userId,
        @"clientId":self.clientID,@"generation":@(self.generation),@"module":self.module};
}
- (void)attach {
    if(self.destroyed || self.terminalFailure)return;
    NSError *error=nil;
    NSDictionary *resource=self.launch[@"resource"];
    HJResolvedContent *source=[[HJResolvedContent alloc] initWithResourceURL:[NSURL URLWithString:resource[@"url"]] size:[resource[@"size"] longLongValue] sha256:resource[@"sha256"] platform:resource[@"platform"] error:&error];
    HJGameRequest *request=source?[[HJGameRequest alloc] initWithGameID:self.launch[@"content_game_id"] launchID:[NSString stringWithFormat:@"platform-v2-%lu",(unsigned long)self.generation] contentSource:source error:&error]:nil;
    self.runtime=request?[HJGameSDK createSessionWithRequest:request listener:self error:&error]:nil;
    if(!self.runtime){[self fail:GPClientErrorRuntime message:@"runtime_unavailable"];return;}
    self.attached=YES;
    [self.runtime setRuntimeInfoVisible:self.initial.showinfo environment:self.configuration.environment];
    __weak GPGameController *weak=self;
    if(![self.runtime observeStartupEventsDrained:^{GPGameController *owner=weak;if(owner&&!owner.destroyed&&!owner.terminalFailure){owner.layoutStartupComplete=YES;[owner applyLayout];}} error:&error]){[self fail:GPClientErrorRuntime message:@"runtime_unavailable"];return;}
    if(![self.runtime configurePlatform:GPJSON(@{@"network":[self networkOptions]}) error:&error]){[self fail:GPClientErrorRuntime message:@"invalid_platform_options"];return;}
    self.runtime.view.frame=self.view.bounds;self.runtime.view.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    [self.view addSubview:self.runtime.view];
    HJGameSession *runtime=self.runtime;
    [self syncLoadingSafeInsets];
    if(self.destroyed||self.terminalFailure||self.runtime!=runtime)return;
    if(![runtime loadAndReturnError:&error])[self fail:GPClientErrorRuntime message:error.localizedDescription];
}
- (void)gameReady:(NSString *)gameID version:(NSString *)version {
    if(self.destroyed || self.terminalFailure || self.sceneReady)return;
    self.sceneReady=YES;
    [self loadRuntime];
    [self maybeStarted];
    if([self.listener respondsToSelector:@selector(onGameLoadingProgress:)])[self.listener onGameLoadingProgress:80];
}
- (void)contentStateChanged:(HJContentState)state completedBytes:(int64_t)completedBytes totalBytes:(int64_t)totalBytes {
    if(self.destroyed || self.terminalFailure)return;
    NSString *stage=nil;
    switch(state){
        case HJContentStateChecking:stage=@"checking";break;
        case HJContentStateDownloading:stage=@"downloading";break;
        case HJContentStateVerifying:stage=@"verifying";break;
        case HJContentStateInstalling:stage=@"installing";break;
        case HJContentStateLaunching:stage=@"launching";break;
        case HJContentStateReady:stage=@"ready";break;
        case HJContentStateRetryableError:stage=@"retryable_error";break;
        case HJContentStateTerminalError:stage=@"terminal_error";break;
    }
    if(stage){
        NSDictionary *progress=@{@"stage":stage,@"completedBytes":@(completedBytes),@"totalBytes":@(totalBytes),@"retryable":@(state==HJContentStateRetryableError)};
        if(state==HJContentStateRetryableError || state==HJContentStateTerminalError){self.pendingContentError=progress;return;}
        self.contentPhase=stage;
        [self.listener onGameStateChange:@"gp_loading" dataJson:GPJSON(progress)];
    }
}
- (void)loadRuntime {
    if(self.moduleLoaded || !self.sceneReady || self.waitingCode || self.destroyed || self.terminalFailure || NSDate.date.timeIntervalSince1970*1000>=self.expires)return;
    self.moduleLoaded=YES;
    if(![self dispatch:@"load" payload:[self networkOptions]])[self fail:GPClientErrorRuntime message:@"bridge_rejected"];
}
- (void)gameEvent:(NSString *)json {
    if(self.destroyed || self.terminalFailure)return;
    NSDictionary *event=GPObject([json dataUsingEncoding:NSUTF8StringEncoding]), *payload=event[@"payload"];
    NSString *type=event[@"type"];
    if([type isEqual:@"game-view-layout"]||[type isEqual:@"game-view-layout-capabilities"]){[self layoutEvent:event];return;}
    if(![@[@"network",@"game-state",@"player-state"] containsObject:type?:@""])return;
    if(![payload isKindOfClass:NSDictionary.class]){[self fail:GPClientErrorRuntime message:@"invalid_runtime_event"];return;}
    if([type isEqual:@"network"])[self event:@"networkChanged" data:payload];
    else if([type isEqual:@"game-state"] && GPString(payload[@"state"],128) && [payload[@"value"] isKindOfClass:NSDictionary.class]){
        self.gameStates[payload[@"state"]]=payload[@"value"];
        [self.listener onGameStateChange:payload[@"state"] dataJson:GPJSON(payload[@"value"])];
    }else if([type isEqual:@"player-state"] && GPString(payload[@"uid"],200) && GPString(payload[@"state"],128) && [payload[@"value"] isKindOfClass:NSDictionary.class]){
        [self player:payload[@"uid"] state:payload[@"state"] data:payload[@"value"]];
    }else [self fail:GPClientErrorRuntime message:@"invalid_runtime_event"];

}
- (void)gameFailed:(NSError *)error {
    if(self.destroyed || self.terminalFailure)return;
    NSString *code=[error.userInfo[@"codeName"] isKindOfClass:NSString.class]?error.userInfo[@"codeName"]:@"";
    NSNumber *retry=GPBool(error.userInfo[@"retryable"])?error.userInfo[@"retryable"]:nil;
    self.lastErrorReport=GPErrorReport(@"core",code,GPClientErrorRuntime,self.contentPhase ?: @"checking",retry);
    if(self.pendingContentError){
        NSMutableDictionary *progress=[self.pendingContentError mutableCopy];self.pendingContentError=nil;
        progress[@"error_report"]=self.lastErrorReport;
        [self.listener onGameStateChange:@"gp_loading" dataJson:GPJSON(progress)];
    }
    [self fail:GPClientErrorRuntime message:error.localizedDescription];
}
- (void)setAudio:(NSDictionary *)options {
    if(![self.runtime sendPlatformEvent:@"set-audio" payloadJSON:GPJSON(options) error:nil])[self fail:GPClientErrorRuntime message:@"audio_rejected"];
}
- (void)requireCode {
    if(self.destroyed || self.terminalFailure || self.waitingCode)return;
    [self.refreshTimer invalidate];self.refreshTimer=nil;self.waitingCode=YES;self.renewing=NO;self.connected=NO;
    NSUInteger generation=self.generation,request=self.requestGeneration;__weak __typeof__(self) weak=self;
    self.credentialTimer=[NSTimer scheduledTimerWithTimeInterval:30 repeats:NO block:^(NSTimer *timer){
        GPGameController *owner=weak;if(owner && !owner.destroyed && owner.generation==generation && owner.waitingCode)
            [owner fail:2018 message:@"credential_timeout"];
    }];
    // A synchronous host update may start either first authentication or renewal.
    // Install its deadline first so successful authentication can invalidate it.
    [self sessionState:@"needs_auth" reason:@"needs_auth"];
    if(self.destroyed || self.terminalFailure || !self.waitingCode || self.renewing || self.requestGeneration!=request)return;
    [self.listener onExpireCode];
}
- (void)retryRenew:(NSString *)code {
    int64_t remaining=self.expires-(int64_t)(NSDate.date.timeIntervalSince1970*1000);
    if(remaining<=0){[self requireCode];return;}
    NSTimeInterval delay=MIN((double)(1ULL << MIN(self.retryAttempt++,3)),remaining/1000.0);
    [self.refreshTimer invalidate];NSUInteger generation=self.generation;__weak __typeof__(self) weak=self;
    self.refreshTimer=[NSTimer scheduledTimerWithTimeInterval:delay repeats:NO block:^(NSTimer *timer){
        GPGameController *owner=weak;if(!owner || owner.destroyed || owner.terminalFailure || owner.generation!=generation)return;
        if(NSDate.date.timeIntervalSince1970*1000>=owner.expires)[owner requireCode];else [owner renew:code];
    }];
}
- (void)renew:(NSString *)code {
    if(self.destroyed || self.terminalFailure || (self.waitingCode && !code))return;
    // Ticket rotation is serial. Starting reauthentication with a ticket while
    // refresh rotates it could strand the controller on an invalid old ticket.
    if(self.renewing){if(code)self.pendingCode=[code copy];return;}
    if(!self.sessionID.length){if(code)[self beginSession:code];else [self requireCode];return;}
    [self.refreshTimer invalidate];self.refreshTimer=nil;self.renewing=YES;
    NSUInteger generation=self.generation,request=++self.requestGeneration;__weak __typeof__(self) weak=self;
    NSMutableDictionary *body=[@{@"session_id":self.sessionID} mutableCopy];if(code)body[@"code"]=code;
    NSString *path=code?@"/v2/sdk/session/reauthenticate":@"/v2/sdk/session/refresh";
    [self.http post:path body:body ticket:self.ticket completion:^(NSDictionary *data,NSInteger error,NSString *message){
        GPGameController *owner=weak;if(!owner || owner.destroyed || owner.terminalFailure || owner.generation!=generation || owner.requestGeneration!=request)return;
        owner.renewing=NO;
        if(error){
            if(owner.pendingCode.length){NSString *pending=owner.pendingCode;owner.pendingCode=nil;[owner renew:pending];return;}
            if(error==2008 || error==2009 || error==2010 || error==2018){[owner requireCode];}
            else if(error==GPClientErrorTransport || error==2016 || error==2015){
                [owner sessionState:@"reconnecting" reason:message];
                if(owner.destroyed || owner.terminalFailure || owner.generation!=generation || owner.requestGeneration!=request)return;
                [owner retryRenew:code];
            }else [owner fail:error message:message];return;
        }
        if(![owner acceptSession:data sameSession:YES]){[owner fail:GPClientErrorTransport message:@"invalid_session_response"];return;}
        if(owner.sceneReady){
            owner.connected=NO;
            if(!owner.moduleLoaded)[owner loadRuntime];
            else if(![owner dispatch:@"ticket" payload:@{@"token":owner.ticket,@"expire_date":@(owner.expires)}])[owner fail:GPClientErrorRuntime message:@"bridge_rejected"];
        }
        if(!owner.destroyed && owner.pendingCode.length){NSString *pending=owner.pendingCode;owner.pendingCode=nil;[owner renew:pending];}
    }];
}
- (void)updateCode:(NSString *)code {
    GPMain();if(self.destroyed || self.terminalFailure)return;
    if(!GPString(code,8192)){[self.listener onError:2001 message:@"invalid_code"];return;}
    // Keep the original deadline until authentication actually succeeds. A
    // temporary HTTPS error must not leave waitingCode without a timeout.
    [self renew:code];
}
- (void)event:(NSString *)event data:(NSDictionary *)data {
    if(self.destroyed || self.terminalFailure)return;
    if([event isEqual:@"error"]){[self fail:GPClientErrorRuntime message:GPString(data[@"code"],128)?data[@"code"]:@"runtime_error"];return;}
    if(![event isEqual:@"networkChanged"] && ![event isEqual:@"sdkError"])return;
    if(![data[@"schema"] isEqual:@2])return;
    NSDictionary *context=[self context];for(NSString *key in context)if(![context[key] isEqual:data[key]])return;
    NSString *type=data[@"type"];
    if([type isEqual:@"connection"]){
        NSString *state=data[@"state"];
        self.connected=[state isEqual:@"connected"];
        if(self.connected){[self maybeStarted];[self sessionState:@"connected" reason:@""];}
        else if([state isEqual:@"credential-required"] || [state isEqual:@"needs_auth"])[self renew:nil];
        else if([state isEqual:@"error"] || [state isEqual:@"failed"])[self fail:GPClientErrorTransport message:@"connection_failed"];
        else [self sessionState:@"reconnecting" reason:@""];
    }else if([type isEqual:@"credential-required"])[self renew:nil];
    else if([type isEqual:@"state"]){
        NSDictionary *room=data[@"room"];
        if(![room isKindOfClass:NSDictionary.class] || ![room[@"id"] isEqual:self.parameters.roomId] ||
           !GPInteger(room[@"revision"]) || [room[@"revision"] longLongValue]<1){[self fail:GPClientErrorRuntime message:@"invalid_runtime_state"];return;}
        if(self.snapshot && [room[@"revision"] longLongValue]<[self.snapshot[@"revision"] longLongValue])return;
        self.snapshot=room;self.hasState=YES;self.gameStates[@"gp_module_state"]=room;
        [self.listener onGameStateChange:@"gp_module_state" dataJson:GPJSON(room)];[self maybeStarted];
    }
    else if([type isEqual:@"error"] || [event isEqual:@"sdkError"]){
        NSString *reason=GPString(data[@"code"],128)?data[@"code"]:@"runtime_error";
        if([reason isEqual:@"needs_auth"] || [reason isEqual:@"code_expired"])[self requireCode];
        else if([@[@"compute_busy",@"stale_state",@"invalid_phase",@"room_full"] containsObject:reason])[self.listener onError:GPClientErrorRuntime message:reason];
        else [self fail:[reason isEqual:@"maintenance"]?2017:[reason isEqual:@"upgrade_required"]?2013:GPClientErrorRuntime message:reason];
    }
}
- (void)maybeStarted {
    if(self.destroyed || self.terminalFailure || self.started || self.waitingCode || NSDate.date.timeIntervalSince1970*1000>=self.expires || !self.sceneReady || !self.connected || !self.hasState)return;
    self.started=YES;
    if([self.listener respondsToSelector:@selector(onGameLoadingProgress:)])[self.listener onGameLoadingProgress:100];
    if(!self.destroyed)[self.listener onGameStarted];
}
- (void)player:(NSString *)uid state:(NSString *)state data:(NSDictionary *)data {
    if(self.destroyed || self.terminalFailure)return;
    // Nested maps preserve opaque identifiers, including '/' without collisions.
    NSMutableDictionary *states=self.playerStates[uid];if(!states){states=[NSMutableDictionary new];self.playerStates[uid]=states;}
    if([states[state] isEqual:data])return;states[state]=data;
    [self.listener onPlayerStateChange:uid state:state dataJson:GPJSON(data)];
}
- (void)notifyStateChange:(NSString *)state dataJson:(NSString *)json completion:(GPCompletion)completion {
    GPMain();NSDictionary *data=[json isKindOfClass:NSString.class]?GPObject([json dataUsingEncoding:NSUTF8StringEncoding]):nil;
    NSInteger error=0;NSString *message=@"";BOOL command=NO;
    if(self.destroyed || self.terminalFailure || !self.started || !self.connected || NSDate.date.timeIntervalSince1970*1000>=self.expires){error=GPClientErrorInvalidState;message=@"invalid_state";}
    else if(!data){error=2001;message=@"invalid_argument";}
    else if([state isEqual:@"app_common_open_sound"]){
        if(!GPBool(data[@"isOpen"])){error=2001;message=@"invalid_argument";}else [self setAudio:@{@"enabled":data[@"isOpen"]}];
    }else if([state isEqual:@"app_common_game_sound_volume"]){
        if(!GPInteger(data[@"volume"]) || [data[@"volume"] integerValue]<0 || [data[@"volume"] integerValue]>100){error=2001;message=@"invalid_argument";}else [self setAudio:@{@"volume":@([data[@"volume"] floatValue]/100)}];
    }
    else if(GPString(state,128))command=YES;
    else {error=2001;message=@"invalid_argument";}
    if(!error && command && ![self dispatch:@"command" payload:@{@"name":state,@"payload":data}]){error=GPClientErrorRuntime;message=@"bridge_rejected";}
    if(completion)completion(error,message);
}
- (NSString *)getGameState:(NSString *)state { GPMain();return GPJSON(self.gameStates[state]); }
- (NSString *)getPlayerState:(NSString *)uid state:(NSString *)state { GPMain();return GPJSON(self.playerStates[uid][state]); }
- (void)playMG { GPMain();if(!self.destroyed && self.attached)[self.runtime resumeAndReturnError:nil];if(self.layoutPaused){self.layoutPaused=NO;self.layoutRevision++;self.layoutRequest=nil;[self applyLayout];} }
- (void)pauseMG { GPMain();if(!self.layoutPaused){self.layoutPaused=YES;self.layoutRevision++;self.layoutRequest=nil;[self applyLayout];}if(!self.destroyed && self.attached)[self.runtime pauseAndReturnError:nil]; }
- (void)destroyMG {
    self.layoutCompletion=nil;self.layoutRequest=nil;((GPLayoutView *)self.view).measure=nil;((GPLayoutView *)self.view).regions=@[];
    GPMain();if(self.destroyed)return;
    self.destroyed=YES;self.generation=GPNextGeneration();++self.requestGeneration;
    [self.refreshTimer invalidate];self.refreshTimer=nil;[self.credentialTimer invalidate];self.credentialTimer=nil;
    [self.http cancel];self.http=nil;
    BOOL needsDetach=self.runtime!=nil;self.attached=NO;
    // Best-effort revocation is independent of the destroyed controller and
    // never projects callbacks into a later game. Server leases remain the fallback.
    if(self.sessionID.length && self.ticket.length){
        GPHTTPClient *revoke=[[GPHTTPClient alloc] initWithOrigin:self.configuration.origin];
        [revoke post:@"/v2/sdk/session/destroy" body:@{@"session_id":self.sessionID} ticket:self.ticket completion:^(NSDictionary *data,NSInteger code,NSString *message){[revoke cancel];}];
    }
    self.ticket=@"";self.sessionID=@"";self.pendingCode=nil;self.parameters=nil;self.initial=nil;self.configuration=nil;self.snapshot=nil;[self.playerStates removeAllObjects];[self.gameStates removeAllObjects];[self.view removeFromSuperview];
    if(needsDetach){
        __weak __typeof__(self) weak=self;
        self.destroyTimer=[NSTimer scheduledTimerWithTimeInterval:8 repeats:NO block:^(NSTimer *timer){
            GPGameController *owner=weak;if(owner && !owner.releaseCompleted)[owner.listener onError:GPClientErrorRuntime message:@"destroy_not_confirmed"];
        }];
        if(![self.runtime destroyWithCompletion:^{[weak completeRelease];} error:nil])[self.listener onError:GPClientErrorRuntime message:@"destroy_not_confirmed"];
    }else [self completeRelease];
}
- (void)completeRelease {
    GPMain();if(self.releaseCompleted)return;self.releaseCompleted=YES;self.runtime=nil;
    [self.destroyTimer invalidate];self.destroyTimer=nil;
    if(GPActiveGame==self)GPActiveGame=nil;
    id<GPGameListener> listener=self.listener;self.listener=nil;[listener onGameDestroyed];
}
@end

@implementation GamePlatformV2
- (void)dealloc {
    GPHTTPClient *http=_http;
    if(NSThread.isMainThread)[http cancel];else dispatch_async(dispatch_get_main_queue(), ^{[http cancel];});
}
- (void)initSDK:(GPInitParams *)params completion:(GPCompletion)completion {
    GPMain();
    if(GPActiveGame.owner==self){completion(GPClientErrorInvalidState,@"destroy_before_initializing");return;}
    self.initialized=NO;self.games=@[];self.parameters=nil;self.configuration=nil;[self.http cancel];self.http=nil;
    NSUInteger generation=self.generation=GPNextGeneration();
    if(![params isKindOfClass:GPInitParams.class] || !GPString(params.appId,128) || !GPString(params.appKey,256) || !GPString(params.userId,200) || ![params.service isKindOfClass:GPServiceConfig.class] || !NSBundle.mainBundle.bundleIdentifier.length){completion(2001,@"invalid_argument");return;}
    GPConfiguration *configuration=[GPConfiguration readService:params.service];if(!configuration){completion(2001,@"invalid_service_config");return;}
    self.parameters=params;self.configuration=configuration;self.http=[[GPHTTPClient alloc] initWithOrigin:configuration.origin];
    NSDictionary *body=@{@"app_id":params.appId,@"app_key":params.appKey,@"user_id":params.userId,
        @"platform":@"ios",@"package_id":NSBundle.mainBundle.bundleIdentifier,@"sdk_version":HJGameSDK.sdkVersion,@"runtime_version":@"2.0.0",@"resource_version":@"2.0.0",@"host_contract":@2};
    __weak __typeof__(self) weak=self;
    [self.http post:@"/v2/sdk/init" body:body ticket:nil completion:^(NSDictionary *data,NSInteger code,NSString *message){
        GamePlatformV2 *owner=weak;if(!owner || owner.generation!=generation)return;
        if(code){completion(code,message);return;}
        if(![data[@"host_contract"] isEqual:@2] || ![data[@"sdk_version"] isEqual:HJGameSDK.sdkVersion] || ![data[@"mg_info_list"] isKindOfClass:NSArray.class]){completion(2013,@"release_mismatch");return;}
        if(!GPString(data[@"environment"],32)){completion(2013,@"invalid_runtime_context");return;}
        configuration.environment=data[@"environment"];
        NSMutableArray *games=[NSMutableArray new];NSMutableSet *seen=[NSMutableSet new];
        for(id remote in data[@"mg_info_list"]){
            if(!GPValidLaunchDescriptor(remote,HJGameSDK.sdkVersion) || !GPString(remote[@"name"],256) || [seen containsObject:remote[@"mg_id"]]){completion(GPClientErrorTransport,@"invalid_catalog");return;}
            [seen addObject:remote[@"mg_id"]];
            GPGameInfo *game=[GPGameInfo new];game.mgId=[remote[@"mg_id"] longLongValue];game.name=remote[@"name"];game.launch=remote;[games addObject:game];
        }
        NSError *coreError=nil;
        if(![HJGameSDK ensureInitializedAndReturnError:&coreError]){completion(GPClientErrorRuntime,@"core_initialization_failed");return;}
        owner.games=games.copy;owner.initialized=YES;completion(0,@"");
    }];
}
- (NSArray<GPGameInfo *> *)getMGList { GPMain();return self.initialized?self.games.copy:@[]; }
- (GPGameController *)loadMG:(GPLoadParams *)params listener:(id<GPGameListener>)listener {
    GPMain();GPGameController *game=[GPGameController new];game.listener=listener;game.owner=self;
    NSInteger failure=0;NSString *message=@"";
    if(GPActiveGame){failure=GPClientErrorSessionBusy;message=@"session_busy";}
    else if(!self.initialized){failure=GPClientErrorInvalidState;message=@"not_initialized";}
    else if(![params.language isEqual:@"zh-CN"]){failure=2014;message=@"language_unsupported";}
    else if(![params isKindOfClass:GPLoadParams.class] || ![params.userId isEqual:self.parameters.userId] || !GPString(params.roomId,128) || !GPString(params.code,8192) || params.mgId<=0 || !GPString(params.language,32)){failure=2001;message=@"invalid_argument";}
    if(failure){dispatch_async(dispatch_get_main_queue(), ^{[game fail:failure message:message];});return game;}
    game.initial=self.parameters;game.parameters=params;game.configuration=self.configuration;

    game.http=[[GPHTTPClient alloc] initWithOrigin:self.configuration.origin];GPActiveGame=game;
    dispatch_async(dispatch_get_main_queue(), ^{[game start];});return game;
}
- (void)uninitSDK {
    GPMain();if(GPActiveGame.owner==self)[GPActiveGame destroyMG];
    self.generation=GPNextGeneration();self.initialized=NO;self.games=@[];self.parameters=nil;self.configuration=nil;[self.http cancel];self.http=nil;
}
@end
