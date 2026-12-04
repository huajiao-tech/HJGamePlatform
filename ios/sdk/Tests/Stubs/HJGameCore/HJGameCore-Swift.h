// Core delivery is exercised by the real Swift test suite; facade tests control this boundary.
#import <UIKit/UIKit.h>
typedef NS_ENUM(NSInteger, HJContentState) {
    HJContentStateChecking,HJContentStateDownloading,HJContentStateVerifying,HJContentStateInstalling,
    HJContentStateLaunching,HJContentStateReady,HJContentStateRetryableError,HJContentStateTerminalError
};
@protocol HJSessionListener <NSObject>
- (void)gameFailed:(NSError *)error;
@end
@interface HJResolvedContent : NSObject
- (instancetype)initWithResourceURL:(NSURL *)url size:(int64_t)size sha256:(NSString *)sha256 platform:(NSString *)platform error:(NSError **)error;
- (instancetype)initWithCatalogURL:(NSURL *)url catalogChannel:(NSString *)channel error:(NSError **)error;
@end
@interface HJGameRequest : NSObject
- (instancetype)initWithGameID:(NSString *)game launchID:(NSString *)launch contentSource:(HJResolvedContent *)source error:(NSError **)error;
@end
@interface HJGameSession : NSObject
@property(nonatomic,strong) UIView *view;
- (BOOL)observeStartupEventsDrained:(void (^)(void))observer error:(NSError **)error;
- (void)setLoadingSafeInsets:(UIEdgeInsets)insets;
- (void)setRuntimeInfoVisible:(BOOL)visible environment:(NSString *)environment;
- (BOOL)configurePlatform:(NSString *)json error:(NSError **)error;
- (BOOL)sendPlatformEvent:(NSString *)event payloadJSON:(NSString *)json error:(NSError **)error;
- (BOOL)loadAndReturnError:(NSError **)error;
- (BOOL)pauseAndReturnError:(NSError **)error;
- (BOOL)resumeAndReturnError:(NSError **)error;
- (BOOL)destroyWithCompletion:(void (^)(void))completion error:(NSError **)error;
@end
@interface HJGameSDK : NSObject
@property(class,nonatomic,readonly) NSString *sdkVersion;
+ (BOOL)ensureInitializedAndReturnError:(NSError **)error;
+ (HJGameSession *)createSessionWithRequest:(HJGameRequest *)request listener:(id<HJSessionListener>)listener error:(NSError **)error;
@end
