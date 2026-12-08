#!/usr/bin/env python3
"""Reproducible clean-source Android/iOS SDK distribution.

Requires existing pinned tools. Build outputs stay in build/ and dist/.
"""
import argparse
from sdk_versions import read_public
import catalog_signing
import base64
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import zipfile
from pathlib import Path
from hjgame import native_contract
import ios_signing
import public_license_metadata
from ios_artifact import FRAMEWORKS, sdk_identity, validate_framework

ROOT = Path(__file__).resolve().parent.parent
from hjgame.errors import check as check_error_catalog
check_error_catalog()

spec = importlib.util.spec_from_file_location('dynamic_packages', ROOT/'scripts/build-dynamic-packages.py')
packages = importlib.util.module_from_spec(spec); spec.loader.exec_module(packages)

def run(command, log, env=None):
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open('wb') as output:
        result = subprocess.run([str(value) for value in command], cwd=ROOT, env=env, stdout=output, stderr=subprocess.STDOUT)
    if result.returncode: raise SystemExit(f'Build failed ({result.returncode}); see {log}')

def metadata(path): return dict(bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())

def android_modules():
    modules = ['cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client']
    return modules

def verify_android(output, variant):
    seen = set()
    fixed = catalog_signing.identity()
    for name in android_modules():
        with zipfile.ZipFile(output/f'{name}-{variant}.aar') as archive:
            if archive.testzip(): raise ValueError('Corrupt AAR')
            entries = archive.namelist()
            for entry in entries:
                if entry.endswith(('.pem', '.key')) or (not entry.endswith('/') and re.search(rb'-----BEGIN (?:EC |RSA )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END (?:EC |RSA )?PRIVATE KEY-----', archive.read(entry))):
                    raise ValueError('Signing private key leaked into SDK artifact')
            core_classes = bytearray()
            if any('/assets/billiards/' in item or '/assets/core-smoke/' in item or '/assets/gomoku/' in item or item.endswith('.zip') for item in entries):
                raise ValueError('AAR contains dynamic game/fixture content')
            if name not in ('cocos-core','billiards-capability','gomoku-capability') and any(item.endswith('.so') for item in entries):
                raise ValueError('Facade must not embed a Native engine/library')
            # Creator includes a fixed engine physics fallback in its engine
            # payload. It is compiled/shipped with Core, never downloaded. ZIP
            # validation still rejects all Wasm, including renamed magic bytes.
            if any(item.endswith('.wasm') and not (name=='cocos-core' and item.startswith('assets/hjgame-runtime/src/cocos-js/assets/')) for item in entries):
                raise ValueError('Wasm outside the fixed bundled engine')
            if name!='cocos-core' and any(item.startswith('assets/') and not item.endswith('/') for item in entries): raise ValueError('Only Core may contain Launcher assets')
            for item in entries:
                if not item.endswith('.jar'): continue
                with zipfile.ZipFile(io.BytesIO(archive.read(item))) as jar:
                    for cls in jar.namelist():
                        if not cls.endswith('.class'): continue
                        if cls in seen: raise ValueError('Duplicate SDK class: '+cls)
                        seen.add(cls)
                        if name=='platform-client' and cls=='dev/billiards/sdk/GamePlatformV2$InitParams.class' and b'(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ldev/billiards/sdk/GamePlatformV2$ServiceConfig;)V' not in jar.read(cls):
                            raise ValueError('Platform client lacks the ServiceConfig initialization signature')
                        if name=='cocos-core': core_classes.extend(jar.read(cls))
                        if name=='cocos-core' and any(marker in jar.read(cls) for marker in [b'dev-current', b'hjGameDebugCatalogKeyNext', b'CATALOG_NEXT_KEY', b'trustCatalogKey']):
                            raise ValueError('Release test trust leak')
                        if any(marker in jar.read(cls) for marker in (b'cocosBilliardsCommand', b'HttpConstant')):
                            raise ValueError('Business dependency in distributable SDK')
            if name=='platform-client' and not {'dev/billiards/sdk/GamePlatformV2$ServiceConfig.class','dev/billiards/sdk/GamePlatformV2$InitParams.class'} <= seen:
                raise ValueError('Platform client lacks the host ServiceConfig API')
            if name=='cocos-core':
                if fixed['keyId'].encode() not in core_classes or fixed['publicKey'].encode() not in core_classes:
                    raise ValueError('Core does not contain the fixed repository catalog trust')
                if 'assets/hjgame-runtime/main.js' not in entries or 'jni/arm64-v8a/libhjgame_core.so' not in entries: raise ValueError('Core payload missing')
            if name in ('billiards-capability','gomoku-capability') and f'jni/arm64-v8a/libhjgame_cap_{"billiards" if name=="billiards-capability" else "gomoku"}.so' not in entries: raise ValueError('Capability payload missing')
    from hjgame.errors import verify_artifact
    verify_artifact(output, "android")
    return len(seen)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--platform',choices=['android','ios'],required=True)
    parser.add_argument('--variant',choices=['debug','release'],required=True)
    parser.add_argument('--ios-signing-identity',help='Optional local certificate name or SHA-1; default: auto-discover a valid Apple identity')
    parser.add_argument('--ios-signing-team-id',help='Optional local Team ID filter when this Mac has multiple teams')
    parser.add_argument('--jobs',type=int,default=6)
    args=parser.parse_args()
    if args.platform!='ios' and (args.ios_signing_identity or args.ios_signing_team_id):
        parser.error('iOS signing options require --platform ios')
    profile = f'{args.platform}-sdk'
    try:
        license_files = public_license_metadata.load(profile) if public_license_metadata.enabled() else None
        signing=ios_signing.resolve_identity(args.variant,args.ios_signing_identity,args.ios_signing_team_id) if args.platform=='ios' else None
    except (OSError, ValueError) as error:
        parser.error(str(error))
    commit=packages.clean_commit()
    ios_identity = sdk_identity(read_public(ROOT),
                                (ROOT/'SDK_DISTRIBUTION_VERSION').read_text().strip()) if args.platform == 'ios' else None
    native = native_contract.describe(lambda name: (ROOT / name).read_bytes())
    output=ROOT/'dist/dynamic-sdk'/commit/args.platform/args.variant
    output.mkdir(parents=True,exist_ok=True)
    if (output/'manifest.json').exists(): raise SystemExit('Completed distribution already exists; verify/reuse it instead of overwriting')
    logs=ROOT/'build/dynamic-logs'/commit/f'{args.platform}-{args.variant}'
    fixed_trust = catalog_signing.metadata()
    lock=json.loads((ROOT/'toolchain.lock.json').read_text())
    export_log=logs/'export.log'
    run(['python3',ROOT/'scripts/export-dynamic-cocos.py','--platform',args.platform,'--variant',args.variant,'--include-core-test-game'],export_log)
    exported=json.loads(export_log.read_text().splitlines()[-1]); project=Path(exported['project'])
    identity=packages.engine_identity(commit,args.platform,args.variant)
    build=ROOT/'build/dynamic-native'/commit/f'{args.platform}-{args.variant}'
    if args.platform=='android':
        sdk=Path(os.environ['ANDROID_SDK_ROOT']); ndk=sdk/'ndk'/lock['androidNdk']; cmake=sdk/'cmake'/lock['cmake']/'bin/cmake'
        ninja=Path(os.environ.get('HJGAME_NINJA',str(cmake.parent/'ninja')))
        if subprocess.check_output([ninja,'--version'],text=True).strip()!=lock['ninja']:
            raise ValueError('Use the locked Ninja version (HJGAME_NINJA); do not silently downgrade to the Android CMake bundled version')
        run(['python3',ROOT/'scripts/prepare-embedded-adapter.py'],logs/'engine-adapter.log')
        run(['python3',ROOT/'scripts/prepare-billiards-capability.py'],logs/'capability-adapter.log')
        run([cmake,'-S',ROOT/'android/cocos-core','-B',build,'-G','Ninja',f'-DCMAKE_TOOLCHAIN_FILE={ndk}/build/cmake/android.toolchain.cmake',
            '-DANDROID_ABI=arm64-v8a','-DANDROID_PLATFORM=android-29','-DANDROID_STL=c++_shared',f'-DCMAKE_BUILD_TYPE={args.variant.title()}',
            f'-DCMAKE_MAKE_PROGRAM={ninja}',f'-DHJ_PROJECT={project}',f'-DRES_DIR={project}/build/android'],logs/'configure.log')
        run([cmake,'--build',build,'--target','hjgame_core','hjgame_cap_billiards','hjgame_cap_gomoku','-j',args.jobs],logs/'native.log')
        strip=ndk/'toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-strip'
        core=build/'core-libs/arm64-v8a'; cap=build/'capability-libs/arm64-v8a'; gcap=build/'gomoku-libs/arm64-v8a'
        core.mkdir(parents=True,exist_ok=True); cap.mkdir(parents=True,exist_ok=True); gcap.mkdir(parents=True,exist_ok=True)
        for source,destination in [(build/'libhjgame_core.so',core/'libhjgame_core.so'),
            (build/'billiards-capability/libhjgame_cap_billiards.so',cap/'libhjgame_cap_billiards.so'),
            (build/'gomoku-capability/libhjgame_cap_gomoku.so',gcap/'libhjgame_cap_gomoku.so')]:
            shutil.copy2(source,destination); run([strip,'--strip-unneeded',destination],logs/(destination.name+'.strip.log'))
            symbols=output/'symbols'; symbols.mkdir(exist_ok=True); shutil.copy2(source,symbols/source.name)
        shutil.copy2(ndk/'toolchains/llvm/prebuilt/darwin-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so',core/'libc++_shared.so')
        run(['python3',ROOT/'scripts/verify-android-native-linkage.py','--sdk',sdk,'--library',core/'libhjgame_core.so',
            '--library',cap/'libhjgame_cap_billiards.so','--library',gcap/'libhjgame_cap_gomoku.so','--library',core/'libc++_shared.so','--output',output/'native-linkage.json'],logs/'linkage.log')
        params=[f'-PhjGameCocosProject={project}',f'-PhjGameEngineBuildId={identity}',f'-PhjGameNativeLibs={core.parent}',f'-PhjGameCapabilityLibs={cap.parent}',f'-PhjGameGomokuLibs={gcap.parent}']
        # Host consumes completed immutable SDK manifests (and explicit example
        # records), so do not build it from project dependencies in this phase.
        modules=android_modules()
        tasks=[f':{name}:assemble{args.variant.title()}' for name in modules]
        run([ROOT/'android/gradlew','-p',ROOT/'android',*tasks,*params],logs/'gradle.log')
        for name in modules:
            shutil.copy2(ROOT/f'android/{name}/build/outputs/aar/{name}-{args.variant}.aar',output/f'{name}-{args.variant}.aar')
        class_count=verify_android(output,args.variant)
        run(['python3',ROOT/'scripts/check-android-api.py','--aar',output/f'cocos-core-{args.variant}.aar'],logs/'public-api.log')
        (output/'class-audit.json').write_text(json.dumps({'uniqueClasses':class_count})+'\n')
    else:
        cmake=ROOT/'work/tools/CocosCreator.app/Contents/Resources/tools/cmake/bin/cmake'
        toolchain={
            'xcode':subprocess.check_output(['xcodebuild','-version'],text=True).strip(),
            'swiftCompiler':subprocess.check_output(['xcrun','swiftc','--version'],text=True).strip(),
            'swiftLanguageMode':'5.0', 'cppStandard':'17', 'minimumOS':'15.0',
            'clang':subprocess.check_output(['xcrun','clang','--version'],text=True).splitlines()[0],
            'cmake':subprocess.check_output([cmake,'--version'],text=True).splitlines()[0],
            'sdks':{sdk:subprocess.check_output(['xcrun','--sdk',sdk,'--show-sdk-version'],text=True).strip()
                    for sdk in ['iphoneos','iphonesimulator']},
            'architectures':{'device':['arm64'],'simulator':['arm64']},
            'linkerWarningsAsErrors':True,
            'configuration':args.variant, 'supplierSignature':signing,
            'buildAction':'archive' if args.variant == 'release' else 'build',
            'distributionScheme':'HJGameSDKDistribution',
            'frameworks':{},
        }
        (output/'build-toolchain.json').write_text(json.dumps(toolchain,indent=2)+'\n')
        run(['python3',ROOT/'scripts/prepare-ios-dynamic.py','--project',project],logs/'engine-adapter.log')
        generated=ROOT/'build/ios-dynamic-generated'/project.name
        swift=subprocess.check_output(['xcrun','--find','swiftc'],text=True).strip()
        frameworks=list(FRAMEWORKS)
        products={name:[] for name in frameworks}
        for sdk in ['iphoneos','iphonesimulator']:
            platform_build=build/sdk
            run([cmake,'-S',ROOT/'ios/sdk/Dynamic','-B',platform_build,'-G','Xcode',f'-DCMAKE_Swift_COMPILER={swift}',
                f'-DCMAKE_OSX_SYSROOT={sdk}',f'-DHJ_PROJECT={project}',f'-DHJ_GENERATED={generated}',f'-DHJ_ENGINE_BUILD_ID={identity}',f'-DHJ_SDK_VARIANT={args.variant}'],logs/f'configure-{sdk}.log')
            command=['xcodebuild','-project',platform_build/'HJGameSDK.xcodeproj','-scheme','HJGameSDKDistribution','-configuration',args.variant.title(),'-sdk',sdk,
                '-destination','generic/platform=iOS Simulator' if sdk == 'iphonesimulator' else 'generic/platform=iOS',
                '-jobs',args.jobs,'CODE_SIGNING_ALLOWED=NO','ARCHS=arm64','ONLY_ACTIVE_ARCH=NO',
                'GCC_GENERATE_DEBUGGING_SYMBOLS=YES','DEBUG_INFORMATION_FORMAT=dwarf-with-dsym']
            if args.variant == 'release':
                archive=platform_build/'archives/HJGameSDK.xcarchive'
                if archive.exists(): raise ValueError('Partial archive exists; inspect it before resuming')
                command += ['-archivePath',archive,'SKIP_INSTALL=NO','BUILD_LIBRARY_FOR_DISTRIBUTION=YES','archive']
            else:
                command += ['build']
            run(command,logs/f'HJGameSDKDistribution-{sdk}.log')
            for target in frameworks:
                if args.variant == 'release':
                    product=archive/'Products/Library/Frameworks'/f'{target}.framework'
                    symbols=archive/'dSYMs'/f'{target}.framework.dSYM'
                else:
                    product=platform_build/f'{args.variant.title()}-{sdk}'/f'{target}.framework'
                    symbols=platform_build/f'{args.variant.title()}-{sdk}'/f'{target}.framework.dSYM'
                platform='simulator' if sdk == 'iphonesimulator' else 'device'
                report=validate_framework(product,symbols/'Contents/Resources/DWARF'/target,target,platform,ios_identity)
                resource_source = generated/'resources/data' if target == 'HJGameCore' else None
                if resource_source is not None:
                    bundle = 'HJGameLauncher.bundle'
                    expected = {f'{bundle}/{path.relative_to(resource_source)}': metadata(path)['sha256']
                                for path in sorted(resource_source.rglob('*')) if path.is_file()}
                    actual = {path:digest for path,digest in report['resources'].items() if path.startswith(bundle+'/')}
                    if actual != expected:
                        raise ValueError(f'{target} {platform}: archive resources differ from staged inputs')
                toolchain['frameworks'].setdefault(target,{})[platform]=report
                products[target].append((product,symbols))
        for framework in frameworks:
            destination=output/f'{framework}.xcframework'
            if destination.exists(): raise ValueError('Partial XCFramework exists; inspect it before resuming')
            command=['xcodebuild','-create-xcframework']
            for product,symbols in products[framework]:
                command += ['-framework',product,'-debug-symbols',symbols]
            run([*command,'-output',destination],logs/(framework+'.xcframework.log'))
            proof=ios_signing.sign_xcframework(destination,signing,logs)
            toolchain['supplierSignature'].setdefault('frameworks',{})[framework]=proof
        (output/'build-toolchain.json').write_text(json.dumps(toolchain,indent=2)+'\n')
        shutil.copy2(generated/'provenance.json',output/'engine-adapter-provenance.json')
        shutil.copy2(generated/'tbb-simulator-build.json',output/'tbb-simulator-build.json')
        (output/'third_party/licenses').mkdir(parents=True,exist_ok=True)
        shutil.copy2(generated/'TBB-LICENSE.txt',output/'third_party/licenses/TBB-2020.2-Apache-2.0.txt')
        shutil.copy2(ROOT/'ios/sdk/Privacy/README.md',output/'privacy.md')
    capability = (output / f'billiards-capability-{args.variant}.aar') if args.platform == 'android' else output / 'HJBilliardsCapability.xcframework/ios-arm64/HJBilliardsCapability.framework/HJBilliardsCapability'
    if args.platform == 'android':
        with zipfile.ZipFile(capability) as archive:
            native_contract.verify_binary(archive.read('jni/arm64-v8a/libhjgame_cap_billiards.so'), native)
    else:
        for identifier in ['ios-arm64','ios-arm64-simulator']:
            binary=output/f'HJBilliardsCapability.xcframework/{identifier}/HJBilliardsCapability.framework/HJBilliardsCapability'
            native_contract.verify_binary(binary.read_bytes(), native)
    if packages.clean_commit()!=commit: raise ValueError('SDK source changed during build; discard these artifacts')
    shutil.copytree(ROOT/'third_party',output/'third_party',dirs_exist_ok=True)
    shutil.copy2(ROOT/'docs/dynamic-sdk.md',output/'integration.md')
    shutil.copytree(ROOT/'api',output/'api',dirs_exist_ok=True)
    shutil.copy2(ROOT/'docs/architecture/v2-core-runtime.md',output/'v2-integration.md')
    shutil.copytree(ROOT/'contracts/game-platform-v2',output/'contracts/game-platform-v2',dirs_exist_ok=True)
    if args.platform=='android':
        artifact_version=f'{(ROOT/"VERSION").read_text().strip()}-{commit[:16]}-android-{args.variant}'
        for artifact,deps in [('cocos-core',[('com.squareup.okhttp3','okhttp','4.11.0'),('org.jetbrains.kotlin','kotlin-stdlib','2.0.21')]),
                              ('billiards-capability',[('dev.gameplatform','cocos-core',artifact_version)]),
                              ('gomoku-capability',[('dev.gameplatform','cocos-core',artifact_version)]),
                              ('platform-client',[('dev.gameplatform','cocos-core',artifact_version)])]:
            if artifact not in modules:
                continue
            dependencies=''.join(f'<dependency><groupId>{group}</groupId><artifactId>{name}</artifactId><version>{version}</version><scope>compile</scope></dependency>' for group,name,version in deps)
            (output/f'{artifact}.pom').write_text(f'<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>dev.gameplatform</groupId><artifactId>{artifact}</artifactId><version>{artifact_version}</version><packaging>aar</packaging><dependencies>{dependencies}</dependencies></project>\n')
    (output/'dependencies.json').write_text(json.dumps(lock,ensure_ascii=False,indent=2)+'\n')
    # SPDX inventory is derived from pinned inputs, not a claim of commercial redistribution permission.
    sbom={'spdxVersion':'SPDX-2.3','dataLicense':'CC0-1.0','SPDXID':'SPDXRef-DOCUMENT','name':'HJGameSDK-internal',
          'documentNamespace':f'https://example.org/game-platform/spdx/{commit}/{args.platform}/{args.variant}',
          'creationInfo':{'creators':['Tool: build-dynamic-sdk.py'],'created':'2026-10-15T00:00:00Z'},
          'packages':[{'name':'HJGameSDK','SPDXID':'SPDXRef-HJGameSDK','versionInfo':commit,'downloadLocation':'NOASSERTION','filesAnalyzed':False,'licenseConcluded':'NOASSERTION'},
                      {'name':'Cocos Creator runtime','SPDXID':'SPDXRef-Cocos','versionInfo':lock['cocosCreator'],'downloadLocation':lock['cocosCreatorMacUrl'],'filesAnalyzed':False,'licenseConcluded':'NOASSERTION'}]}
    if args.platform=='ios':
        sbom['packages'].append({'name':'SocketRocket (Cocos Apple WebSocket backend)','SPDXID':'SPDXRef-SocketRocket',
                                 'versionInfo':'Creator-'+lock['cocosCreator']+'-bundled',
                                 'downloadLocation':lock['cocosCreatorMacUrl'],
                                 'filesAnalyzed':False,'licenseConcluded':'NOASSERTION'})
        tbb=lock['iosSDK']['simulatorTbb']
        sbom['packages'].append({'name':'Intel TBB (simulator rebuild)','SPDXID':'SPDXRef-TBB-Simulator',
                                 'versionInfo':tbb['version']+'@'+tbb['commit'],'downloadLocation':tbb['url'],
                                 'filesAnalyzed':False,'licenseConcluded':'Apache-2.0'})
    if license_files is not None:
        for notice in (public_license_metadata.CREATOR_NATIVE_SOURCE_NOTICES,
                       public_license_metadata.CREATOR_ADAPTER_NOTICES):
            license_files[f'third_party/licenses/{notice}'] = (project/'creator-engine'/notice).read_bytes()
        if args.platform == 'ios':
            notice = 'third_party/licenses/TBB-2020.2-Apache-2.0.txt'
            license_files[notice] = (output/notice).read_bytes()
        license_metadata = public_license_metadata.stage(output, profile, license_files)
        sbom['name'] = 'Game Platform SDK distribution'
        sbom['packages'].append({
            'name':'Game Platform LGPL-2.1-only files listed in REUSE.toml',
            'SPDXID':'SPDXRef-GamePlatformCoveredProject', 'versionInfo':commit,
            'downloadLocation':'NOASSERTION', 'filesAnalyzed':False,
            'licenseDeclared':public_license_metadata.PROJECT_LICENSE, 'licenseConcluded':'NOASSERTION',
            'sourceInfo':f'{public_license_metadata.SCOPE} See {public_license_metadata.MANIFEST_PATH}.',
        })
        sbom['packages'].append({
            'name':'Billiards C++ core', 'SPDXID':'SPDXRef-BilliardsCore', 'versionInfo':commit,
            'downloadLocation':'NOASSERTION', 'filesAnalyzed':False,
            'licenseDeclared':public_license_metadata.BILLIARDS_LICENSE,
            'licenseConcluded':public_license_metadata.BILLIARDS_LICENSE,
            'sourceInfo':'Adaptations of tailuge/billiards and the three.js MIT notice are documented in licenses/NOTICE and licenses/LICENSE-SCOPE.md.',
        })
        for package in sbom['packages']:
            package.setdefault('licenseDeclared','NOASSERTION')
            package.setdefault('copyrightText','NOASSERTION')
    (output/'sbom.spdx.json').write_text(json.dumps(sbom,indent=2)+'\n')
    manifest={'sourceCommit':commit,'trackedSourceDirty':False,'engineBuildId':identity,'platform':args.platform,'variant':args.variant,
              'sdkVersion':read_public(ROOT),'supportedPackageSchemas':[4],
              'platformConfiguration':None,
              'runtimeCompatibility':packages.runtime.proof(ROOT,commit,project,args.platform),
              'nativeContracts':{'game.billiards.core':native,
                                 'cocos.websocket':native_contract.describe_websocket(lambda name:(ROOT/name).read_bytes(), args.platform)},
              'export':exported,'catalogTrust':fixed_trust,
              'demoBuild':'separate-from-published-sdk','deviceValidation':'not-performed-by-build-script',
              'commercialDistributionApproved':False,'files':{str(path.relative_to(output)):metadata(path) for path in sorted(output.rglob('*')) if path.is_file()}}
    if ios_identity:
        manifest.update(ios_identity)
    if license_files is not None:
        manifest['licenseMetadata'] = license_metadata
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    if args.platform == 'ios':
        # A package is successful only after auditing the signed, merged output.
        try:
            run(['python3',ROOT/'scripts/verify-ios-sdk.py','--package',output,'--error-catalog'],logs/'artifact-audit.json')
        except BaseException:
            (output/'manifest.json').unlink()
            raise
    print(json.dumps({'output':str(output),'sourceCommit':commit,'engineBuildId':identity}), flush=True)


if __name__=='__main__': main()
