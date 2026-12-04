#import "IOSHost.h"
#import <AVFoundation/AVFoundation.h>
#include <cmath>

@interface BilliardsDemoHost ()
- (void)ready;
- (BOOL)audioOK;
- (BOOL)audioAllowed;
- (void)play:(NSInteger)kind volume:(float)volume;
- (void)matchChanged:(NSString *)json;
- (void)exportReplay:(NSString *)json;
@end

@implementation BilliardsDemoHost {
    NSMutableArray<NSArray<AVAudioPlayer *> *> *_sounds;
    BOOL _audioOK;
    BOOL _sceneReady;
    BOOL _interrupted;
}
+ (instancetype)shared {
    static BilliardsDemoHost *host;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ host = [BilliardsDemoHost new]; });
    return host;
}
- (instancetype)init {
    if ((self = [super init])) {
        _active = YES;
        _audioOK = YES;
        _sounds = [NSMutableArray new];
        for (NSString *name in @[@"cue", @"ball", @"rail", @"pocket"]) {
            NSURL *url = [[NSBundle mainBundle] URLForResource:name withExtension:@"wav" subdirectory:@"audio"];
            NSMutableArray *voices = [NSMutableArray new];
            for (int i = 0; i < 2 && url; ++i) {
                NSError *error = nil;
                AVAudioPlayer *player = [[AVAudioPlayer alloc] initWithContentsOfURL:url error:&error];
                if (!player || ![player prepareToPlay]) { _audioOK = NO; break; }
                [voices addObject:player];
            }
            if (voices.count != 2) _audioOK = NO;
            [_sounds addObject:voices];
        }
        // The host owns AVAudioSession. Do not change category, route or activation.
        [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(interrupted:)
            name:AVAudioSessionInterruptionNotification object:nil];
    }
    return self;
}
- (void)interrupted:(NSNotification *)note {
    _interrupted = [note.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeBegan;
    [self stopSounds];
}
- (BOOL)sceneReady { return _sceneReady; }
- (void)ready {
    _sceneReady = YES;
    self.controller.view.accessibilityIdentifier = @"billiards-game";
    self.controller.view.isAccessibilityElement = YES;
    self.controller.view.accessibilityLabel = @"台球游戏";
    NSLog(@"[BilliardsDemo] SCENE_READY Metal / shared C++ core");
}
- (BOOL)audioOK { return _audioOK; }
- (BOOL)audioAllowed { return self.active && !_interrupted; }
- (void)play:(NSInteger)kind volume:(float)volume {
    if (![self audioAllowed] || !_audioOK || kind < 1 || kind > 4 || !std::isfinite(volume)) return;
    NSArray<AVAudioPlayer *> *voices = _sounds[kind - 1];
    AVAudioPlayer *voice = voices[0];
    for (AVAudioPlayer *candidate in voices) if (!candidate.playing) { voice = candidate; break; }
    [voice stop]; voice.currentTime = 0; voice.volume = fminf(.25f, fmaxf(0, volume));
    if (![voice play]) _audioOK = NO;
}
- (void)stopSounds {
    for (NSArray *voices in _sounds) for (AVAudioPlayer *voice in voices) {
        [voice stop]; voice.currentTime = 0;
    }
}
- (void)matchChanged:(NSString *)json {
    self.controller.view.accessibilityValue = json;
    NSLog(@"[BilliardsDemo] MATCH %@", json);
}
- (void)exportReplay:(NSString *)json {
    if (!self.active || !self.controller || self.controller.presentedViewController) return;
    NSURL *documents = [[[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask] firstObject];
    NSURL *file = [documents URLByAppendingPathComponent:@"billiards-replay.json"];
    NSError *error = nil;
    if (![json writeToURL:file atomically:YES encoding:NSUTF8StringEncoding error:&error]) {
        UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"回放保存失败" message:error.localizedDescription preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"确定" style:UIAlertActionStyleDefault handler:nil]];
        [self.controller presentViewController:alert animated:YES completion:nil];
        return;
    }
    UIActivityViewController *share = [[UIActivityViewController alloc] initWithActivityItems:@[file] applicationActivities:nil];
    share.popoverPresentationController.sourceView = self.controller.view;
    share.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(self.controller.view.bounds), CGRectGetMidY(self.controller.view.bounds), 1, 1);
    [self.controller presentViewController:share animated:YES completion:nil];
}
@end

namespace {
bool hostBridge(se::State &s) {
    const auto &args = s.args();
    if (![NSThread isMainThread] || args.empty() || !args[0].isString()) return false;
    auto *host = [BilliardsDemoHost shared];
    const std::string method = args[0].toString();
    if (method == "sceneReady") [host ready];
    else if (method == "soundAllowed") s.rval().setBoolean(host.audioAllowed);
    else if (method == "soundStatus") s.rval().setInt32(host.audioOK ? 1 : -1);
    else if (method == "stopSounds") [host stopSounds];
    else if (method == "playSound" && args.size() == 3 && args[1].isNumber() && args[2].isNumber())
        [host play:args[1].toInt32() volume:args[2].toFloat()];
    else if ((method == "matchChanged" || method == "replayExported") && args.size() == 2 && args[1].isString()) {
        NSString *json = [NSString stringWithUTF8String:args[1].toString().c_str()];
        if (method == "matchChanged") [host matchChanged:json];
        else [host exportReplay:json];
    } else return false;
    return true;
}
SE_BIND_FUNC(hostBridge)
}
bool registerIOSHost(se::Object *global) {
    global->defineFunction("billiardsHost", _SE(hostBridge));
    return true;
}
