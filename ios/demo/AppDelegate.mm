#import "AppDelegate.h"
#import "IOSHost.h"
#import "platform/ios/AppDelegateBridge.h"
#import "platform/ios/View.h"
#include "platform/ios/IOSPlatform.h"

@interface BilliardsViewController : UIViewController
@end
@implementation BilliardsViewController
- (UIInterfaceOrientationMask)supportedInterfaceOrientations { return UIInterfaceOrientationMaskPortrait; }
- (BOOL)shouldAutorotate { return NO; }
- (BOOL)prefersStatusBarHidden { return NO; }
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CAMetalLayer *layer = (CAMetalLayer *)self.view.layer;
    const CGFloat scale = self.view.window.screen.scale ?: UIScreen.mainScreen.scale;
    CGSize pixels = CGSizeMake(self.view.bounds.size.width * scale, self.view.bounds.size.height * scale);
    if (!CGSizeEqualToSize(layer.drawableSize, pixels)) {
        self.view.contentScaleFactor = scale;
        layer.drawableSize = pixels;
        cc::WindowEvent event;
        event.windowId = 1; event.type = cc::WindowEvent::Type::RESIZED;
        event.width = pixels.width; event.height = pixels.height;
        cc::events::WindowEvent::broadcast(event);
    }
}
@end

@implementation AppDelegate {
    AppDelegateBridge *_bridge;
}
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    _bridge = [AppDelegateBridge new];
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    BilliardsViewController *controller = [BilliardsViewController new];
    controller.view = [[View alloc] initWithFrame:self.window.bounds];
    controller.view.multipleTouchEnabled = YES;
    controller.view.backgroundColor = [UIColor colorWithRed:.04 green:.08 blue:.13 alpha:1];
    self.window.rootViewController = controller;
    [BilliardsDemoHost shared].controller = controller;
    [self.window makeKeyAndVisible];
    [_bridge application:application didFinishLaunchingWithOptions:options];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (![BilliardsDemoHost shared].sceneReady) {
            NSLog(@"[BilliardsDemo] ENGINE_START_TIMEOUT");
            UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"游戏加载失败"
                message:@"Cocos 场景未就绪。请检查构建日志和资源是否完整，然后重新启动 Demo。"
                preferredStyle:UIAlertControllerStyleAlert];
            [alert addAction:[UIAlertAction actionWithTitle:@"确定" style:UIAlertActionStyleDefault handler:nil]];
            [controller presentViewController:alert animated:YES completion:nil];
        }
    });
    return YES;
}
- (void)applicationWillResignActive:(UIApplication *)application {
    [BilliardsDemoHost shared].active = NO;
    [[BilliardsDemoHost shared] stopSounds];
    [_bridge applicationWillResignActive:application];
}
- (void)applicationDidBecomeActive:(UIApplication *)application {
    [BilliardsDemoHost shared].active = YES;
    [_bridge applicationDidBecomeActive:application];
}
- (void)applicationDidReceiveMemoryWarning:(UIApplication *)application {
    [_bridge applicationDidReceiveMemoryWarning:application];
}
- (void)applicationWillTerminate:(UIApplication *)application {
    // This demo keeps one engine for the process lifetime. Never call requestExit/exit.
    [self applicationWillResignActive:application];
}
@end
