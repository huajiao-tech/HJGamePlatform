#!/usr/bin/env python3
"""Build V2 HAR locally. Patches an isolated Creator copy, never the installed editor."""
from __future__ import annotations
import argparse
from sdk_versions import read_public
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import public_license_metadata
import re
import shutil
import subprocess
import sys
import tarfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
from hjgame.errors import check as check_error_catalog
from hjgame.runtime import UNUSED_HARMONY_HAR_SOURCES
check_error_catalog()

WORK = ROOT/'work'
RUNTIME = WORK/'harmony-runtime'
NATIVE = RUNTIME/'native/engine/harmonyos-next'
DIST = ROOT/'dist/harmony'
PUBLIC_PACKAGE_NAME = 'hjgame-platform'
PUBLIC_REPOSITORY = 'https://github.com/huajiao-tech/HJGamePlatform'

def run(command: list[str], log: Path, cwd: Path = ROOT, successful: tuple[int,...] = (0,), env=None):
    with log.open('w') as output:
        result = subprocess.run(command,cwd=cwd,stdout=output,stderr=subprocess.STDOUT,env=env or os.environ.copy(),check=False)
    if result.returncode not in successful: raise RuntimeError(f'{Path(command[0]).name} exited {result.returncode}; see {log}')


def public_source_link(source_url: str | None) -> tuple[str, str | None]:
    commit = os.environ.get('GAME_PLATFORM_PUBLIC_SOURCE_COMMIT')
    if commit is not None and not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('GAME_PLATFORM_PUBLIC_SOURCE_COMMIT must be a full lowercase Git commit')
    if source_url:
        address = urlsplit(source_url)
        if (address.scheme != 'https' or not address.hostname or address.username is not None
                or any(char.isspace() or char in '<>' for char in source_url)):
            raise ValueError('--source-url must be an HTTPS URL without credentials')
        return source_url, commit
    if commit is None:
        raise ValueError('Set GAME_PLATFORM_PUBLIC_SOURCE_COMMIT to link the companion source ZIP, or use --source-url')
    return f'game-platform-{read_public(ROOT)}-{commit[:8]}.zip', commit


def stage_public_package(module: Path, license_files: dict[str, bytes], source_link: str,
                         source_commit: str | None) -> tuple[dict, dict[str, bytes]]:
    project_license = public_license_metadata.PROJECT_LICENSE
    billiards_license = public_license_metadata.BILLIARDS_LICENSE
    fields = {
        'name': PUBLIC_PACKAGE_NAME,
        'description': 'HarmonyOS SDK for embedding multiplayer games and connecting self-hosted game services.',
        'author': {'name': 'Game Platform contributors', 'url': f'{PUBLIC_REPOSITORY}/issues'},
        'repository': PUBLIC_REPOSITORY,
        'license': f'{billiards_license} AND {project_license}',
    }
    package_path = module/'oh-package.json5'
    package = json.loads(package_path.read_text(encoding='utf-8'))
    package.update(fields)
    package_path.write_text(json.dumps(package, indent=2)+'\n', encoding='utf-8')
    commit_line = f'源码提交 `{source_commit}`。\n' if source_commit else ''
    readme = (
        '# HJGamePlatform Harmony SDK\n\n'
        '通过 OHPM 安装时，使用 `ohpm install hjgame-platform`。'
        'ArkTS 从 `hjgame-platform` 引入所需接口。\n\n'
        f'作者 Game Platform contributors。桌球 C++ 内核采用 `{billiards_license}`，'
        f'项目中标记 `{project_license}` 的源码沿用该许可。正文与署名见 [LICENSE](LICENSE)。\n\n'
        f'[对应源码与构建说明](<{source_link}>)。{commit_line}\n'
        '公开分发时须提供同一候选的完整对应源码和构建脚本。libcocos.so 编入桌球内核和 Creator 专用片段，'
        '分发前需确认这些片段的授权与 GPLv3 兼容。源码中的 `LICENSE-SCOPE.md` 记录适用范围。\n'
        '版本变更见 [CHANGELOG.md](CHANGELOG.md)。第三方组件沿用各自条款。运行时声明见 '
        '[THIRD_PARTY_NOTICES.txt](src/main/resources/rawfile/Resources/THIRD_PARTY_NOTICES.txt)。\n'
        '宿主接口见 [API.md](API.md)。个人信息处理及宿主接入要求见 [PRIVACY.md](PRIVACY.md)。\n'
    )
    documents = {
        'LICENSE': b'\n\n'.join(
            license_files[name] for name in ('NOTICE', *public_license_metadata.BILLIARDS_FILES, 'LICENSE')
        ),
        'README.md': readme.encode('utf-8'),
        'CHANGELOG.md': (ROOT/'harmony/har/CHANGELOG.md').read_bytes(),
        'API.md': (ROOT/'docs/integration/harmony-api.md').read_bytes(),
    }
    for name, content in documents.items():
        (module/name).write_bytes(content)
    return fields, documents


def verify_public_build_paths(package: tarfile.TarFile) -> None:
    local_path = re.compile(rb'/Users/[^/\x00\s]+/|/home/[^/\x00\s]+/')
    for member in package:
        if member.isfile() and local_path.search(package.extractfile(member).read()):
            raise RuntimeError(f'Public HAR contains a build-machine path: {member.name}')


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--variant',choices=('debug','release'),default='debug')
    parser.add_argument('--source-url', help='HTTPS URL for the source bundle referenced in the public HAR README')
    args=parser.parse_args()
    try:
        license_files = public_license_metadata.load('harmony-sdk') if public_license_metadata.enabled() else None
        if license_files is not None:
            source_link, source_archive_commit = public_source_link(args.source_url)
        elif args.source_url:
            raise ValueError('--source-url requires GAME_PLATFORM_PUBLIC_DISTRIBUTION=1')
    except (OSError, ValueError) as error:
        parser.error(str(error))
    WORK.mkdir(exist_ok=True)
    original = Path(os.environ.get('COCOS_CREATOR',Path('/Applications/CocosCreator.app/Contents/MacOS/CocosCreator'))).resolve()
    sdk = Path(os.environ.get('OHOS_SDK_ROOT','/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony')).resolve()
    # Keep hvigor paired with the locked Harmony SDK; PATH may contain an older CLI distribution.
    hvigor = os.environ.get('HVIGORW') or '/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin/hvigorw'
    node = Path(os.environ.get('DEVECO_NODE','/Applications/DevEco-Studio.app/Contents/tools/node/bin'))
    if not original.is_file() or not (sdk/'native/build/cmake/ohos.toolchain.cmake').is_file() or not Path(hvigor).is_file():
        raise RuntimeError('Creator, Harmony SDK or hvigor missing; configure COCOS_CREATOR/OHOS_SDK_ROOT/HVIGORW')
    lock = json.loads((ROOT/'toolchain.lock.json').read_text())
    patch = ROOT/'harmony/har/creator-3.8.8-harmony.patch'
    patch_sha = hashlib.sha256(patch.read_bytes()).hexdigest()
    if lock.get('cocosCreator') != '3.8.8' or lock.get('harmonyRuntimePatch',{}).get('sha256') != patch_sha:
        raise RuntimeError('Creator/Harmony runtime patch lock mismatch')
    from hjgame.runtime import disable_harmony_spine, harmony_compiler, harmony_creator_settings, verify_harmony_without_spine
    sdk, compiler = harmony_compiler(lock)
    app = original.parents[2]
    isolated = WORK/'harmony-tools/CocosCreator.app'; isolated.parent.mkdir(parents=True,exist_ok=True)
    stamp = isolated.parent/'source.json'
    identity = {'source':str(app),'patch':patch_sha,'engine':lock['cocosEngineRevision'],
        'extra':hashlib.sha256((ROOT/'scripts/patch-cocos-harmony-xcomponent.py').read_bytes()+
            (ROOT/'harmony/har/HarmonyRuntimeTLS.h').read_bytes()+
            (ROOT/'harmony/har/HarmonySurfaceLease.h').read_bytes()+
            (ROOT/'harmony/har/HarmonyRenderCoordinator.h').read_bytes()+
            (ROOT/'harmony/har/HarmonyGraphicsObserver.h').read_bytes()+
            (ROOT/'harmony/har/HarmonyEglTransactions.h').read_bytes()).hexdigest()}
    if isolated.exists() and (not stamp.exists() or json.loads(stamp.read_text()) != identity):
        backup = isolated.with_name('CocosCreator.previous-' + hashlib.sha256(stamp.read_bytes() if stamp.exists() else b'unknown').hexdigest()[:12] + '.app')
        if backup.exists(): raise RuntimeError('Preserved isolated editor backup already exists; inspect before rebuilding')
        isolated.rename(backup)
    if not isolated.exists():
        # macOS APFS clone copies share storage, not mutable inodes. Fallback is a real copy.
        result = subprocess.run(['cp','-cR',str(app),str(isolated)],check=False) if sys.platform == 'darwin' else None
        if result is None or result.returncode:
            if isolated.exists(): shutil.rmtree(isolated)
            shutil.copytree(app,isolated,symlinks=True)
        stamp.write_text(json.dumps(identity,indent=2)+'\n')
    creator = isolated/'Contents/MacOS/CocosCreator'
    env = os.environ.copy(); env['COCOS_CREATOR'] = str(creator); env['OHOS_SDK_ROOT'] = str(sdk)
    env['HJGAME_VARIANT'] = args.variant; env['HJGAME_HARMONY_PROJECT'] = str(RUNTIME); env['DEVECO_SDK_HOME'] = str(sdk.parents[1]); env['PATH'] = str(node)+os.pathsep+env['PATH']
    run([sys.executable,str(ROOT/'scripts/patch-cocos-harmony-xcomponent.py'),str(isolated)],WORK/'harmony-editor-patch.log',env=env)
    from cocos_audio_adapter import stage_engine_scripts
    audio_script_inputs = stage_engine_scripts(isolated/'Contents/Resources/resources/3d/engine')
    config = harmony_creator_settings(lock,args.variant)
    # SDK export contains only the immutable Launcher. Games are separate downloadable Bundles.
    RUNTIME.mkdir(parents=True, exist_ok=True)
    for folder in ('settings',): shutil.copytree(ROOT/'game'/folder,RUNTIME/folder,dirs_exist_ok=True)
    if license_files is not None:
        disable_harmony_spine(RUNTIME)
    shutil.copy2(ROOT/'game/package.json',RUNTIME/'package.json')
    shutil.copy2(ROOT/'game/tsconfig.json',RUNTIME/'tsconfig.json')
    assets=RUNTIME/'assets'; assets.mkdir(exist_ok=True)
    shutil.copytree(ROOT/'game/assets/launcher',assets/'launcher',dirs_exist_ok=True)
    shutil.copy2(ROOT/'game/assets/launcher.meta',assets/'launcher.meta')
    config_path = WORK/'cocos-build-harmony.json';config_path.write_text(json.dumps(config,indent=2)+'\n')
    template = isolated/'Contents/Resources/resources/3d/engine/templates/harmonyos-next'
    module = NATIVE/'entry/src/main/module.json5'
    if module.exists(): shutil.copy2(template/'entry/src/main/module.json5',module)
    export_log=WORK/'cocos-harmony-export.log'
    run([str(creator),'--project',str(RUNTIME),'--build',f'configPath={config_path}'],export_log,successful=(36,),env=env)
    if 'build Task (harmonyos-next) Finished' not in export_log.read_text(errors='replace'): raise RuntimeError('Incomplete Creator Harmony export')
    if not any('hjGameCocosAudioState' in path.read_text(errors='replace') for path in (RUNTIME/'build/harmonyos-next/data').rglob('*.js')):
        raise RuntimeError('Exported Harmony Cocos engine lacks the pinned audio playback policy adapter')
    if license_files is not None:
        verify_harmony_without_spine(RUNTIME)
    export_spec=importlib.util.spec_from_file_location('harmony_export_compat',ROOT/'scripts/dynamic-runtime-compatibility.py')
    export_compat=importlib.util.module_from_spec(export_spec);export_spec.loader.exec_module(export_compat)
    source_commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    runtime_proof=export_compat.proof(ROOT,source_commit,RUNTIME,'harmony')
    (WORK/'harmony-runtime-export-proof.json').write_text(json.dumps(runtime_proof,indent=2)+'\n')
    run(['bash',str(ROOT/'scripts/typecheck-game.sh'),str(RUNTIME)],WORK/'harmony-game-typecheck.log',env=env)
    # Creator preserves native-project edits across exports. Restore the locked
    # facade too, so an older staged bind signature cannot survive in the HAR.
    for relative in ('entry/src/main/ets/pages/index.ets', 'entry/src/main/cpp/types/libcocos/index.d.ets'):
        shutil.copy2(template/relative, NATIVE/relative)
    run([sys.executable,str(ROOT/'scripts/prepare-harmony-har.py')],WORK/'harmony-prepare.log',env=env)
    if license_files is not None:
        package_fields, package_documents = stage_public_package(
            NATIVE/'entry', license_files, source_link, source_archive_commit)
    else:
        for name in ('LICENSE', 'README.md', 'CHANGELOG.md', 'API.md'):
            (NATIVE/'entry'/name).unlink(missing_ok=True)
        package_fields, package_documents = {}, {}
    privacy = (ROOT/'docs/integration/harmony-sdk-privacy.md').read_bytes()
    (NATIVE/'entry/PRIVACY.md').write_bytes(privacy)
    package_documents['PRIVACY.md'] = privacy
    run([hvigor,'--mode','module','-p','module=billiardshar@default','-p','product=default','-p',f'buildMode={args.variant}','assembleHar','--no-daemon'],
        WORK/'cocos-har-build.log',NATIVE,env=env)
    outputs=list((NATIVE/'entry/build/default/outputs/default').glob('*.har'))
    if len(outputs)!=1: raise RuntimeError('Expected exactly one built HAR')
    source=outputs[0]
    with tarfile.open(source,'r:gz') as package:
        names=set(package.getnames())
        required={'package/src/main/ets/GameViewLayout.ets','package/src/main/ets/ErrorCatalogGenerated.ets','package/Index.ets','package/src/main/ets/GamePlatformV2.ets',
          'package/src/main/ets/pages/index.ets','package/src/main/ets/HostTextInput.ets','package/src/main/ets/HostMediaOverlays.ets',
          'package/src/main/ets/PlatformHTTP.ets','package/src/main/ets/PlatformConfiguration.ets',
          'package/src/main/ets/BilliardsSession.ets','package/src/main/ets/PlatformContent.ets',
          'package/src/main/ets/PlatformZip.ets','package/src/main/ets/LocalGameDelivery.ets',
          'package/src/main/ets/workers/cocos_worker.ets','package/libs/arm64-v8a/libcocos.so',
          'package/src/main/resources/rawfile/Resources/assets/main/index.js',
          'package/src/main/resources/rawfile/Resources/sdk-manifest.json',
          'package/src/main/resources/rawfile/Resources/THIRD_PARTY_NOTICES.txt'}
        required.update(f'package/{name}' for name in package_documents)
        if package_fields:
            required.add('package/oh-package.json5')
        if any('BilliardsSocketBridge' in name or name.endswith('/socket.js') for name in names): raise RuntimeError('Legacy game-specific transport in HAR')
        unused_sources = names.intersection(f'package/{source}' for source in UNUSED_HARMONY_HAR_SOURCES)
        if unused_sources:
            raise RuntimeError(f'HAR contains unused ArkTS sources: {sorted(unused_sources)}')
        if required-names: raise RuntimeError(f'HAR missing required entries: {sorted(required-names)}')
        permissions = json.load(package.extractfile('package/src/main/module.json'))['module']['requestPermissions']
        if permissions != [{'name': 'ohos.permission.INTERNET'}]:
            raise RuntimeError('HAR must declare only INTERNET')
        native = package.extractfile('package/libs/arm64-v8a/libcocos.so').read()
        if any(symbol in native for symbol in (b'OH_Sensor_Subscribe', b'OH_Sensor_Unsubscribe', b'libohsensor.so')):
            raise RuntimeError('HAR still contains native sensor subscriptions')
        polyfill = package.extractfile('package/src/main/ets/cocos/oh-adapter/sys-ability-polyfill.ets').read()
        if b"@ohos.net.connection" in polyfill or b"globalThis.getNetworkType" in polyfill:
            raise RuntimeError('HAR still contains system network status queries')
        for name, content in package_documents.items():
            if package.extractfile(f'package/{name}').read() != content:
                raise RuntimeError(f'HAR package document differs from build input: {name}')
        notice = 'src/main/resources/rawfile/Resources/THIRD_PARTY_NOTICES.txt'
        if package.extractfile(f'package/{notice}').read() != (NATIVE/'entry'/notice).read_bytes():
            raise RuntimeError('HAR third-party notices differ from the staged build input')
        if package_fields:
            metadata = json.load(package.extractfile('package/oh-package.json5'))
            if any(metadata.get(name) != value for name, value in package_fields.items()):
                raise RuntimeError('HAR public package metadata differs from build input')
            verify_public_build_paths(package)
        if any('test-server-root' in name for name in names): raise RuntimeError('Legacy fixed certificate in HAR')
        facade = package.extractfile('package/src/main/cpp/types/libcocos/index.d.ets').read().decode()
        if facade.count('export const bindXComponent:') != 1 or \
          'export const bindXComponent: (component: object, sessionGeneration: number, mountToken: string) => boolean;' not in facade or \
          facade.count('export const sealSurfaceBinding:') != 1 or \
          any(facade.count('export const ' + name + ':') != 1 for name in ('authorizeMount', 'revokeMount', 'armPresent', 'requestRuntimeReset')):
            raise RuntimeError('HAR native facade is stale or duplicated')
        manifest=json.load(package.extractfile('package/src/main/resources/rawfile/Resources/sdk-manifest.json'))
        if any(name.endswith('/platform-environments.json') for name in names):
            raise RuntimeError('HAR contains an obsolete platform environment table')
        game=package.extractfile('package/src/main/resources/rawfile/Resources/assets/main/index.js').read()
        if any(marker in game for marker in (b'EmbeddingProbe',b'BilliardsSound',b'GameAudio')): raise RuntimeError('SDK Launcher contains game scripts')
        if manifest.get('hostContract')!=2 or manifest.get('minimumAPI')!=14 or manifest.get('soundCapability') is not True or \
          manifest.get('compileOnly') is not False or manifest.get('sdkVersion') != read_public(ROOT) or manifest.get('launcherSHA256')!=hashlib.sha256(game).hexdigest():
            raise RuntimeError('HAR resource/configuration pairing mismatch')
    DIST.mkdir(parents=True,exist_ok=True); target=DIST/'game-platform-v2.har';shutil.copy2(source,target)
    from hjgame.errors import verify_artifact
    verify_artifact(target, 'harmony')
    sha=hashlib.sha256(target.read_bytes()).hexdigest()
    (DIST/'game-platform-v2.har.sha256').write_text(f'{sha}  {target.name}\n')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    dirty=bool(subprocess.check_output(['git','status','--porcelain','--untracked-files=all'],cwd=ROOT,text=True).strip())
    compat_spec=importlib.util.spec_from_file_location('harmony_compat',ROOT/'scripts/dynamic-runtime-compatibility.py')
    compat=importlib.util.module_from_spec(compat_spec);compat_spec.loader.exec_module(compat)
    native_spec=importlib.util.spec_from_file_location('harmony_contract',ROOT/'scripts/hjgame/native_contract.py')
    native_contract=importlib.util.module_from_spec(native_spec);native_spec.loader.exec_module(native_contract)
    read=lambda name: (ROOT/name).read_bytes()
    provenance={'schemaVersion':1,'sourceCommit':commit,'sourceDirty':dirty,'trackedSourceDirty':dirty,
       'sdkVersion':read_public(ROOT),'supportedPackageSchemas':[4],'hostContract':2,'platform':'harmony','variant':args.variant,
       'minimumAPI':14,'compileAPI':lock['harmonyTargetApi'],'compileSDK':compiler['harmonyNativeSdk'],
       'engineBuildId':compat.engine_identity(commit,'harmony',args.variant,compiler),
       'runtimeCompatibility':runtime_proof,
       'audioScriptInputs':audio_script_inputs,
       'nativeContracts':{'game.billiards.core':native_contract.describe(read)},
       'files':{'game-platform-v2.har':{'bytes':target.stat().st_size,'sha256':sha}},
       'sdkDistributionVersion':manifest.get('sdkDistributionVersion'),'runtimePatchSHA256':patch_sha,'runtimeValidated':False}
    if license_files is not None:
        provenance['creatorFeatures'] = {'spine': False}
        provenance['licenseMetadata'] = public_license_metadata.stage(DIST, 'harmony-sdk', license_files)
        provenance['files'].update({f'licenses/{name}': public_license_metadata.digest(data) for name, data in license_files.items()})
        path = public_license_metadata.MANIFEST_PATH
        provenance['files'][path] = public_license_metadata.digest((DIST/path).read_bytes())
    (DIST/'manifest.json').write_text(json.dumps(provenance,indent=2)+'\n')
    canonical=ROOT/'dist/dynamic-sdk'/commit/'harmony'/args.variant;canonical.mkdir(parents=True,exist_ok=True)
    shutil.copy2(target,canonical/target.name)
    if license_files is not None:
        shutil.copytree(DIST/'licenses',canonical/'licenses',dirs_exist_ok=True)
    shutil.copy2(DIST/'manifest.json',canonical/'manifest.json')
    print(f'HAR built: {target}; runtime/device verification remains required; sourceDirty={dirty}')
if __name__=='__main__': main()
