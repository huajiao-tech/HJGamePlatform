"""Independent Harmony content stays bound to one immutable HAR/Runtime."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import tarfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from hjgame import bundle, cli, kit, project, runtime


class HarmonyGameToolingTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / 'source'
        self.source.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'Harmony fixture')
        self.git('config', 'user.email', 'harmony-fixture@example.invalid')
        self.lock = dict(androidNdk='28.0.13004108', harmonyNativeSdk='6.0.1.112',
                         harmonyTargetApi=21, harmonyMinimumApi=14, harmonyAbi='arm64-v8a')
        for name, value in {
            'toolchain.lock.json': json.dumps(self.lock),
            'harmony/har/Core.cpp': 'fixed native implementation',
            'game/assets/launcher/Launcher.ts': 'fixed Launcher',
            'game/assets/launcher/Launcher.scene': '[]',
            'game/assets/launcher/Launcher.scene.meta': json.dumps(dict(uuid=runtime.LAUNCHER)),
            'game/assets/launcher.meta': '{}',
            'game/package.json': '{"name":"fixed-runtime-fixture"}',
            'game/settings/features.json': 'fixed Cocos features',
            'game/assets/scripts/Game.ts': 'downloadable game',
            'scripts/hjgame/tool.py': '# fixed producer fixture',
            'scripts/sdk_versions.py': '# producer version fixture',
        }.items():
            self.write(self.source / name, value)
        self.commit = self.commit_source()
        self.export = self.root / 'export'
        self.data = self.export / 'build/harmonyos-next/data'
        for name, value in {
            'main.js': 'fixed bootstrap',
            'src/cc.js': 'fixed Cocos',
            'assets/main/index.js': 'fixed Launcher code',
            'assets/main/cc.config.json': json.dumps(dict(name='main', scenes={'db://assets/launcher/Launcher.scene': 'launcher'})),
            'src/settings.json': json.dumps(dict(assets=dict(projectBundles=['main', 'future-game']), engine=dict(debug=True))),
            'assets/future-game/index.js': 'new independent game',
            'assets/future-game/cc.config.json': json.dumps(dict(name='future-game', deps=[], hasPreloadScript=True,
                scenes={'db://assets/future-game/scenes/Main.scene': 'scene'})),
        }.items():
            self.write(self.data / name, value)
        self.cfg = self.export / 'build/harmonyos-next/proj/cfg.cmake'
        self.write(self.cfg, 'set(COCOS_X_PATH "/fixture/Creator")\nset(USE_AUDIO ON)\nset(USE_SOCKET ON)\n')
        self.sdk_root = self.root / 'sdk'
        self.sdk = self.sdk_root / self.commit / 'harmony/debug'
        self.sdk.mkdir(parents=True)
        self.har = self.sdk / 'game-platform-v2.har'
        self.har.write_bytes(b'owned HAR identity fixture; not an engine binary')
        self.manifest = dict(sourceCommit=self.commit, trackedSourceDirty=False, platform='harmony', variant='debug', sdkVersion='0.4.1', supportedPackageSchemas=[4],
            minimumAPI=14, compileAPI=21, compileSDK='6.0.1.112',
            engineBuildId=runtime.legacy.engine_identity(self.commit, 'harmony', 'debug', self.lock),
            runtimeCompatibility=runtime.legacy.proof(self.source, self.commit, self.export, 'harmony'),
            files={self.har.name: dict(bytes=self.har.stat().st_size, sha256=runtime.legacy.file_sha256(self.har))})
        self.manifest_path = self.sdk / 'manifest.json'
        self.save_manifest()
        self.definition = dict(adapter='core', gameId='future-game', version='1.0.0',
            entryScene='assets/scenes/Main.scene', runtimeSourceCommit=self.commit, minSdkVersion='0.4.1')

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.source), *args], text=True, stderr=subprocess.PIPE).strip()

    def commit_source(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'owned fixture')
        return self.git('rev-parse', 'HEAD')

    def write(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)

    def save_manifest(self):
        self.manifest_path.write_text(json.dumps(self.manifest))

    def verify_sdk(self, definition=None):
        with patch.object(runtime, 'ROOT', self.source):
            return runtime.sdk_manifest(definition or self.definition, 'harmony', sdk_root=self.sdk_root)

    def test_independent_game_uses_a_har_without_preinstalled_game_names(self):
        _, sdk = self.verify_sdk()
        self.assertEqual(runtime.verify_export(sdk, self.definition, self.export, 'harmony'), self.data / 'assets/future-game')
        record = bundle.write_package(self.data / 'assets/future-game', self.definition,
            'harmony', sdk['engineBuildId'], self.root / 'packages')
        with zipfile.ZipFile(record['package']) as archive:
            metadata = json.loads(archive.read('manifest.json'))
        self.assertEqual(metadata['schemaVersion'], 4)
        self.assertNotIn('platform', metadata)
        self.assertEqual(metadata['gameId'], 'future-game')
        self.assertEqual(record['engineBuildId'], sdk['engineBuildId'])
        self.assertNotIn('engineBuildId', metadata)
        self.assertEqual(metadata['runtimeApiVersion'], 1)
        self.assertNotIn('requiredCapabilities', metadata)

    def test_changed_content_keeps_fixed_export_and_new_game_discovery_is_not_a_whitelist(self):
        _, sdk = self.verify_sdk()
        self.write(self.data / 'assets/future-game/index.js', 'resource update with new protocol handling')
        settings = self.data / 'src/settings.json'
        value = json.loads(settings.read_bytes())
        value['assets']['projectBundles'].append('never-preinstalled')
        settings.write_text(json.dumps(value))
        self.write(self.data / 'assets/never-preinstalled/index.js', 'another game')
        runtime.verify_export(sdk, self.definition, self.export, 'harmony')

    def test_game_export_stages_only_frozen_launcher_and_an_independent_game_bundle(self):
        config = project.initialize(self.root / 'new-game', 'never-preinstalled', self.commit)
        sdk = self.fake_installed_sdk()
        with patch.object(runtime, 'ROOT', self.source), patch.dict(os.environ, OHOS_SDK_ROOT=str(sdk)):
            directory, definition, target, evidence = runtime.prepare(config, 'harmony', development=True, sdk_root=self.sdk_root)
        self.assertEqual(definition['gameId'], 'never-preinstalled')
        self.assertEqual((directory / 'assets/launcher/Launcher.ts').read_text(), 'fixed Launcher')
        self.assertFalse((directory / 'assets/scripts').exists())
        self.assertTrue((directory / 'assets/never-preinstalled/scripts/Game.ts').is_file())
        package = json.loads((directory / 'assets/never-preinstalled.meta').read_bytes())
        self.assertEqual(package['userData']['bundleName'], 'never-preinstalled')
        self.assertTrue(package['userData']['isBundle'])
        settings = json.loads((directory / 'hjgame-creator.json').read_bytes())
        self.assertEqual(settings['startScene'], runtime.LAUNCHER)
        self.assertEqual(settings['platform'], 'harmonyos-next')
        self.assertEqual(settings['packages']['harmonyos-next']['apiLevel'], 14)
        self.assertEqual(target['engineBuildId'], self.manifest['engineBuildId'])
        self.assertEqual(evidence['sdkManifestSHA256'], runtime.legacy.file_sha256(self.manifest_path))

    def test_engine_launcher_feature_or_artifact_changes_fail_closed(self):
        _, sdk = self.verify_sdk()
        for path in [self.data / 'main.js', self.data / 'assets/main/index.js', self.cfg]:
            original = path.read_bytes()
            with self.subTest(path=path):
                path.write_bytes(original + b'\nchanged fixed Runtime')
                with self.assertRaisesRegex(ValueError, 'Fixed engine/Launcher/features'):
                    runtime.verify_export(sdk, self.definition, self.export, 'harmony')
                path.write_bytes(original)
        self.har.write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'integrity'):
            self.verify_sdk()

    def test_sdk_requires_exact_source_platform_engine_variant_and_complete_har(self):
        for key, bad in [('platform', 'android'), ('variant', 'release'), ('trackedSourceDirty', True),
                         ('engineBuildId', 'hand-filled'), ('runtimeCompatibility', {}), ('files', {}),
                         ('minimumAPI', 21), ('compileAPI', 14), ('compileSDK', '6.1.1.125')]:
            original = self.manifest[key]
            with self.subTest(key=key):
                self.manifest[key] = bad
                self.save_manifest()
                with self.assertRaises(ValueError):
                    self.verify_sdk()
                self.manifest[key] = original
        self.save_manifest()
        self.assertEqual(self.verify_sdk()[1]['engineBuildId'], self.manifest['engineBuildId'])

    def test_har_inventory_cannot_escape_or_use_symlinks(self):
        self.manifest['files']['../outside'] = dict(bytes=1, sha256='a' * 64)
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, 'safe project-relative'):
            self.verify_sdk()
        self.manifest['files'].pop('../outside')
        self.har.rename(self.sdk / 'original.har')
        self.har.symlink_to('original.har')
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, 'symlinked'):
            self.verify_sdk()

    def test_platform_engine_id_pins_sdk_api_abi_and_keeps_other_platform_ids(self):
        identity = runtime.legacy.engine_identity(self.commit, 'harmony', 'debug', self.lock)
        for key, value in [('harmonyNativeSdk', '6.0.1.113'), ('harmonyTargetApi', 22), ('harmonyMinimumApi', 15)]:
            self.assertNotEqual(identity, runtime.legacy.engine_identity(self.commit, 'harmony', 'debug', dict(self.lock, **{key: value})))
        for key, value in [('harmonyNativeSdk', ''), ('harmonyTargetApi', True), ('harmonyMinimumApi', 22), ('harmonyAbi', 'x86_64')]:
            with self.assertRaises(ValueError):
                runtime.legacy.engine_identity(self.commit, 'harmony', 'debug', dict(self.lock, **{key: value}))
        self.assertEqual(runtime.legacy.engine_identity(self.commit, 'android', 'debug', self.lock),
                         f'cocos-3.8.8-{self.commit[:16]}-android-ndk28.0-debug')
        self.assertEqual(runtime.legacy.engine_identity(self.commit, 'ios', 'release', self.lock),
                         f'cocos-3.8.8-{self.commit[:16]}-ios-arm64-release')

    def test_legacy_verifier_preserves_harmony_native_source_boundary(self):
        runtime.legacy.verify_target(self.source, self.manifest_path, self.commit, self.export, 'harmony', 'debug')
        self.write(self.source / 'game/assets/scripts/new-game.ts', 'new downloadable game logic')
        resource_commit = self.commit_source()
        runtime.legacy.verify_target(self.source, self.manifest_path, resource_commit, self.export, 'harmony', 'debug')
        self.write(self.source / 'harmony/har/Core.cpp', 'changed native ABI')
        native_commit = self.commit_source()
        with self.assertRaisesRegex(ValueError, 'build inputs changed'):
            runtime.legacy.verify_target(self.source, self.manifest_path, native_commit, self.export, 'harmony', 'debug')

    def test_gomoku_uses_the_existing_har_without_android_ios_sound_capabilities(self):
        definition = dict(self.definition, adapter='gomoku-v1', gameId='gomoku', entryScene='assets/scenes/Gomoku.scene')
        _, sdk = self.verify_sdk(definition)
        folder = self.data / 'assets/gomoku'
        self.write(folder / 'index.js', 'gomoku resource code')
        self.write(folder / 'cc.config.json', json.dumps(dict(name='gomoku', deps=[], hasPreloadScript=True,
            scenes={'db://assets/gomoku/scenes/Gomoku.scene': 'scene'})))
        settings_path = self.data / 'src/settings.json'
        settings = json.loads(settings_path.read_bytes())
        settings['assets']['projectBundles'].append('gomoku')
        settings_path.write_text(json.dumps(settings))
        # Imported AudioClips stay in the Bundle; no duplicate stable Native WAVs.
        runtime.stage_native_audio(self.root, definition, folder, 'harmony')
        self.assertFalse((folder / 'sound').exists())
        self.assertEqual(runtime.verify_export(sdk, definition, self.export, 'harmony'), folder)
        record = bundle.write_package(folder, definition, 'harmony', sdk['engineBuildId'], self.root / 'packages')
        self.assertEqual(record['gameId'], 'gomoku')
        self.assertEqual(record['requiredCapabilities'], [])
        for platform in ('android', 'ios'):
            with self.assertRaisesRegex(ValueError, 'Missing Gomoku Native sound'):
                bundle.write_package(folder, definition, platform, 'existing-runtime', self.root / 'packages')

    def test_harmony_requires_audio_and_socket_in_the_actual_pinned_export(self):
        for feature in ('USE_AUDIO', 'USE_SOCKET'):
            with self.subTest(feature=feature):
                self.cfg.write_text('set(USE_AUDIO ON)\nset(USE_SOCKET ON)\n'.replace(feature + ' ON', feature + ' OFF'))
                # Even a matching immutable proof cannot establish absent engine features.
                sdk = dict(self.manifest, runtimeCompatibility=runtime.legacy.proof(self.source, self.commit, self.export, 'harmony'))
                with self.assertRaisesRegex(ValueError, 'standard Cocos audio and WebSocket'):
                    runtime.verify_export(sdk, self.definition, self.export, 'harmony')

    def test_executable_resource_is_rejected(self):
        self.write(self.data / 'assets/future-game/injected.wasm', 'resource containing executable content')
        with self.assertRaisesRegex(ValueError, 'Native package path'):
            bundle.write_package(self.data / 'assets/future-game', self.definition, 'harmony', self.manifest['engineBuildId'], self.root / 'packages')

    def test_pinned_schema4_archives_share_bytes_without_sharing_platform_identity(self):
        folder = self.data / 'assets/future-game'
        records = [
            bundle.write_package(folder, self.definition, platform, 'engine-' + platform, self.root / 'packages')
            for platform in ('android', 'ios', 'harmony')
        ]
        self.assertEqual(len({record['archiveSha256'] for record in records}), 1)
        for record in records:
            self.assertEqual(record['engineBuildId'], 'engine-' + record['platform'])
        with zipfile.ZipFile(records[0]['package']) as archive:
            manifest = json.loads(archive.read('manifest.json'))
        self.assertEqual(manifest['schemaVersion'], 4)
        self.assertEqual(manifest['minSdkVersion'], '0.4.1')
        self.assertNotIn('engineBuildId', manifest)

    def test_harmony_is_explicit_cli_target_without_changing_existing_all(self):
        for operation in ['doctor', 'build']:
            self.assertEqual(cli.parser().parse_args([operation, '--platform', 'harmony']).platform, 'harmony')
            self.assertEqual(cli.parser().parse_args([operation]).platform, 'all')

    def test_alternate_config_is_the_actual_committed_game_input(self):
        game = self.source / 'game'
        config = game / 'game.harmony.config.json'
        self.write(config, json.dumps(self.definition))
        self.write(game / 'game.config.json', 'existing Android/iOS target')
        self.write(game / 'package-lock.json', '{}')
        self.write(game / 'toolchain.lock.json', '{}')
        self.commit_source()
        inputs = runtime.game_inputs(config, self.definition)
        definitions = [item for item in inputs if item['path'].endswith('.config.json')]
        self.assertEqual(definitions, [{'path': config.name, 'sha256': runtime.legacy.file_sha256(config)}])
        runtime.require_committed_inputs(config, inputs)
        self.git('rm', '--cached', '--', 'game/game.harmony.config.json')
        with self.assertRaisesRegex(ValueError, 'ignored or uncommitted: game.harmony.config.json'):
            runtime.require_committed_inputs(config, inputs)

    def test_harmony_resource_config_preserves_fixed_runtime_inputs(self):
        original = runtime.legacy.source_inputs(self.source, self.commit)
        self.write(self.source / 'game/game.harmony.config.json', '{"runtimeSourceCommit":"new-content-target"}')
        resource_commit = self.commit_source()
        self.assertEqual(runtime.legacy.source_inputs(self.source, resource_commit), original)
        self.write(self.source / 'game/unknown-engine-config.json', '{}')
        unknown_commit = self.commit_source()
        self.assertNotEqual(runtime.legacy.source_inputs(self.source, unknown_commit), original)

    def test_harmony_toolkit_does_not_require_other_platform_distributions(self):
        release = self.sdk.parent / 'release'
        release.mkdir()
        (release / self.har.name).write_bytes(self.har.read_bytes())
        manifest = dict(self.manifest, variant='release',
            engineBuildId=runtime.legacy.engine_identity(self.commit, 'harmony', 'release', self.lock))
        self.write(release / 'manifest.json', json.dumps(manifest))
        output = self.root / 'harmony-tools.tar.gz'
        with patch.object(runtime, 'ROOT', self.source), patch.object(project, 'ROOT', self.source):
            result = kit.build(output, self.commit, self.sdk_root, platforms=('harmony',), profile='legacy')
        self.assertEqual(Path(result['archive']), output)
        with tarfile.open(output) as archive:
            names = archive.getnames()
            marker = json.load(archive.extractfile(kit.MARKER))
        for variant in ['debug', 'release']:
            self.assertIn(f'dist/dynamic-sdk/{self.commit}/harmony/{variant}/game-platform-v2.har', names)
        self.assertFalse(any('/android/' in name or '/ios/' in name for name in names if name.startswith('dist/')))
        self.assertEqual(marker['runtimeSourceCommit'], self.commit)

    def test_api26_producer_and_toolkit_keep_the_api21_runtime_snapshot(self):
        compiler = dict(self.lock, harmonyNativeSdk='26.0.0', harmonyTargetApi=26)
        self.write(self.source / 'toolchain.lock.json', json.dumps(compiler))
        self.commit_source()
        release = self.sdk.parent / 'release'
        release.mkdir()
        (release / self.har.name).write_bytes(self.har.read_bytes())
        manifest = dict(self.manifest, variant='release',
            engineBuildId=runtime.legacy.engine_identity(self.commit, 'harmony', 'release', self.lock))
        self.write(release / 'manifest.json', json.dumps(manifest))
        output = self.root / 'api26-tools.tar.gz'
        with patch.object(runtime, 'ROOT', self.source), patch.object(project, 'ROOT', self.source):
            kit.build(output, self.commit, self.sdk_root, platforms=('harmony',), profile='legacy')
        extracted = self.root / 'toolkit'
        extracted.mkdir()
        with tarfile.open(output) as archive:
            archive.extractall(extracted)
        config = project.initialize(self.root / 'api26-game', 'api26-game', self.commit)
        installed = self.fake_installed_sdk(api='26', version='26.0.0.106')
        with patch.object(runtime, 'ROOT', extracted), patch.object(project, 'ROOT', extracted), \
                patch.dict(os.environ, OHOS_SDK_ROOT=str(installed)):
            directory, _, target, _ = runtime.prepare(config, 'harmony', development=True, sdk_root=extracted / 'dist/dynamic-sdk')
            self.assertEqual(json.loads(runtime.git_blob(self.commit, 'toolchain.lock.json')), self.lock)
        self.assertEqual(json.loads((extracted / 'toolchain.lock.json').read_bytes()), compiler)
        settings = json.loads((directory / 'hjgame-creator.json').read_bytes())
        self.assertEqual(settings['packages']['harmonyos-next']['apiLevel'], 14)
        self.assertEqual(target['engineBuildId'], self.manifest['engineBuildId'])

    def test_api26_sdk_identity_records_the_actual_build_and_preserves_its_checks(self):
        compiler = dict(self.lock, harmonyNativeSdk='26.0.0', harmonyTargetApi=26)
        self.write(self.source / 'toolchain.lock.json', json.dumps(compiler))
        self.commit = self.commit_source()
        self.definition['runtimeSourceCommit'] = self.commit
        self.sdk = self.sdk_root / self.commit / 'harmony/debug'
        self.sdk.mkdir(parents=True)
        self.har = self.sdk / 'game-platform-v2.har'
        self.har.write_bytes(b'API26 HAR identity fixture')
        self.manifest_path = self.sdk / 'manifest.json'
        self.manifest.update(sourceCommit=self.commit, compileAPI=26,
            runtimeCompatibility=runtime.legacy.proof(self.source, self.commit, self.export, 'harmony'),
            files={self.har.name: dict(bytes=self.har.stat().st_size, sha256=runtime.legacy.file_sha256(self.har))})
        for version in ('26.0.0.105', '26.0.0.106'):
            with self.subTest(version=version):
                self.manifest.update(compileSDK=version, engineBuildId=runtime.legacy.engine_identity(self.commit, 'harmony', 'debug',
                    runtime.legacy.harmony_toolchain(compiler, version)))
                self.save_manifest()
                self.assertEqual(self.verify_sdk()[1]['compileSDK'], version)
                runtime.legacy.verify_target(self.source, self.manifest_path, self.commit, self.export, 'harmony', 'debug')
        self.manifest['compileSDK'] = '26.0.0.105'
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, 'identity'):
            self.verify_sdk()

    def fake_installed_sdk(self, api='21', version='6.0.1.112'):
        sdk = self.root / 'installed-sdk'
        self.write(sdk / 'native/build/cmake/ohos.toolchain.cmake', 'owned compiler fixture')
        for component in ['native', 'ets']:
            self.write(sdk / component / 'oh-uni-package.json', json.dumps(dict(apiVersion=api, version=version)))
        return sdk

    def test_creator_configuration_uses_minimum_api_and_rejects_wrong_compiler(self):
        sdk = self.fake_installed_sdk()
        with patch.dict(os.environ, OHOS_SDK_ROOT=str(sdk)):
            settings = runtime.harmony_creator_settings(self.lock, 'release')
            self.assertEqual(settings['platform'], 'harmonyos-next')
            self.assertFalse(settings['debug'])
            package = settings['packages']['harmonyos-next']
            self.assertEqual(package['apiLevel'], 14)
            self.assertEqual(package['appABIs'], ['arm64-v8a'])
            self.assertEqual(package['jsEngine'], 'JSVM')
            self.write(sdk / 'native/oh-uni-package.json', json.dumps(dict(apiVersion='24', version='6.1.1.125')))
            with self.assertRaisesRegex(ValueError, 'compile API'):
                runtime.harmony_creator_settings(self.lock)

    def test_api26_accepts_different_sdk_builds_without_matching_the_runtime_sdk(self):
        compiler = dict(self.lock, harmonyNativeSdk='26.0.0', harmonyTargetApi=26)
        for version in ('26.0.0.105', '26.0.0.106'):
            with self.subTest(version=version):
                sdk = self.fake_installed_sdk(api='26', version=version)
                with patch.dict(os.environ, OHOS_SDK_ROOT=str(sdk)):
                    _, actual = runtime.harmony_compiler(compiler)
                    self.assertEqual(actual['harmonyNativeSdk'], version)
                    settings = runtime.harmony_creator_settings(self.lock, 'release', compiler)
                    self.assertEqual(settings['packages']['harmonyos-next']['apiLevel'], 14)
        with patch.dict(os.environ, OHOS_SDK_ROOT=str(self.fake_installed_sdk())):
            with self.assertRaisesRegex(ValueError, 'compile API: 26'):
                runtime.harmony_creator_settings(self.lock, 'release', compiler)


if __name__ == '__main__':
    unittest.main()
