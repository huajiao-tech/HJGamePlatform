#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/// All public methods and callbacks run on the main thread. Platform errors
/// preserve server codes 2001–2018; the following errors originate in the SDK.
typedef NS_ENUM(NSInteger, GPClientError) {
    GPClientErrorSessionBusy = 2101,
    GPClientErrorInvalidState = 2102,
    GPClientErrorTransport = 2103,
    GPClientErrorRuntime = 2104,
};
typedef void (^GPCompletion)(NSInteger code, NSString *message);
typedef void (^GPLayoutCompletion)(NSString *resultJson);

__attribute__((visibility("default")))
@interface GPServiceConfig : NSObject
@property(nonatomic, copy, readonly) NSString *baseURL;
- (instancetype)initWithBaseURL:(NSString *)baseURL;
@end

__attribute__((visibility("default")))
@interface GPInitParams : NSObject
@property(nonatomic, readonly) BOOL showinfo;
@property(nonatomic, copy, readonly) NSString *appId;
@property(nonatomic, copy, readonly) NSString *appKey;
@property(nonatomic, strong, readonly) GPServiceConfig *service;
@property(nonatomic, copy, readonly) NSString *userId;
- (instancetype)initWithAppId:(NSString *)appId appKey:(NSString *)appKey
                 userId:(NSString *)userId service:(GPServiceConfig *)service;
- (instancetype)initWithAppId:(NSString *)appId appKey:(NSString *)appKey
                 userId:(NSString *)userId service:(GPServiceConfig *)service showinfo:(BOOL)showinfo;
@end

__attribute__((visibility("default")))
@interface GPLoadParams : NSObject
@property(nonatomic, copy, readonly) NSString *userId;
@property(nonatomic, copy, readonly) NSString *roomId;
@property(nonatomic, copy, readonly) NSString *code;
@property(nonatomic, readonly) int64_t mgId;
@property(nonatomic, copy, readonly) NSString *language;
- (instancetype)initWithUserId:(NSString *)userId roomId:(NSString *)roomId
                         code:(NSString *)code mgId:(int64_t)mgId language:(NSString *)language;
@end

__attribute__((visibility("default")))
@interface GPGameInfo : NSObject
@property(nonatomic, readonly) int64_t mgId;
@property(nonatomic, copy, readonly) NSString *name;
@end

@protocol GPGameListener <NSObject>
- (void)onGameStarted;
- (void)onExpireCode;
- (void)onGameDestroyed;
/// gp_loading forwards Core stage, completedBytes, totalBytes and retryable.
/// Resource ready is not game started; no credentials or download URLs are exposed.
- (void)onGameStateChange:(NSString *)state dataJson:(NSString *)json;
- (void)onPlayerStateChange:(NSString *)userId state:(NSString *)state dataJson:(NSString *)json;
- (void)onError:(NSInteger)code message:(NSString *)message;
@optional
- (void)onGameLoadingProgress:(NSInteger)progress;
- (void)onGameViewLayoutChanged:(NSString *)resultJson;
@end

__attribute__((visibility("default")))
@interface GPGameController : NSObject
- (UIView *)getGameView;
/// Replaces the controller-local configuration. Values are logical pt.
- (void)updateGameViewLayout:(NSString *)json completion:(nullable GPLayoutCompletion)completion;
- (NSString *)getGameViewLayout;
/// Reauthenticates the existing scope. No token is returned to the host.
- (void)updateCode:(NSString *)code;
/// Completion means delivery only. Authoritative state arrives on the listener.
- (void)notifyStateChange:(NSString *)state dataJson:(NSString *)json completion:(nullable GPCompletion)completion;
- (NSString *)getGameState:(NSString *)state;
- (NSString *)getPlayerState:(NSString *)userId state:(NSString *)state;
- (void)playMG;
- (void)pauseMG;
/// Cancels this controller, removes its view and revokes its platform session.
/// Does not close the room or synthesize a successful leave/result.
- (void)destroyMG;
@end

__attribute__((visibility("default")))
@interface GamePlatformV2 : NSObject
/// The host supplies one HTTPS service root; authorized resources come from that service.
- (void)initSDK:(GPInitParams *)params completion:(GPCompletion)completion;
- (NSArray<GPGameInfo *> *)getMGList;
- (GPGameController *)loadMG:(GPLoadParams *)params listener:(id<GPGameListener>)listener;
- (void)uninitSDK;
@end

NS_ASSUME_NONNULL_END
