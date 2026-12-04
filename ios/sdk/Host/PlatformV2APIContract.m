@import GamePlatformV2;
// Compiled against the packaged public module without any host SDK headers or test doubles.
void GPCompileAPI(id<GPGameListener> listener) {
    GamePlatformV2 *sdk=[GamePlatformV2 new];
    [sdk initSDK:[[GPInitParams alloc] initWithAppId:@"app" appKey:@"public" userId:@"用户" service:[[GPServiceConfig alloc] initWithBaseURL:@"https://platform.example"]] completion:^(NSInteger code,NSString *message){}];
    NSArray<GPGameInfo *> *games=[sdk getMGList];
    GPGameController *controller=[sdk loadMG:[[GPLoadParams alloc] initWithUserId:@"用户" roomId:@"房间" code:@"app-code" mgId:games.firstObject.mgId language:@"zh-CN"] listener:listener];
    UIView *view=[controller getGameView];(void)view;
    [controller updateCode:@"fresh-app-code"];
    [controller notifyStateChange:@"app_common_self_ready" dataJson:@"{\"isReady\":true}" completion:^(NSInteger code,NSString *message){}];
    [controller getGameState:@"mg_common_game_state"];[controller getPlayerState:@"用户" state:@"mg_common_player_in"];
    [controller pauseMG];[controller playMG];[controller destroyMG];[sdk uninitSDK];
}
