// SPDX-FileCopyrightText: 2026 Game Platform contributors

#include "Game.h"
#include "CoreBridge.h"
#include "bindings/jswrapper/SeApi.h"
#include "base/Log.h"

Game::Game() = default;
int Game::init() {
    CC_LOG_DEBUG("HJGame fixed Launcher initialization begins");
    _windowInfo.title = "HJGame Runtime";
    _debuggerInfo.enabled = false;
    se::ScriptEngine::getInstance()->addRegisterCallback(hjgame::registerCore);
    const int result = BaseGame::init();
    CC_LOG_DEBUG("HJGame fixed Launcher initialization returned %d", result);
    return result;
}
void Game::onPause() { BaseGame::onPause(); }
void Game::onResume() { BaseGame::onResume(); }
void Game::onClose() { BaseGame::onClose(); }
CC_REGISTER_APPLICATION(Game);
