#import "HJGomokuCapability.h"
#import <AVFoundation/AVFoundation.h>
#include "CoreBridge.h"
#include "bindings/jswrapper/SeApi.h"
#include <cmath>

// Short sound effects; networking belongs to the Cocos Runtime. This capability it shares Core’s VM and never owns host audio routing.
static void mainThread() { NSCAssert(NSThread.isMainThread,@"Gomoku capability requires main"); }
@interface HJGomokuNative : NSObject
@property(nonatomic,strong) dispatch_queue_t soundQueue;
@property(nonatomic,copy) NSArray<NSArray<AVAudioPlayer *> *> *soundPools;
@property(atomic) NSUInteger soundGeneration;
@property(nonatomic) NSUInteger epoch;
@property(nonatomic) NSInteger soundStatus;
@property(nonatomic) BOOL active,interrupted;
@property(nonatomic,strong) NSURL *bundleRoot;
+ (instancetype)shared;
@end

@implementation HJGomokuNative
+ (instancetype)shared { static id value;static dispatch_once_t once;dispatch_once(&once,^{value=[self new];});return value; }
- (instancetype)init {
    if((self=[super init])) {
        _soundPools=@[];
        _soundQueue=dispatch_queue_create("dev.gameplatform.gomoku.sound",DISPATCH_QUEUE_SERIAL);
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(audioInterrupted:) name:AVAudioSessionInterruptionNotification object:nil];
    }return self;
}
- (void)bind {
    mainThread();NSCAssert(!self.active,@"Previous Native capability did not release");
    const char *root=HJGameBundleRoot();
    self.bundleRoot=root && *root?[NSURL fileURLWithPath:[NSString stringWithUTF8String:root] isDirectory:YES]:nil;
    self.epoch++;self.active=YES;
}
- (void)cleanup {
    mainThread();self.active=NO;self.epoch++;[self releaseSounds];self.bundleRoot=nil;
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
        for(NSString *name in @[@"SFX001",@"SFX002",@"SFX003",@"SFX004",@"SFX005",@"SFX006",@"SFX007",@"SFX008",@"SFX009",@"SFX010"]) {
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
    mainThread();if(!self.active || !HJGameAudioPermitted() || self.interrupted || self.soundStatus!=1 || kind<1 || kind>10 || !isfinite(volume))return;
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

@end

namespace {
bool nativeHost(se::State &state) {
    const auto &args=state.args();if(args.empty() || !args[0].isString() || !NSThread.isMainThread)return false;
    HJGomokuNative *owner=HJGomokuNative.shared;if(!owner.active)return false;
    const auto method=args[0].toString();
    if(method=="prepareSound")[owner prepareSounds];
    else if(method=="releaseSound")[owner releaseSounds];
    else if(method=="soundAllowed")state.rval().setBoolean(HJGameAudioPermitted() && !owner.interrupted);
    else if(method=="soundStatus")state.rval().setInt32((int)owner.soundStatus);
    else if(method=="stopSounds")[owner stopSounds];
    else if(method=="playSound" && args.size()==3 && args[1].isNumber() && args[2].isNumber())[owner playSound:args[1].toInt32() volume:args[2].toDouble()];
    else return false;
    return true;
}
SE_BIND_FUNC(nativeHost)
}
static bool bindGomoku(se::Object *global) {
    mainThread();[HJGomokuNative.shared bind];
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([]{[HJGomokuNative.shared cleanup];});
    return global->defineFunction("gomokuHost",_SE(nativeHost));
}
__attribute__((constructor)) static void installGomokuBindings() {
    HJGameInstallGomokuBindings(bindGomoku);
}
@implementation HJGomokuCapability
@end
