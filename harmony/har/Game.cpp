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
#include "GameRuntime.h"
#include "bindings/jswrapper/SeApi.h"
#include "billiards/practice.h"
#include "billiards/match.h"
#include "billiards/prediction.hpp"
#include <chrono>
#include <cmath>
#if __has_include("NativeBilliardsDemo.h")
#include "NativeBilliardsDemo.h"
#endif
namespace {
bool practiceBridge(se::State& s) {
    const auto& args=s.args();
    if(args.empty() || !args[0].isNumber())return false;
    const int command=args[0].toInt32();
    const auto num=[&](size_t n) {return args.size()>n && args[n].isNumber()?args[n].toDouble():0.;};
    const auto array=[&](size_t index,double* out,uint32_t expected){
        if(args.size()<=index||!args[index].isObject()||!args[index].toObject()->isArray())return false;
        uint32_t count=0;if(!args[index].toObject()->getArrayLength(&count)||count!=expected)return false;
        for(uint32_t i=0;i<count;++i){se::Value value;if(!args[index].toObject()->getArrayElement(i,&value)||!value.isNumber()||!std::isfinite(value.toDouble()))return false;out[i]=value.toDouble();}
        return true;
    };
    if(command==0){practice_reset();s.rval().setInt32(1);}
    else if(command==34)s.rval().setString(practice_simulation_id());
    else if(command==35){
        double state[80],rules[7],shot[5];
        if(args.size()!=5||!array(1,state,80)||!array(2,rules,7)||!array(3,shot,5)||!args[4].isString())return false;
        s.rval().setDouble(prediction_start(state,80,rules,shot,args[4].toString().c_str()));
    }
    else if(command==36){
        if(num(1)<1||num(1)>4294967295.0||std::floor(num(1))!=num(1))return false;
        double rows[4+64*53];const int count=prediction_poll(static_cast<uint32_t>(num(1)),rows,4+64*53);
        auto* values=se::Object::createArrayObject(count);for(int i=0;i<count;++i)values->setArrayElement(i,se::Value(rows[i]));
        s.rval().setObject(values);values->decRef();
    }
    else if(command==37){prediction_cancel(static_cast<uint32_t>(num(1)));s.rval().setInt32(1);}
    else if(command==38)s.rval().setDouble(std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count());
    else if(command==2)s.rval().setInt32(practice_shoot(num(1),num(2),num(3)));
    else if(command==3)practice_step();
    else if(command==4)s.rval().setInt32(practice_moving());
    else if(command==6)s.rval().setInt32(practice_fault());
    else if(command==7)match_reset();
    else if(command==9)s.rval().setInt32(match_ready(static_cast<int>(num(1)),static_cast<int>(num(2))));
    else if(command==10)s.rval().setInt32(match_shoot(static_cast<int>(num(1)),num(2),num(3),num(4),num(5)));
    else if(command==11)s.rval().setInt32(match_place(static_cast<int>(num(1)),num(2),num(3),num(4)));
    else if(command==12)s.rval().setInt32(match_can_place(num(1),num(2)));
    else if(command==13)match_step();
    else if(command==14)s.rval().setInt32(match_resign(static_cast<int>(num(1)),num(2)));
    else if(command==15)s.rval().setInt32(match_record_count());
    else if(command==17)s.rval().setInt32(match_version());
    else if(command==18)s.rval().setInt32(match_shoot_spin(static_cast<int>(num(1)),num(2),num(3),num(4),num(5),num(6),num(7)));
    else if(command==21)s.rval().setInt32(practice_physics_version());
    else if(command==22)s.rval().setInt32(match_reset_version(static_cast<int>(num(1))));
    else if(command==23)s.rval().setInt32(match_record_stride());
    else if(command==29)s.rval().setInt32(practice_table_version());
    else if(command==31)s.rval().setInt32(match_reset_config(static_cast<int>(num(1)),static_cast<int>(num(2))));
    else if(command==32){
        if(args.size()!=4 || !args[3].isObject() || !args[3].toObject()->isArray())return false;
        uint32_t count=0;
        if(!args[3].toObject()->getArrayLength(&count) || count!=80)return false;
        const double physics=num(1),table=num(2);
        if((physics!=1&&physics!=2&&physics!=3&&physics!=4)||(table!=1&&table!=2&&table!=3)){s.rval().setInt32(0);return true;}
        double state[80];for(uint32_t i=0;i<80;i++){
            se::Value value;
            if(!args[3].toObject()->getArrayElement(i,&value) || !value.isNumber() || !std::isfinite(value.toDouble()))return false;
            state[i]=value.toDouble();
        }
        s.rval().setInt32(practice_restore_settled(static_cast<int>(physics),static_cast<int>(table),state,80));
    }
    else if(command==33)s.rval().setInt32(practice_can_place(0,num(1),num(2)));
    else if(command==24)s.rval().setInt32(practice_event_count());
    else if(command==26)practice_clear_events();
    else if(command==27)s.rval().setInt32(practice_events_dropped());
    else if(command==28)s.rval().setInt32(practice_event_version());
    else if(command==1 || command==5 || command==8 || command==16 || command==19 || command==20 || command==25 || command==30) {
        const double* data=command==1?practice_state():command==5?practice_aim(num(1),num(2)):command==8?match_meta():command==19?practice_angular():command==20?practice_motion():command==25?practice_events():command==30?practice_table_geometry():match_records();
        const unsigned count=command==1?80:command==5?4:command==8?20:command==19?48:command==20?16:command==25?practice_event_count()*8:command==30?128:match_record_count()*match_record_stride();
        auto* array=se::Object::createArrayObject(count);
        for(unsigned i=0;i<count;++i)array->setArrayElement(i,se::Value(data[i]));
        s.rval().setObject(array);array->decRef();
    }else return false;
    return true;
}
SE_BIND_FUNC(practiceBridge)
bool registerPractice(se::Object* global) {
    global->defineFunction("billiardsPractice",_SE(practiceBridge));
#if __has_include("NativeBilliardsDemo.h")
    return global->defineFunction("billiardsNativeDemo",_SE(nativeDemoPractice));
#else
    return true;
#endif
}
}
Game::Game()=default;
int Game::init() {
    _windowInfo.title="Billiards SDK";
    _debuggerInfo.enabled=false;
    se::ScriptEngine::getInstance()->addRegisterCallback(registerPractice);
    se::ScriptEngine::getInstance()->addRegisterCallback(registerGameRuntime);
    return BaseGame::init();
}
void Game::onPause(){BaseGame::onPause();}
void Game::onResume(){BaseGame::onResume();}
void Game::onClose(){prediction_cancel(0);BaseGame::onClose();}
CC_REGISTER_APPLICATION(Game);
