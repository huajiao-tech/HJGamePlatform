#pragma once
#include "bindings/jswrapper/SeApi.h"
bool registerIOSHost(se::Object *global);

#ifdef __OBJC__
#import <UIKit/UIKit.h>
// One process-owned Cocos scene for the standalone demo, not a reusable SDK session.
@interface BilliardsDemoHost : NSObject
@property(nonatomic, weak) UIViewController *controller;
@property(nonatomic) BOOL active;
@property(nonatomic, readonly) BOOL sceneReady;
+ (instancetype)shared;
- (void)stopSounds;
@end
#endif
