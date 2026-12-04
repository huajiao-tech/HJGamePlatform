#!/usr/bin/env python3
"""Exercise the generated Screen adapter without starting Cocos or a host app."""
import importlib.util
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('ios_adapter', Path(__file__).with_name('prepare-ios-dynamic.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)

# A small representative engine input; the production generator separately
# checks the complete vendor file against engine-inputs.json before adapting it.
SCREEN_INPUT = '''namespace cc {
float Screen::getDevicePixelRatio() const {
    return [[UIScreen mainScreen] nativeScale];
}
void Screen::setKeepScreenOn(bool value) {
    [[UIApplication sharedApplication] setIdleTimerDisabled:(BOOL)value];
}
Screen::Orientation Screen::getDeviceOrientation() const {
    switch ([[UIApplication sharedApplication] statusBarOrientation]) {
        default: CC_ABORT();
    }
    return Orientation::PORTRAIT;
}
Vec4 Screen::getSafeAreaEdge() const {
    UIView *screenView = UIApplication.sharedApplication.delegate.window.rootViewController.view;
    UIEdgeInsets safeAreaEdge = screenView.safeAreaInsets;
}
}
'''


class ScreenAdapterTests(unittest.TestCase):
    def test_uses_only_the_game_owning_window(self):
        output = adapter.adapt_screen(SCREEN_INPUT)
        self.assertIn('HJGameWindow().window', output)
        self.assertIn('window.windowScene', output)
        self.assertNotIn('UIApplication', output)
        self.assertNotIn('statusBarOrientation', output)
        self.assertNotIn('CC_ABORT', output)

    def test_preserves_local_viewport_and_host_ownership(self):
        output = adapter.adapt_screen(SCREEN_INPUT)
        self.assertIn('contentScaleFactor', output)
        self.assertIn('UIEdgeInsetsZero', output)
        for mutation in ['requestGeometryUpdate', 'setOrientation:', 'setIdleTimerDisabled:', 'setStatusBarOrientation:']:
            self.assertNotIn(mutation, output)

    def test_supports_new_geometry_and_ios15_scene_api(self):
        output = adapter.adapt_screen(SCREEN_INPUT)
        self.assertIn('@available(iOS 26.0, *)', output)
        self.assertIn('window.windowScene.effectiveGeometry.interfaceOrientation', output)
        self.assertIn('window.windowScene.interfaceOrientation', output)

    def test_changed_engine_method_layout_is_rejected(self):
        for source in [SCREEN_INPUT.replace('Screen::getDeviceOrientation()', 'Screen::changed()'),
                       SCREEN_INPUT.replace('Vec4 Screen::getSafeAreaEdge()', 'Vec4 Screen::changed()'),
                       SCREEN_INPUT + SCREEN_INPUT]:
            with self.assertRaisesRegex(ValueError, 'orientation adapter'):
                adapter.adapt_screen(source)

    @unittest.skipUnless(sys.platform == 'darwin', 'Objective-C runtime matrix requires the existing macOS toolchain')
    def test_compiled_orientation_matrix(self):
        output = adapter.adapt_screen(SCREEN_INPUT)
        method = re.search(r'Screen::Orientation Screen::getDeviceOrientation\(\) const \{.*?(?=\nVec4 Screen::getSafeAreaEdge)', output, re.S).group()
        # macOS always treats iOS @available as true. Substitute only the OS
        # availability predicate so both production API branches are exercised.
        method = method.replace('@available(iOS 26.0, *)', 'modernGeometry')
        prefix = '''#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#include <cassert>
#include <cstdio>
#include <initializer_list>
typedef NS_ENUM(NSInteger, UIInterfaceOrientation) {
    UIInterfaceOrientationUnknown = 0, UIInterfaceOrientationPortrait = 1,
    UIInterfaceOrientationPortraitUpsideDown = 2, UIInterfaceOrientationLandscapeLeft = 3,
    UIInterfaceOrientationLandscapeRight = 4
};
@interface UIWindowSceneGeometry : NSObject
@property(nonatomic) UIInterfaceOrientation interfaceOrientation;
@end
@implementation UIWindowSceneGeometry @end
@interface UIWindowScene : NSObject
@property(nonatomic) UIInterfaceOrientation interfaceOrientation;
@property(nonatomic,strong) UIWindowSceneGeometry *effectiveGeometry;
@end
@implementation UIWindowScene @end
@interface UIWindow : NSObject
@property(nonatomic,strong) UIWindowScene *windowScene;
@property(nonatomic) CGRect bounds;
@end
@implementation UIWindow @end
@interface UIView : NSObject
@property(nonatomic,strong) UIWindow *window;
@property(nonatomic) CGRect bounds;
@end
@implementation UIView @end
static UIView *gameView;
static bool modernGeometry;
extern "C" UIView *HJGameWindow() { return gameView; }
namespace cc {
class Screen {
public:
    enum class Orientation { PORTRAIT, PORTRAIT_UPSIDE_DOWN, LANDSCAPE_LEFT, LANDSCAPE_RIGHT };
    Orientation getDeviceOrientation() const;
};
'''
        suffix = '''
}
int main() { @autoreleasepool {
    using O = cc::Screen::Orientation;
    cc::Screen screen;
    for (bool modern : {false, true}) {
        modernGeometry = modern;
        gameView = [UIView new]; gameView.bounds = CGRectMake(0, 0, 200, 600);
        gameView.window = [UIWindow new]; gameView.window.bounds = CGRectMake(0, 0, 390, 844);
        gameView.window.windowScene = [UIWindowScene new];
        gameView.window.windowScene.effectiveGeometry = [UIWindowSceneGeometry new];
        for (NSInteger value = 1; value <= 4; ++value) {
            // Make the unused API disagree, proving the selected OS path is used.
            gameView.window.windowScene.interfaceOrientation = modern ? UIInterfaceOrientationUnknown : (UIInterfaceOrientation)value;
            gameView.window.windowScene.effectiveGeometry.interfaceOrientation = modern ? (UIInterfaceOrientation)value : UIInterfaceOrientationUnknown;
            const O expected[] = {O::PORTRAIT, O::PORTRAIT, O::PORTRAIT_UPSIDE_DOWN, O::LANDSCAPE_LEFT, O::LANDSCAPE_RIGHT};
            assert(screen.getDeviceOrientation() == expected[value]);
        }
        for (NSInteger value : {0, -1, 99}) {
            gameView.window.windowScene.interfaceOrientation = (UIInterfaceOrientation)value;
            gameView.window.windowScene.effectiveGeometry.interfaceOrientation = (UIInterfaceOrientation)value;
            // The window, not a differently shaped embedded viewport, supplies the fallback.
            gameView.bounds = CGRectMake(0, 0, 600, 200);
            assert(screen.getDeviceOrientation() == O::PORTRAIT);
            gameView.window.bounds = CGRectMake(0, 0, 844, 390);
            gameView.bounds = CGRectMake(0, 0, 200, 600);
            assert(screen.getDeviceOrientation() == O::LANDSCAPE_RIGHT);
            gameView.window.bounds = CGRectMake(0, 0, 390, 844);
        }
        // Legacy non-scene hosts, detached views, and an absent view must not abort.
        gameView.window.windowScene = nil;
        assert(screen.getDeviceOrientation() == O::PORTRAIT);
        gameView.window.bounds = CGRectMake(0, 0, 844, 390);
        assert(screen.getDeviceOrientation() == O::LANDSCAPE_RIGHT);
        gameView.window = nil;
        assert(screen.getDeviceOrientation() == O::PORTRAIT);
        gameView.bounds = CGRectMake(0, 0, 600, 200);
        assert(screen.getDeviceOrientation() == O::LANDSCAPE_RIGHT);
        gameView = nil;
        assert(screen.getDeviceOrientation() == O::PORTRAIT);
    }
    puts("PASS generated iOS Screen orientation: both OS branches, four directions, invalid/nil scene and window");
} }
'''
        with tempfile.TemporaryDirectory(prefix='hjgame-screen-test-') as temporary:
            directory = Path(temporary)
            source = directory / 'screen-test.mm'
            source.write_text(prefix + method + suffix)
            binary = directory / 'screen-test'
            compiled = subprocess.run(['xcrun', 'clang++', '-std=c++17', '-fobjc-arc', '-framework', 'Foundation',
                                       '-framework', 'CoreGraphics', str(source), '-o', str(binary)], capture_output=True, text=True)
            self.assertEqual(compiled.returncode, 0, compiled.stderr)
            result = subprocess.run([str(binary)], check=True, capture_output=True, text=True)
            self.assertIn('PASS generated iOS Screen orientation', result.stdout)


if __name__ == '__main__':
    unittest.main()
