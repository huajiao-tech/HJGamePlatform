/****************************************************************************
 Copyright (c) 2017-2018 Xiamen Yaji Software Co., Ltd.

 http://www.cocos.com

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated engine source code (the "Software"), a limited,
 worldwide, royalty-free, non-assignable, revocable and non-exclusive license
 to use Cocos Creator solely to develop games on your target platforms. You
 shall not use Cocos Creator software for developing other software or tools
 that's used for developing games. You are not granted to publish, distribute,
 sublicense, and/or sell copies of Cocos Creator.

 The software or tools in this License Agreement are licensed, not sold.
 Xiamen Yaji Software Co., Ltd. reserves all rights not expressly granted to
 you.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
 ****************************************************************************/

// SPDX-FileCopyrightText: 2017-2018 Xiamen Yaji Software Co., Ltd.
// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LicenseRef-Cocos-Creator-Native-Template AND LGPL-2.1-only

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
