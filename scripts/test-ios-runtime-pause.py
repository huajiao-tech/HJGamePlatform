#!/usr/bin/env python3
"""Run the actual Objective-C pause setter body without loading Cocos/UIKit."""
from pathlib import Path
import subprocess
import tempfile
ROOT = Path(__file__).resolve().parents[1]
raw = (ROOT / 'ios/sdk/Core/Native/HJGameNativeRuntime.mm').read_text()
start = raw.index('- (void)setPaused:(BOOL)paused {')
end = raw.index('\n- (void)syncVisibility', start)
method = raw[start:end]
source = '''#import <Foundation/Foundation.h>
static void requireMain() { NSCAssert(NSThread.isMainThread, @"main"); }
@interface PauseProbe : NSObject
@property(nonatomic) BOOL closing, paused, visibilityDirty;
@property(nonatomic) double lastTick;
@property(nonatomic) NSUInteger calls;
- (void)syncVisibility;
@end
@implementation PauseProbe
''' + method + '''
- (void)syncVisibility { self.calls += 1; }
@end
int main() { @autoreleasepool {
 PauseProbe *p=[PauseProbe new]; p.lastTick=10;
 [p setPaused:YES]; NSCAssert(p.paused && p.calls==1 && p.lastTick==0 && p.visibilityDirty, @"pause");
 [p setPaused:YES]; NSCAssert(p.calls==1, @"idempotent");
 [p setPaused:NO]; NSCAssert(!p.paused && p.calls==2, @"resume");
 p.closing=YES; [p setPaused:YES]; NSCAssert(!p.paused && p.calls==2, @"closing");
} return 0; }
'''
with tempfile.TemporaryDirectory(prefix='hjgame-pause-test-') as temporary:
    folder = Path(temporary); (folder / 'test.mm').write_text(source)
    subprocess.run(['xcrun', 'clang++', '-std=c++17', '-fobjc-arc', '-framework', 'Foundation', str(folder / 'test.mm'), '-o', str(folder / 'probe')], check=True)
    subprocess.run([str(folder / 'probe')], check=True, timeout=10)
print('Actual Native pause setter: pause/resume/idempotence/closing passed')
