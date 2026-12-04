#import <UIKit/UIKit.h>
#import <AVFAudio/AVFAudio.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <HJGameCore/HJGameCore-Swift.h>
#import "platform/ios/View.h"
#include "platform/ios/IOSPlatform.h"
#include "platform/interfaces/modules/ISystemWindowManager.h"
#include "engine/Engine.h"
#include "application/ApplicationManager.h"
#include "CoreBridge.h"
#include <atomic>
#include "CocosAudioPolicy.h"
#include <dlfcn.h>

@interface HJGameNativeRuntime : NSObject <HJRuntimePort,HJRuntimeFactory>
@property(nonatomic,strong) id<HJRuntimeListener> listener;
@property(nonatomic,copy) NSDictionary *context;
@property(nonatomic) BOOL started,closing,released,paused,loadSent,ready,failed,resetRequested;
@property(nonatomic) uint64_t epoch;
@property(nonatomic) CFTimeInterval remaining,lastTick;
@property(nonatomic) BOOL wasVisible,visibilityDirty;
@property(nonatomic) CGSize viewport;
@end
@interface HJGameFrameDriver : NSObject
- (void)tick:(CADisplayLink *)link;
@end

static HJGameNativeRuntime *active;
static View *metalView;
static CADisplayLink *displayLink;
static HJGameFrameDriver *driver;
static BOOL booted,quarantined,renderAllowed,applicationInactive;
static std::atomic<bool> audioAllowed{false};
static std::atomic<bool> cocosAudioInterrupted{false};
static std::atomic<uint64_t> cocosAudioInterruptionGeneration{0};
static uint64_t latestEpoch;
static NSString *launcherRoot;
static void requireMain() { NSCAssert(NSThread.isMainThread,@"HJGame Runtime requires main"); }
static NSError *runtimeError(NSString *message,BOOL retry) {
    return [NSError errorWithDomain:@"HJGameSDK" code:21 userInfo:@{NSLocalizedDescriptionKey:message,@"codeName":@"RUNTIME_START",@"retryable":@(retry)}];
}
extern "C" UIView *HJGameWindow() { return metalView; }
extern "C" void HJGameSetFPS(int fps) { displayLink.preferredFramesPerSecond=MAX(1,MIN(120,fps)); }
extern "C" int HJGameGetFPS() { return (int)displayLink.preferredFramesPerSecond ?: 60; }
extern "C" bool HJGameRenderPermitted() { return renderAllowed; }
extern "C" bool HJGameAudioPermitted() { return audioAllowed.load(); }
extern "C" bool HJGameCocosAudioPermitted() { return audioAllowed.load() && !cocosAudioInterrupted.load(); }
// AVAudioSession notifications need not arrive on the Runtime owner thread.
extern "C" void HJGameCocosAudioInterruption(bool interrupted) {
    if (interrupted) hjgame::audio::invalidate();
    cocosAudioInterrupted.store(interrupted);
    const auto generation = ++cocosAudioInterruptionGeneration;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (generation != cocosAudioInterruptionGeneration.load()) return;
        hjgame::audio::refresh();
    });
}
extern "C" const char *HJGameLauncherRoot() { return launcherRoot.UTF8String; }

// This observer outlives every Cocos Engine and receives interruption end even
// when the interrupted game exits. It never changes host AVAudioSession state.
@interface HJGameCocosInterruptionOwner : NSObject
+ (void)install;
- (void)interruption:(NSNotification *)notification;
@end
@implementation HJGameCocosInterruptionOwner
+ (void)install {
    static HJGameCocosInterruptionOwner *owner;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        owner = [HJGameCocosInterruptionOwner new];
        [NSNotificationCenter.defaultCenter addObserver:owner selector:@selector(interruption:)
            name:AVAudioSessionInterruptionNotification object:nil];
    });
}
- (void)interruption:(NSNotification *)notification {
    NSNumber *type = notification.userInfo[AVAudioSessionInterruptionTypeKey];
    if (![type isKindOfClass:NSNumber.class]) return;
    if (type.unsignedIntegerValue == AVAudioSessionInterruptionTypeBegan) HJGameCocosAudioInterruption(true);
    else if (type.unsignedIntegerValue == AVAudioSessionInterruptionTypeEnded) HJGameCocosAudioInterruption(false);
}
@end

// Retain fixed SDK libraries for the process; CoreBridge rebinds both in every VM.
static BOOL loadFixedBindings() {
    static BOOL loaded; static dispatch_once_t once;
    dispatch_once(&once, ^{
        loaded=YES;
        for(NSString *name in @[@"HJBilliardsCapability", @"HJGomokuCapability"]){
            NSString *path=[NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:[NSString stringWithFormat:@"%@.framework/%@",name,name]];
            if(!dlopen(path.fileSystemRepresentation,RTLD_NOW|RTLD_LOCAL))loaded=NO;
        }
    });
    return loaded;
}

@implementation HJGameNativeRuntime
+ (id<HJRuntimePort>)makeRuntimeAndReturnError:(NSError **)error {
    requireMain();
    if(active || quarantined) { if(error)*error=runtimeError(@"Native Runtime is busy or quarantined",NO);return nil; }
    if(!loadFixedBindings()){if(error)*error=runtimeError(@"Fixed Native SDK libraries are missing",NO);return nil;}
    return [self new];
}
- (UIView *)view {
    requireMain();
    if(!metalView){metalView=[[View alloc] initWithFrame:CGRectMake(0,0,1,1)];metalView.multipleTouchEnabled=YES;}
    return metalView;
}
- (BOOL)start:(NSString *)context listener:(id<HJRuntimeListener>)listener error:(NSError **)error {
    requireMain(); self.listener=listener;
    if(self.started || self.closing || active || quarantined){if(error)*error=runtimeError(@"Native Runtime cannot start",NO);return NO;}
    NSDictionary *value=[NSJSONSerialization JSONObjectWithData:[context dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    NSURL *root=[[NSBundle bundleForClass:self.class].resourceURL URLByAppendingPathComponent:@"HJGameLauncher.bundle"];
    if(![value isKindOfClass:NSDictionary.class] || ![[NSFileManager defaultManager] fileExistsAtPath:[root URLByAppendingPathComponent:@"main.js"].path]){
        if(error)*error=runtimeError(@"Fixed Launcher resources are missing",NO);return NO;
    }
    if(launcherRoot && ![launcherRoot isEqual:root.path]){if(error)*error=runtimeError(@"Fixed Launcher root changed",NO);return NO;}
    [HJGameCocosInterruptionOwner install];
    launcherRoot=root.path; self.context=value; self.started=YES;self.remaining=15;self.visibilityDirty=YES;active=self;
    if(!driver)driver=[HJGameFrameDriver new];
    if(!displayLink){displayLink=[CADisplayLink displayLinkWithTarget:driver selector:@selector(tick:)];displayLink.preferredFramesPerSecond=60;[displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];}
    displayLink.paused=NO;
    if(booted) {
        try {hjgame::configure(context.UTF8String);}catch(...){[self fail:runtimeError(@"Capability context could not bind",NO)];}
        if(latestEpoch)[self launcherReady:latestEpoch];
    }
    return YES;
}
- (BOOL)visible {
    if(self.paused || self.closing || self.failed || applicationInactive || UIApplication.sharedApplication.applicationState!=UIApplicationStateActive || !metalView.window || metalView.bounds.size.width<=0 || metalView.bounds.size.height<=0)return NO;
    for(UIView *view=metalView;view;view=view.superview)if(view.hidden || view.alpha<=0)return NO;
    return YES;
}
- (NSString *)identified:(NSDictionary *)event {
    NSMutableDictionary *value=[event mutableCopy];value[@"protocolVersion"]=@1;
    for(NSString *key in @[@"gameId",@"sessionId",@"seq"])value[key]=self.context[key];
    return [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:value options:0 error:nil] encoding:NSUTF8StringEncoding];
}
- (void)dispatch:(NSDictionary *)event {
    if(!self.loadSent || self.released)return;
    try{hjgame::dispatch([self identified:event].UTF8String);}catch(...){[self fail:runtimeError(@"Launcher command failed",YES)];}
}
- (void)setPaused:(BOOL)paused {
    requireMain();if(self.closing || self.paused==paused)return;_paused=paused;
    self.visibilityDirty=YES;self.lastTick=0;[self syncVisibility];
}
- (void)syncVisibility {
    BOOL visible=[self visible];renderAllowed=visible;if(!visible)hjgame::audio::invalidate();audioAllowed.store(visible);metalView.userInteractionEnabled=visible;
    hjgame::audio::refresh();
    if(self.visibilityDirty || self.wasVisible!=visible) {
        self.visibilityDirty=NO;self.wasVisible=visible;
        [self dispatch:@{@"type":visible?@"resume":@"pause"}];
    }
}
- (void)syncViewport {
    CGSize size=metalView.bounds.size;
    if(!self.ready || size.width<=0 || size.height<=0 || CGSizeEqualToSize(self.viewport,size))return;
    self.viewport=size;[self dispatch:@{@"type":@"viewport",@"width":@(size.width),@"height":@(size.height)}];
}
- (BOOL)sendEvent:(NSString *)json error:(NSError **)error {
    requireMain();
    NSDictionary *value=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if(self.closing || !self.loadSent || ![value isKindOfClass:NSDictionary.class]){if(error)*error=runtimeError(@"Runtime is not accepting events",NO);return NO;}
    [self dispatch:value];return !self.failed;
}
- (void)fail:(NSError *)error {
    if(self.failed || self.closing || self.released)return;self.failed=YES;renderAllowed=NO;hjgame::audio::invalidate();audioAllowed.store(false);cc::AudioEngine::setEnabled(false);metalView.userInteractionEnabled=NO;
    [self.listener runtimeFailed:error];
}
- (void)launcherReady:(uint64_t)epoch {
    if(self.closing) {
        if(!self.resetRequested || epoch<=self.epoch || epoch<=latestEpoch)return;
        latestEpoch=epoch;[self finishRelease];return;
    }
    if(epoch<1 || epoch<latestEpoch || self.loadSent)return;
    self.epoch=epoch;latestEpoch=epoch;self.loadSent=YES;
    NSData *bytes=[NSJSONSerialization dataWithJSONObject:@{@"type":@"load",@"context":self.context} options:0 error:nil];
    try {
        NSData *context=[NSJSONSerialization dataWithJSONObject:self.context options:0 error:nil];
        hjgame::configure([[NSString alloc] initWithData:context encoding:NSUTF8StringEncoding].UTF8String);
        hjgame::dispatch([[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding].UTF8String);
        if(self.paused)[self dispatch:@{@"type":@"pause"}];
    }catch(...){[self fail:runtimeError(@"Dynamic Launcher could not load game",YES)];}
}
- (void)receive:(NSString *)type json:(NSString *)json {
    if(self.released || json.length>65536)return;
    NSDictionary *value=[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if(![value isKindOfClass:NSDictionary.class] || ![value[@"protocolVersion"] isEqual:@1])return;
    uint64_t epoch=[value[@"runtimeEpoch"] unsignedLongLongValue];
    if([type isEqual:@"launcherReady"]){[self launcherReady:epoch];return;}
    if(!self.epoch || epoch!=self.epoch)return;
    for(NSString *key in @[@"gameId",@"sessionId",@"seq"])if(![value[key] isEqual:self.context[key]])return;
    if(self.closing){if([type isEqual:@"released"])[self reset];return;}
    if(self.failed)return;
    if([type isEqual:@"ready"] && !self.ready){self.ready=YES;[self syncViewport];self.visibilityDirty=YES;[self syncVisibility];[self.listener runtimeReady];}
    else if([type isEqual:@"event"] && [value[@"payload"] isKindOfClass:NSDictionary.class]){
        NSData *data=[NSJSONSerialization dataWithJSONObject:value[@"payload"] options:0 error:nil];
        [self.listener runtimeEvent:[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]];
    }else if([type isEqual:@"error"])[self fail:runtimeError(@"Dynamic game failed to start",YES)];
}
- (void)reset {
    if(self.resetRequested)return;self.resetRequested=YES;
    if(!booted){[self finishRelease];return;}
    try {
        hjgame::configure("{\"capabilities\":[]}");
        CC_CURRENT_ENGINE()->restart();
    }catch(...){quarantined=YES;}
}
- (void)releaseRuntime {
    requireMain();if(self.closing || self.released)return;self.closing=YES;renderAllowed=NO;hjgame::audio::invalidate();audioAllowed.store(false);cc::AudioEngine::setEnabled(false);metalView.userInteractionEnabled=NO;
    if(!self.started){[self finishRelease];return;}
    if(quarantined)return;
    if(!self.loadSent || self.failed)[self reset];
    else [self dispatch:@{@"type":@"destroy",@"reason":@"host-exit"}];
    __weak HJGameNativeRuntime *weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        HJGameNativeRuntime *owner=weakSelf;
        if(owner && owner==active && !owner.released)[owner.listener runtimeFailed:[NSError errorWithDomain:@"HJGameSDK" code:22 userInfo:@{NSLocalizedDescriptionKey:@"Runtime release is incomplete",@"codeName":@"RUNTIME_TIMEOUT",@"retryable":@NO}]];
    });
}
- (void)finishRelease {
    if(self.released)return;self.released=YES;renderAllowed=NO;hjgame::audio::invalidate();audioAllowed.store(false);cc::AudioEngine::setEnabled(false);[metalView removeFromSuperview];displayLink.paused=YES;
    if(active==self)active=nil;
    id<HJRuntimeListener> listener=self.listener;self.listener=nil;self.context=nil;[listener runtimeReleased];
}
@end

@implementation HJGameFrameDriver
- (instancetype)init {
    if((self=[super init])) {
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(inactive:) name:UIApplicationWillResignActiveNotification object:nil];
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(activated:) name:UIApplicationDidBecomeActiveNotification object:nil];
    }return self;
}
- (void)inactive:(NSNotification *)note { applicationInactive=YES;active.lastTick=0;active.visibilityDirty=YES;[active syncVisibility]; }
- (void)activated:(NSNotification *)note { applicationInactive=NO;active.lastTick=0;active.visibilityDirty=YES;[active syncVisibility]; }
- (void)tick:(CADisplayLink *)link {
    HJGameNativeRuntime *owner=active;if(!owner)return;
    BOOL previouslyVisible=owner.wasVisible;[owner syncVisibility];BOOL visible=owner.wasVisible;
    CGFloat scale=metalView.window.screen.scale ?: UIScreen.mainScreen.scale;
    CGSize size=CGSizeMake(MAX(1,round(metalView.bounds.size.width*scale)),MAX(1,round(metalView.bounds.size.height*scale)));
    CAMetalLayer *layer=(CAMetalLayer *)metalView.layer;
    if(!CGSizeEqualToSize(layer.drawableSize,size) || metalView.contentScaleFactor!=scale){
        metalView.contentScaleFactor=scale;layer.drawableSize=size;
        if(booted){cc::WindowEvent event;event.windowId=1;event.type=cc::WindowEvent::Type::RESIZED;event.width=size.width;event.height=size.height;cc::events::WindowEvent::broadcast(event);}
    }
    [owner syncViewport];
    try {
        if(!booted && visible){
            NSData *data=[NSJSONSerialization dataWithJSONObject:owner.context options:0 error:nil];
            hjgame::configure([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
            auto *platform=cc::BasePlatform::getPlatform();platform->init();
            cc::ISystemWindowInfo info;info.externalHandle=(__bridge void *)metalView;platform->getInterface<cc::ISystemWindowManager>()->createWindow(info);
            booted=YES;
            if(platform->loop()!=0){[owner fail:runtimeError(@"Cocos initialization failed",NO)];return;}
        }
        if(booted && (UIApplication.sharedApplication.applicationState==UIApplicationStateActive || owner.closing)){
            static_cast<cc::IOSPlatform *>(cc::BasePlatform::getPlatform())->runTask();
        }
    }catch(...){quarantined=YES;[owner fail:runtimeError(@"Native Runtime failed; restart is required",NO)];}
    CFTimeInterval now=CACurrentMediaTime(),elapsed=owner.lastTick>0?MAX(0,now-owner.lastTick):0;owner.lastTick=now;
    if(owner==active && !owner.ready && visible && previouslyVisible){owner.remaining-=elapsed;if(owner.remaining<=0)[owner fail:[NSError errorWithDomain:@"HJGameSDK" code:22 userInfo:@{NSLocalizedDescriptionKey:@"Launcher ready timed out",@"codeName":@"RUNTIME_TIMEOUT",@"retryable":@YES}]];}
}
@end

extern "C" void HJGameNativeEvent(const char *type,const char *json) {
    requireMain();HJGameNativeRuntime *owner=active;
    NSString *kind=[NSString stringWithUTF8String:type],*payload=[NSString stringWithUTF8String:json];
    // Defer host callbacks out of the V8 call stack, pinning the current owner.
    dispatch_async(dispatch_get_main_queue(),^{if(owner==active)[owner receive:kind json:payload];});
}
