#!/usr/bin/env python3
"""Behavioral gates for resource-only releases against a published Runtime."""
import base64
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from catalog_test_fixture import install_test_identity

spec = importlib.util.spec_from_file_location('packages', Path(__file__).with_name('build-dynamic-packages.py'))
packages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packages)
runtime = packages.runtime


class RuntimeCompatibilityTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / 'source'
        self.source.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.email', 'runtime-test@example.invalid')
        self.git('config', 'user.name', 'Runtime test')
        for name in ('toolchain.lock.json', 'android/Core.cpp', 'game/settings/features.json', 'game/assets/launcher/Launcher.ts',
                     'game/assets/launcher.meta', 'game/assets/scripts/Game.ts', 'assets/audio/cue.wav', 'tests/game-fixtures/core-smoke/Smoke.ts'):
            path = self.source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('initial')
        self.toolchain = {'androidNdk': '28.0.13004108'}
        (self.source / 'toolchain.lock.json').write_text(json.dumps(self.toolchain))
        self.runtime_commit = self.commit()
        self.project = self.root / 'export'
        data = self.project / 'build/android/data'
        for name, contents in {
            'main.js': 'fixed boot', 'src/cc.js': 'fixed engine', 'assets/main/index.js': 'fixed Launcher',
            'assets/main/cc.config.json': json.dumps(dict(name='main', scenes={'db://assets/launcher/Launcher.scene': 'uuid'}, hasPreloadScript=True)),
            'assets/main/import/scene.json': '[]',
            'assets/billiards/cc.config.json': json.dumps(dict(name='billiards', scenes={'db://assets/billiards/scenes/EmbeddingProbe.scene': 'uuid'}, deps=[], hasPreloadScript=True)),
            'assets/billiards/index.js': 'game v1', 'assets/billiards/import/scene.json': '[]',
            'src/settings.json': json.dumps({'launch': {'launchScene': 'db://assets/launcher/Launcher.scene'},
                                             'assets': {'projectBundles': ['internal', 'billiards', 'main']}, 'engine': {'debug': True}}),
        }.items():
            path = data / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(contents)
        meta = self.project / 'assets/launcher/Launcher.scene.meta'
        meta.parent.mkdir(parents=True)
        meta.write_text('{"importer":"scene"}')
        cfg = self.project / 'build/android/proj/cfg.cmake'
        cfg.parent.mkdir(parents=True)
        cfg.write_text('set(COCOS_X_PATH "/pinned/editor")\nset(USE_NEW_FEATURE OFF)\n')
        self.sdk = self.root / 'sdk'
        self.sdk.mkdir()
        self.manifest = dict(sourceCommit=self.runtime_commit, trackedSourceDirty=False, platform='android', variant='debug',
                             sdkVersion='0.4.1', supportedPackageSchemas=[4],
                             engineBuildId=runtime.engine_identity(self.runtime_commit, 'android', 'debug', self.toolchain),
                             runtimeCompatibility=runtime.proof(self.source, self.runtime_commit, self.project, 'android'), files={})
        for name in ('cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client'):
            path = self.sdk / f'{name}-debug.aar'
            path.write_bytes(b'fixed ' + name.encode())
            self.manifest['files'][path.name] = dict(bytes=path.stat().st_size, sha256=runtime.file_sha256(path))
        self.manifest_path = self.sdk / 'manifest.json'
        self.save_manifest()

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.source), *args], stderr=subprocess.DEVNULL, text=True).strip()

    def commit(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'test input')
        return self.git('rev-parse', 'HEAD')

    def save_manifest(self):
        self.manifest_path.write_text(json.dumps(self.manifest))

    def verify(self, commit=None):
        return runtime.verify_target(self.source, self.manifest_path, commit or self.runtime_commit, self.project, 'android', 'debug')

    def test_resource_commit_can_target_existing_runtime_and_package_engine_stays_fixed(self):
        (self.source / 'game/assets/scripts/Game.ts').write_text('new game code')
        (self.source / 'assets/audio/cue.wav').write_text('new sound')
        game_commit = self.commit()
        self.assertNotEqual(game_commit, self.runtime_commit)
        self.verify(game_commit)
        (self.project / 'hjgame-source.json').write_text(json.dumps(dict(sourceCommit=game_commit, dirtyProbe=False, platform='android', variant='debug')))
        with patch.object(packages, 'ROOT', self.source), patch.object(packages, 'clean_commit', return_value=game_commit), contextlib.redirect_stdout(io.StringIO()):
            packages.package(self.project, '2.0.0', self.root / 'packages', sdk_manifest=self.manifest_path)
        records = json.loads((self.root / 'packages/packages-android-debug-2.0.0.json').read_text())
        self.assertEqual(records[0]['gameSourceCommit'], game_commit)
        self.assertEqual(records[0]['runtimeSourceCommit'], self.runtime_commit)
        self.assertEqual(records[0]['engineBuildId'], self.manifest['engineBuildId'])
        with zipfile.ZipFile(records[0]['package']) as archive:
            manifest = json.loads(archive.read('manifest.json'))
        self.assertEqual(manifest['schemaVersion'], 4)
        self.assertEqual(manifest['minSdkVersion'], '0.4.1')
        self.assertNotIn('engineBuildId', manifest)

    def test_native_launcher_features_toolchain_and_unknown_input_changes_require_new_sdk(self):
        for name in ('android/Core.cpp', 'game/assets/launcher/Launcher.ts', 'game/assets/launcher.meta',
                     'game/settings/features.json', 'toolchain.lock.json', 'new-native-file.cpp'):
            with self.subTest(name=name):
                path = self.source / name
                existed = path.exists()
                before = path.read_bytes() if existed else None
                path.write_text('incompatible change')
                commit = self.commit()
                with self.assertRaisesRegex(ValueError, 'build inputs changed'):
                    self.verify(commit)
                if existed:
                    path.write_bytes(before)
                else:
                    path.unlink()
                self.commit()

    def test_actual_fixed_export_change_blocks_even_when_source_proof_matches(self):
        for relative in ('data/src/cc.js', 'data/assets/main/index.js', 'proj/cfg.cmake', 'data/src/settings.json'):
            with self.subTest(relative=relative):
                path = self.project / 'build/android' / relative
                before = path.read_bytes()
                if path.suffix == '.json':
                    value = json.loads(before)
                    value['engine']['debug'] = False
                    path.write_text(json.dumps(value))
                else:
                    path.write_bytes(before + b'\nnew feature')
                with self.assertRaisesRegex(ValueError, 'Fixed engine/Launcher/Native features'):
                    self.verify()
                path.write_bytes(before)

    def test_game_bytes_and_dynamic_bundle_discovery_do_not_change_fixed_export(self):
        (self.project / 'build/android/data/assets/billiards/index.js').write_text('game v2')
        settings = self.project / 'build/android/data/src/settings.json'
        value = json.loads(settings.read_bytes())
        value['assets']['projectBundles'].insert(1, 'contract-fixture')
        settings.write_text(json.dumps(value))
        self.verify()

    def test_no_hand_filled_engine_or_missing_build_proof(self):
        for field in ('runtimeCompatibility', 'engineBuildId'):
            with self.subTest(field=field):
                before = self.manifest.pop(field)
                self.save_manifest()
                with self.assertRaises(ValueError):
                    self.verify()
                self.manifest[field] = before
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, 'published SDK manifest'):
            runtime.verify_target(self.source, None, self.runtime_commit, self.project, 'android', 'debug')

    def test_wrong_platform_variant_dirty_source_and_artifact_tampering(self):
        for field, value in (('platform', 'ios'), ('variant', 'release'), ('trackedSourceDirty', True)):
            with self.subTest(field=field):
                before = self.manifest[field]
                self.manifest[field] = value
                self.save_manifest()
                with self.assertRaises(ValueError):
                    self.verify()
                self.manifest[field] = before
        self.save_manifest()
        (self.sdk / 'cocos-core-debug.aar').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'artifact hash mismatch'):
            self.verify()

    def test_artifact_path_traversal_missing_file_and_symlink_rejected(self):
        for relative in ('../escape', '/absolute', 'a//b', 'a\\b'):
            with self.subTest(relative=relative):
                self.manifest['files'][relative] = dict(bytes=1, sha256='0' * 64)
                self.save_manifest()
                with self.assertRaisesRegex(ValueError, 'Unsafe'):
                    self.verify()
                del self.manifest['files'][relative]
        self.save_manifest()
        file = self.sdk / 'cocos-core-debug.aar'
        before = file.read_bytes()
        file.unlink()
        with self.assertRaisesRegex(ValueError, 'missing or symlinked'):
            self.verify()
        target = self.root / 'linked.aar'
        target.write_bytes(before)
        file.symlink_to(target)
        with self.assertRaisesRegex(ValueError, 'missing or symlinked'):
            self.verify()

    def test_cross_platform_source_proof_is_not_built_from_working_tree(self):
        (self.source / 'android/Core.cpp').write_text('uncommitted incompatible change')
        # Proof is for the exact Git tree, never a dirty tree accidentally stamped
        # with HEAD. The package entry separately enforces a clean source tree.
        self.assertEqual(runtime.source_inputs(self.source, self.runtime_commit), self.manifest['runtimeCompatibility']['sourceInputs'])

    def test_watermelon_resource_update_keeps_existing_runtime_source_proof(self):
        scripts = self.source / 'cocos-watermelon/assets/scripts'
        scripts.mkdir(parents=True)
        (scripts / 'Game.ts').write_text('updated independent game code')
        (self.source / 'cocos-watermelon/game.harmony.config.json').write_text('{"version":"0.1.1"}')
        game_commit = self.commit()
        self.assertEqual(runtime.source_inputs(self.source, game_commit), self.manifest['runtimeCompatibility']['sourceInputs'])
        self.verify(game_commit)

    def test_engine_identity_uses_the_target_commit_toolchain(self):
        with patch.object(packages, 'ROOT', self.source):
            original = packages.engine_identity(self.runtime_commit, 'android', 'debug')
            self.assertIn('-android-ndk28.0-', original)
            (self.source / 'toolchain.lock.json').write_text('{"androidNdk":"23.1.7779620"}')
            self.assertEqual(packages.engine_identity(self.runtime_commit, 'android', 'debug'), original)
            changed = self.commit()
            self.assertIn('-android-ndk23.1-', packages.engine_identity(changed, 'android', 'debug'))
        self.manifest['engineBuildId'] = original.replace('-ndk28.0-', '-ndk23.1-')
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, 'engine identity'):
            self.verify()

    def test_engine_identity_rejects_missing_or_invalid_ndk(self):
        for toolchain in ({}, {'androidNdk': '28'}, {'androidNdk': '../28.0.1'}, {'androidNdk': 28}, None):
            with self.subTest(toolchain=toolchain), self.assertRaisesRegex(ValueError, 'exact Android NDK'):
                runtime.engine_identity(self.runtime_commit, 'android', 'debug', toolchain)


class CatalogChannelTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.key = install_test_identity(self, self.root)
        self.records = []
        for platform, source in [('android', 'a' * 40), ('ios', 'b' * 40)]:
            engine = runtime.engine_identity('c' * 40, platform, 'debug', {'androidNdk': '28.0.13004108'})
            manifest = dict(schemaVersion=4, gameId='billiards', version='2.0.0',
                            entryScene='EmbeddingProbe', runtimeApiVersion=1, bundleName='billiards',
                            minSdkVersion='0.4.1', files=[])
            package = self.root / f'{platform}.zip'
            with zipfile.ZipFile(package, 'w') as archive:
                archive.writestr('manifest.json', json.dumps(manifest))
            self.records.append(dict(gameId=manifest['gameId'], version=manifest['version'], entryScene=manifest['entryScene'],
                                     platform=platform, engineBuildId=engine, variant='debug', sourceCommit=source,
                                     packageFormat='sdk-versioned', minSdkVersion=manifest['minSdkVersion'],
                                     entryBundle=manifest['bundleName'], requiredCapabilities=[],
                                     archiveSize=package.stat().st_size, archiveSha256=runtime.file_sha256(package),
                                     package=str(package), packageUrl=f'https://example.invalid/{platform}.zip'))
        self.records_path = self.root / 'records.json'

    def sign(self, channel='runtime-main'):
        self.records_path.write_text(json.dumps(self.records))
        output = self.root / 'catalog.json'
        with contextlib.redirect_stdout(io.StringIO()):
            packages.catalog(self.records_path, 100, packages.catalog_signing.identity()['keyId'], self.key, output, channel)
        envelope = json.loads(output.read_bytes())
        return json.loads(base64.b64decode(envelope['payloadBase64']))

    def test_distinct_game_sources_can_target_one_published_runtime_profile(self):
        payload = self.sign()
        self.assertEqual(payload['catalogChannel'], 'runtime-main')
        self.assertEqual(payload['catalogRevision'], 100)
        self.assertEqual(set(payload['games'][0]['artifacts']), {'android', 'ios'})

    def test_legacy_remains_explicitly_unscoped(self):
        self.assertNotIn('catalogChannel', self.sign(None))

    def test_catalog_refuses_a_schema3_archive_even_with_an_updated_record(self):
        row = self.records[0]
        path = Path(row['package'])
        with zipfile.ZipFile(path) as archive:
            manifest = json.loads(archive.read('manifest.json'))
        manifest['schemaVersion'] = 3
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('manifest.json', json.dumps(manifest))
        row.update(archiveSize=path.stat().st_size, archiveSha256=runtime.file_sha256(path))
        with self.assertRaisesRegex(ValueError, 'require a schema 4 manifest'):
            self.sign()

    def test_invalid_channel_and_variant_are_rejected(self):
        for channel in ('', 'legacy', 'bad channel', 'a' * 65, '中文', 1):
            with self.subTest(channel=channel), self.assertRaisesRegex(ValueError, 'channel'):
                self.sign(channel)
        self.records[1]['variant'] = 'release'
        with self.assertRaisesRegex(ValueError, 'same build variant'):
            self.sign()

    def test_distinct_engines_for_same_platform_in_one_channel_are_rejected(self):
        self.records.append(dict(self.records[0], gameId='core-smoke', engineBuildId='different-engine'))
        with self.assertRaisesRegex(ValueError, 'one exact engine'):
            self.sign()


if __name__ == '__main__':
    unittest.main()
