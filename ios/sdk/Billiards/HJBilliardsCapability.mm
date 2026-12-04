#import "HJBilliardsCapability.h"
#import <AVFoundation/AVFoundation.h>
#include "CoreBridge.h"
#include "bindings/jswrapper/SeApi.h"
#include "BilliardsBootstrap.h"
#include <cmath>

// Native adapters preserve mainline socket and serial sound semantics. Physics
// and JSB command mapping are compiled unchanged by the reviewed generator.
static void mainThread() { NSCAssert(NSThread.isMainThread,@"Billiards capability requires main"); }
@interface HJBilliardsNative : NSObject <NSURLSessionWebSocketDelegate>
@property(nonatomic,strong) NSURLSession *urlSession;
@property(nonatomic,strong) NSMutableDictionary<NSNumber *,NSURLSessionWebSocketTask *> *sockets;
@property(nonatomic,strong) NSMutableDictionary<NSNumber *,NSNumber *> *socketIDs;
@property(nonatomic,strong) dispatch_queue_t soundQueue;
@property(nonatomic,copy) NSArray<NSArray<AVAudioPlayer *> *> *soundPools;
@property(atomic) NSUInteger soundGeneration;
@property(nonatomic) NSUInteger epoch;
@property(nonatomic) NSInteger soundStatus;
@property(nonatomic) BOOL active,interrupted;
@property(nonatomic,strong) NSURL *bundleRoot;
+ (instancetype)shared;
@end

@implementation HJBilliardsNative
+ (instancetype)shared { static id value;static dispatch_once_t once;dispatch_once(&once,^{value=[self new];});return value; }
- (instancetype)init {
    if((self=[super init])) {
        _sockets=[NSMutableDictionary new];_socketIDs=[NSMutableDictionary new];_soundPools=@[];
        _soundQueue=dispatch_queue_create("dev.gameplatform.billiards.sound",DISPATCH_QUEUE_SERIAL);
        NSURLSessionConfiguration *configuration=NSURLSessionConfiguration.ephemeralSessionConfiguration;
        configuration.HTTPCookieStorage=nil;configuration.URLCredentialStorage=nil;configuration.URLCache=nil;
        configuration.HTTPShouldSetCookies=NO;
        _urlSession=[NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:NSOperationQueue.mainQueue];
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(audioInterrupted:) name:AVAudioSessionInterruptionNotification object:nil];
    }return self;
}
- (void)bind {
    mainThread();NSCAssert(!self.active,@"Previous Native capability did not release");
    const char *root=HJGameBundleRoot();
    self.bundleRoot=root && *root?[NSURL fileURLWithPath:[NSString stringWithUTF8String:root] isDirectory:YES]:nil;
    self.epoch++;self.active=YES;
}
- (BOOL)invoke:(NSString *)method arguments:(NSArray *)arguments {
    mainThread();if(!self.active || ![NSJSONSerialization isValidJSONObject:arguments])return NO;
    auto *engine=se::ScriptEngine::getInstance();if(!engine || !engine->isValid())return NO;
    se::AutoHandleScope scope;auto *global=engine->getGlobalObject();se::Value function;
    if(!global || !global->getProperty(method.UTF8String,&function) || !function.isObject() || !function.toObject()->isFunction())return NO;
    NSData *json=[NSJSONSerialization dataWithJSONObject:arguments options:0 error:nil];
    se::Value object,parse,array;if(!global->getProperty("JSON",&object) || !object.isObject() || !object.toObject()->getProperty("parse",&parse) || !parse.isObject())return NO;
    if(!parse.toObject()->call({se::Value(std::string([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String))},object.toObject(),&array) || !array.isObject())return NO;
    se::ValueArray values;for(uint32_t i=0;i<arguments.count;i++){se::Value value;array.toObject()->getArrayElement(i,&value);values.push_back(value);}
    return function.toObject()->call(values,global,nullptr);
}
- (void)closeSockets:(NSInteger)code {
    mainThread();for(NSURLSessionWebSocketTask *task in self.sockets.allValues)[task cancelWithCloseCode:(NSURLSessionWebSocketCloseCode)code reason:nil];
    [self.sockets removeAllObjects];[self.socketIDs removeAllObjects];
}
- (void)cleanup {
    mainThread();self.active=NO;self.epoch++;[self closeSockets:3000];[self releaseSounds];self.bundleRoot=nil;
}
- (void)audioInterrupted:(NSNotification *)note {
    BOOL interrupted=[note.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue]==AVAudioSessionInterruptionTypeBegan;
    dispatch_async(dispatch_get_main_queue(),^{self.interrupted=interrupted;[self stopSounds];});
}
- (void)prepareSounds {
    mainThread();self.soundGeneration++;self.soundStatus=0;
    NSURL *root=self.bundleRoot;NSUInteger epoch=self.epoch;
    dispatch_async(self.soundQueue,^{@autoreleasepool {
        for(NSArray *pool in self.soundPools)for(AVAudioPlayer *player in pool)[player stop];
        self.soundPools=@[];NSMutableArray *pools=[NSMutableArray new];BOOL failed=!root;
        for(NSString *name in @[@"cue",@"ball",@"rail",@"pocket"]) {
            NSMutableArray *pool=[NSMutableArray new];NSURL *url=[root URLByAppendingPathComponent:[NSString stringWithFormat:@"sound/%@.wav",name]];
            for(NSUInteger voice=0;voice<2;voice++) {
                AVAudioPlayer *player=url?[[AVAudioPlayer alloc] initWithContentsOfURL:url error:nil]:nil;
                if(player && [player prepareToPlay])[pool addObject:player];else failed=YES;
            }[pools addObject:[pool copy]];
        }
        self.soundPools=[pools copy];dispatch_async(dispatch_get_main_queue(),^{if(self.active && self.epoch==epoch)self.soundStatus=failed?-1:1;});
    }});
}
- (void)stopSounds {
    mainThread();self.soundGeneration++;
    dispatch_async(self.soundQueue,^{for(NSArray *pool in self.soundPools)for(AVAudioPlayer *player in pool){[player pause];player.currentTime=0;}});
}
- (void)releaseSounds {
    mainThread();self.soundGeneration++;self.soundStatus=0;
    dispatch_async(self.soundQueue,^{for(NSArray *pool in self.soundPools)for(AVAudioPlayer *player in pool)[player stop];self.soundPools=@[];});
}
- (void)playSound:(NSInteger)kind volume:(double)volume {
    mainThread();if(!self.active || !HJGameAudioPermitted() || self.interrupted || self.soundStatus!=1 || kind<1 || kind>4 || !isfinite(volume))return;
    NSUInteger generation=self.soundGeneration,epoch=self.epoch;float gain=MIN(.25,MAX(0,volume));
    NSTimeInterval requested=NSProcessInfo.processInfo.systemUptime;
    dispatch_async(self.soundQueue,^{
        if(self.soundGeneration!=generation || !HJGameAudioPermitted() || NSProcessInfo.processInfo.systemUptime-requested>.05 || self.soundPools.count<kind)return;
        for(AVAudioPlayer *player in self.soundPools[kind-1]) {
            if(player.playing)continue;player.currentTime=0;player.volume=gain;
            if(self.soundGeneration!=generation || !HJGameAudioPermitted() || NSProcessInfo.processInfo.systemUptime-requested>.05)return;
            BOOL started=[player play];
            if(self.soundGeneration!=generation || !HJGameAudioPermitted()){[player pause];player.currentTime=0;return;}
            if(!started)dispatch_async(dispatch_get_main_queue(),^{if(self.active && self.epoch==epoch && self.soundGeneration==generation)self.soundStatus=-1;});
            return; // Drop excess contacts; never delay a shot to replay stale audio.
        }
    });
}
- (void)socketEvent:(NSNumber *)sid type:(NSString *)type data:(id)data {
    if(self.sockets[sid])[self invoke:@"billiardsSDKSocketEvent" arguments:@[sid,type,data?:@{}]];
}
- (void)receive:(NSURLSessionWebSocketTask *)task sid:(NSNumber *)sid epoch:(NSUInteger)epoch {
    __weak __typeof__(self) weakSelf=self;
    [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message,NSError *error){dispatch_async(dispatch_get_main_queue(),^{
        __typeof__(self) self=weakSelf;if(!self || !self.active || self.epoch!=epoch || self.sockets[sid]!=task)return;
        if(error || message.type!=NSURLSessionWebSocketMessageTypeString){[self socketEvent:sid type:@"error" data:@{}];return;}
        [self socketEvent:sid type:@"message" data:message.string];[self receive:task sid:sid epoch:epoch];
    });}];
}
- (void)openSocket:(NSNumber *)sid url:(NSString *)url {
    mainThread();NSURLComponents *c=[NSURLComponents componentsWithString:url];NSUInteger epoch=self.epoch;
    BOOL local=[@[@"localhost",@"127.0.0.1",@"::1"] containsObject:c.host];
    if(!self.active || self.sockets[sid] || sid.integerValue<=0 || !c.host.length || ![c.path isEqual:@"/v2/ws"] || c.user || c.password || c.query || c.fragment || !([c.scheme isEqual:@"wss"] || (local && [c.scheme isEqual:@"ws"]))) {
        dispatch_async(dispatch_get_main_queue(),^{if(self.active && self.epoch==epoch)[self invoke:@"billiardsSDKSocketEvent" arguments:@[sid,@"error",@{}]];});return;
    }
    NSURLSessionWebSocketTask *task=[self.urlSession webSocketTaskWithURL:c.URL];task.maximumMessageSize=25*1024*1024;
    self.sockets[sid]=task;self.socketIDs[@(task.taskIdentifier)]=sid;[task resume];[self receive:task sid:sid epoch:epoch];
}
- (void)URLSession:(NSURLSession *)session webSocketTask:(NSURLSessionWebSocketTask *)task didOpenWithProtocol:(NSString *)protocol {
    NSNumber *sid=self.socketIDs[@(task.taskIdentifier)];if(sid && self.sockets[sid]==task)[self socketEvent:sid type:@"open" data:@{}];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
    completionHandler(nil); // A room-scoped token must never reach a redirected origin.
}
- (void)URLSession:(NSURLSession *)session webSocketTask:(NSURLSessionWebSocketTask *)task didCloseWithCode:(NSURLSessionWebSocketCloseCode)code reason:(NSData *)reason {
    NSNumber *sid=self.socketIDs[@(task.taskIdentifier)];if(sid && self.sockets[sid]==task){[self socketEvent:sid type:@"close" data:@{@"code":@(code)}];[self.sockets removeObjectForKey:sid];[self.socketIDs removeObjectForKey:@(task.taskIdentifier)];}
}
@end

namespace {
bool nativeHost(se::State &state) {
    const auto &args=state.args();if(args.empty() || !args[0].isString() || !NSThread.isMainThread)return false;
    HJBilliardsNative *owner=HJBilliardsNative.shared;if(!owner.active)return false;
    const auto method=args[0].toString();
    auto text=[&](size_t i)->NSString *{return i<args.size() && args[i].isString()?[NSString stringWithUTF8String:args[i].toString().c_str()]:@"";};
    if(method=="prepareSound")[owner prepareSounds];
    else if(method=="releaseSound")[owner releaseSounds];
    else if(method=="soundAllowed")state.rval().setBoolean(HJGameAudioPermitted() && !owner.interrupted);
    else if(method=="soundStatus")state.rval().setInt32((int)owner.soundStatus);
    else if(method=="stopSounds")[owner stopSounds];
    else if(method=="playSound" && args.size()==3 && args[1].isNumber() && args[2].isNumber())[owner playSound:args[1].toInt32() volume:args[2].toDouble()];
    else if(method=="exit")[owner closeSockets:3001];
    else if(method=="socketOpen" && args.size()==3 && args[1].isNumber() && args[2].isString())[owner openSocket:@(args[1].toInt32()) url:text(2)];
    else if(method=="socketSend" && args.size()==3 && args[1].isNumber() && args[2].isString()) {
        NSNumber *sid=@(args[1].toInt32());NSURLSessionWebSocketTask *task=owner.sockets[sid];NSUInteger epoch=owner.epoch;
        [task sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:text(2)] completionHandler:^(NSError *error){if(error)dispatch_async(dispatch_get_main_queue(),^{if(owner.active && owner.epoch==epoch && owner.sockets[sid]==task)[owner socketEvent:sid type:@"error" data:@{}];});}];
    } else if(method=="socketClose" && args.size()>=3 && args[1].isNumber() && args[2].isNumber()) {
        NSNumber *sid=@(args[1].toInt32());NSURLSessionWebSocketTask *task=owner.sockets[sid];
        if(task){[task cancelWithCloseCode:(NSURLSessionWebSocketCloseCode)args[2].toInt32() reason:nil];[owner.socketIDs removeObjectForKey:@(task.taskIdentifier)];[owner.sockets removeObjectForKey:sid];}
    }else return false;
    return true;
}
SE_BIND_FUNC(nativeHost)
}
bool HJBilliardsBindPractice(se::Object *global);
static bool bindBilliards(se::Object *global) {
    mainThread();[HJBilliardsNative.shared bind];
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([]{[HJBilliardsNative.shared cleanup];});
    return HJBilliardsBindPractice(global) && global->defineFunction("billiardsHost",_SE(nativeHost)) && se::ScriptEngine::getInstance()->evalString(billiardsBootstrap);
}
__attribute__((constructor)) static void installBilliardsBindings() {
    HJGameInstallBilliardsBindings(bindBilliards);
}
@implementation HJBilliardsCapability
@end
