#!/usr/bin/env python3
"""Local Demo-only delivery rebuild; never overwrite or publish an immutable SDK.

Retains the verified Native Runtime identity, records dirty delivery source hashes
honestly, and permits only reviewed catalog/package-store changes. Not a Maven distribution.
"""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PATCHES = {'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/CatalogRepository.kt',
           'ios/sdk/Core/Sources/HJGameCore/CatalogRepository.swift',
           'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/PackageStore.kt',
           'ios/sdk/Core/Sources/HJGameCore/PackageStore.swift'}
PREFIXES = ('android/cocos-core/', 'android/billiards-capability/', 'ios/sdk/Core/', 'ios/sdk/Billiards/', 'core/', 'game/assets/launcher/')
PAUSE_BRIDGE = 'ios/sdk/Core/Native/HJGameNativeRuntime.mm'


def digest(raw): return hashlib.sha256(raw).hexdigest()
def metadata(file): return dict(bytes=file.stat().st_size, sha256=digest(file.read_bytes()))
def run(args, log):
    with Path(log).open('wb') as stream:
        subprocess.run([str(a) for a in args], cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT, check=True)
def source_proof(commit):
    files = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', commit], cwd=ROOT, text=True).splitlines()
    result = {}
    for name in files:
        if not name.startswith(PREFIXES) or '/src/test/' in name or '/Tests/' in name or '/src/androidTest/' in name: continue
        file = ROOT / name
        if file.is_symlink() or not file.is_file(): raise ValueError('Missing SDK input: ' + name)
        actual = file.read_bytes()
        expected = subprocess.check_output(['git', 'show', commit + ':' + name], cwd=ROOT)
        if actual != expected and name not in PATCHES:
            # Exact reviewed host-lifecycle correction, not a new engine or
            # Native capability. Any other native delta requires a new Runtime.
            before, after = b'return;self.paused=paused;', b'return;_paused=paused;'
            if name != PAUSE_BRIDGE or expected.count(before) != 1 or actual != expected.replace(before, after):
                raise ValueError('Native/SDK input changed beyond reviewed delivery/host bridge patch: ' + name)
        result[name] = digest(actual)
    # No hidden newly introduced source can enter the library.
    for prefix in ('android/cocos-core/src/main', 'ios/sdk/Core/Sources', 'ios/sdk/Core/Native'):
        for file in (ROOT / prefix).rglob('*'):
            if file.is_file() and file.relative_to(ROOT).as_posix() not in files: raise ValueError('Unrecorded SDK source')
    return result


def verify(directory, platform):
    directory = Path(directory).resolve()
    marker = directory / 'debug/manifest.json'
    first = json.loads(marker.read_bytes())
    if first.get('distributionKind') != 'demo-delivery-candidate':
        subprocess.run(['python3', str(ROOT / 'scripts/verify-development-runtime.py'), '--platform', platform, '--directory', str(directory)], check=True)
        return
    for variant in ('debug', 'release'):
        root = directory / variant
        value = json.loads((root / 'manifest.json').read_bytes())
        if value['distributionKind'] != 'demo-delivery-candidate' or value['trackedSourceDirty'] is not True: raise ValueError('Invalid candidate provenance')
        baseline = Path(value['baselineDirectory'])
        subprocess.run(['python3', str(ROOT / 'scripts/verify-development-runtime.py'), '--platform', platform, '--directory', str(baseline)], check=True)
        original = json.loads((baseline / variant / 'manifest.json').read_bytes())
        if value['sourceCommit'] != original['sourceCommit'] or value['platform'] != platform or value['variant'] != variant or value['runtimeCompatibility'] != original['runtimeCompatibility']: raise ValueError('Candidate baseline identity mismatch')
        if value['baselineManifestSha256'] != digest((baseline / variant / 'manifest.json').read_bytes()) or value['engineBuildId'] != original['engineBuildId']: raise ValueError('Native baseline changed')
        if value['deliverySourceFiles'] != source_proof(value['sourceCommit']): raise ValueError('Delivery sources changed; rebuild candidate')
        # Nested package manifests are part of the inventory, too.
        files = {str(p.relative_to(root)): metadata(p) for p in root.rglob('*') if p.is_file() and p != root / 'manifest.json'}
        if files != value['files']: raise ValueError('Candidate bytes differ from recorded hashes')
        if platform == 'android':
            with zipfile.ZipFile(root / f'cocos-core-{variant}.aar') as current, zipfile.ZipFile(baseline / variant / f'cocos-core-{variant}.aar') as old:
                fixed = [n for n in old.namelist() if n.startswith(('jni/', 'assets/'))]
                if any(current.read(n) != old.read(n) for n in fixed): raise ValueError('Native/Launcher bytes changed')
        else:
            relative = 'HJGameCore.xcframework/ios-arm64/HJGameCore.framework/HJGameLauncher.bundle'
            old = baseline / variant / relative; current = root / relative
            inventory = lambda folder: {str(p.relative_to(folder)): metadata(p) for p in folder.rglob('*') if p.is_file()}
            if inventory(old) != inventory(current): raise ValueError('Fixed iOS Launcher changed')
    print('Demo-only delivery candidate, source hashes and immutable Native baseline: OK')


def build(baseline, platform, variant, output):
    baseline, output = Path(baseline).resolve(), Path(output).resolve()
    subprocess.run(['python3', str(ROOT / 'scripts/verify-development-runtime.py'), '--platform', platform, '--directory', str(baseline)], check=True)
    value = json.loads((baseline / variant / 'manifest.json').read_bytes())
    proof = source_proof(value['sourceCommit'])
    destination = output / platform / variant
    if destination.exists(): raise ValueError('Candidate exists; use a new output, never overwrite')
    destination.mkdir(parents=True)
    logs = ROOT / 'build/demo-delivery-logs' / (platform + '-' + variant); logs.mkdir(parents=True, exist_ok=True)
    if platform == 'android':
        native = logs / 'native/arm64-v8a'; native.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(baseline / variant / f'cocos-core-{variant}.aar') as archive:
            for name in archive.namelist():
                if name.startswith('jni/arm64-v8a/') and not name.endswith('/'): (native / Path(name).name).write_bytes(archive.read(name))
        run([ROOT / 'android/gradlew', '-p', ROOT / 'android', ':cocos-core:assemble' + variant.title(), '--offline', '--console=plain',
             '-PhjGameCocosProject=' + value['export']['project'], '-PhjGameNativeLibs=' + str(native.parent), '-PhjGameEngineBuildId=' + value['engineBuildId']], logs / 'build.log')
        rebuilt = ROOT / f'android/cocos-core/build/outputs/aar/cocos-core-{variant}.aar'
    else:
        # Compile from the verified original export, not from a modified game or another Runtime.
        project = Path(value['export']['project'])
        run(['python3', ROOT / 'scripts/prepare-ios-dynamic.py', '--project', project], logs / 'prepare.log')
        generated = ROOT / 'build/ios-dynamic-generated' / project.name
        cmake = ROOT / 'work/tools/CocosCreator.app/Contents/Resources/tools/cmake/bin/cmake'
        native = ROOT / 'build/demo-delivery-native' / variant
        run([cmake, '-S', ROOT / 'ios/sdk/Dynamic', '-B', native, '-G', 'Xcode', '-DCMAKE_Swift_COMPILER=' + subprocess.check_output(['xcrun', '--find', 'swiftc'], text=True).strip(),
             '-DCMAKE_OSX_SYSROOT=iphoneos', '-DHJ_PROJECT=' + str(project), '-DHJ_GENERATED=' + str(generated), '-DHJ_ENGINE_BUILD_ID=' + value['engineBuildId']], logs / 'configure.log')
        run(['xcodebuild', '-project', native / 'HJGameSDK.xcodeproj', '-scheme', 'HJGameCore', '-configuration', variant.title(), '-sdk', 'iphoneos', '-jobs', '6',
             'CODE_SIGNING_ALLOWED=NO', 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=YES', 'GCC_GENERATE_DEBUGGING_SYMBOLS=YES', 'DEBUG_INFORMATION_FORMAT=dwarf-with-dsym', 'build'], logs / 'build.log')
        rebuilt = native / (variant.title() + '-iphoneos/HJGameCore.framework')
    # Copy only public distribution inputs. Never copy private signing/work directories.
    for file in (baseline / variant).iterdir():
        if file.name == 'manifest.json' or file.name.endswith('.apk') or file.name.endswith('.app'): continue
        target = destination / file.name
        if file.is_dir(): shutil.copytree(file, target)
        else: shutil.copy2(file, target)
    if platform == 'android':
        shutil.copy2(rebuilt, destination / rebuilt.name)
        run(['python3', ROOT / 'scripts/check-android-api.py', '--aar', destination / rebuilt.name], logs / 'api.log')
    else:
        target = destination / 'HJGameCore.xcframework/ios-arm64/HJGameCore.framework'
        # Only the new candidate's copied Core, never the original distribution.
        shutil.rmtree(target); shutil.copytree(rebuilt, target)
        dsym = destination / 'HJGameCore.xcframework/ios-arm64/dSYMs/HJGameCore.framework.dSYM'
        if dsym.exists(): shutil.rmtree(dsym)
        dsym.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(rebuilt.with_name('HJGameCore.framework.dSYM'), dsym)
    if proof != source_proof(value['sourceCommit']): raise ValueError('SDK source changed during build')
    value.update(distributionKind='demo-delivery-candidate', trackedSourceDirty=True, baselineDirectory=str(baseline), baselineManifestSha256=digest((baseline / variant / 'manifest.json').read_bytes()),
                 deliverySourceFiles=proof, hostBridgePatch='nonrecursive-paused-backing-field', deviceValidation='pending', commercialDistributionApproved=False)
    value['files'] = {str(p.relative_to(destination)): metadata(p) for p in sorted(destination.rglob('*')) if p.is_file()}
    (destination / 'manifest.json').write_text(json.dumps(value, indent=2) + '\n')
    print(json.dumps({'candidate': str(destination), 'nativeRuntime': value['engineBuildId'], 'formalDistribution': False}))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__); p.add_argument('operation', choices=['build', 'verify']); p.add_argument('--platform', choices=['android', 'ios'], required=True)
    p.add_argument('--directory', type=Path); p.add_argument('--baseline', type=Path); p.add_argument('--output', type=Path); p.add_argument('--variant', choices=['debug', 'release'])
    a = p.parse_args()
    if a.operation == 'verify': verify(a.directory, a.platform)
    else: build(a.baseline, a.platform, a.variant, a.output)
