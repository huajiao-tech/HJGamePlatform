#!/usr/bin/env python3
"""Regression gates for Creator's successful-but-incomplete exports."""
import importlib.util
import io
import json
import base64
import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile
from unittest import mock

spec = importlib.util.spec_from_file_location('dynamic_export', Path(__file__).with_name('export-dynamic-cocos.py'))
exporter = importlib.util.module_from_spec(spec); spec.loader.exec_module(exporter)
spec = importlib.util.spec_from_file_location('dynamic_distribution', Path(__file__).with_name('build-dynamic-sdk.py'))
distribution = importlib.util.module_from_spec(spec); spec.loader.exec_module(distribution)
spec = importlib.util.spec_from_file_location('ios_screen_tests', Path(__file__).with_name('test-ios-screen-adapter.py'))
screen_tests = importlib.util.module_from_spec(spec); spec.loader.exec_module(screen_tests)
ScreenAdapterTests = screen_tests.ScreenAdapterTests
spec = importlib.util.spec_from_file_location('native_socket_tests', Path(__file__).with_name('test-ios-websocket.py'))
socket_tests = importlib.util.module_from_spec(spec); spec.loader.exec_module(socket_tests)
SocketContractTests = socket_tests.ContractTests
spec = importlib.util.spec_from_file_location('ios_tbb', Path(__file__).with_name('build-ios-tbb.py'))
ios_tbb = importlib.util.module_from_spec(spec); spec.loader.exec_module(ios_tbb)


spec = importlib.util.spec_from_file_location('platform_artifact', Path(__file__).with_name('platform-artifact.py'))
platform_artifact = importlib.util.module_from_spec(spec); spec.loader.exec_module(platform_artifact)

class IOSSigningTest(unittest.TestCase):
    signing = distribution.ios_signing

    def identity(self, name='Apple Development: Local Builder', team='AAAAAAAAAA',
                 fingerprint='A', expires='2030-01-01T00:00:00+00:00'):
        return {'identityName': name, 'teamIdentifier': team, 'identitySHA1': fingerprint * 40,
                'certificateSHA256': fingerprint.lower() * 64, 'certificateNotAfter': expires}

    def test_discovers_identity_and_team_from_matching_public_certificate(self):
        der = b'public certificate fixture'; fingerprint = hashlib.sha1(der).hexdigest().upper()
        pem = '-----BEGIN CERTIFICATE-----\n' + base64.b64encode(der).decode() + '\n-----END CERTIFICATE-----\n'
        text = f'  1) {fingerprint} "Apple Development: Local Builder"\n  1 valid identities found\n'
        details = 'subject=CN=Local Builder,OU=AAAAAAAAAA,O=Company\nnotBefore=Jan  1 00:00:00 2020 GMT\nnotAfter=Jan  1 00:00:00 2030 GMT\n'
        with mock.patch.object(self.signing, 'run', side_effect=[text, pem, details]):
            result = self.signing.resolve_identity('release')
        self.assertEqual(result['identitySHA1'], fingerprint)
        self.assertEqual(result['teamIdentifier'], 'AAAAAAAAAA')
        self.assertEqual(result['certificateSHA256'], hashlib.sha256(der).hexdigest())
        self.assertEqual(result['selection'], 'automatic-keychain')

    def test_missing_identity_does_not_silently_build_unsigned(self):
        with mock.patch.object(self.signing, 'run', return_value='  0 valid identities found\n'):
            with self.assertRaisesRegex(ValueError, 'No matching valid Apple signing identity'):
                self.signing.resolve_identity('release')

    def test_uses_the_current_machines_identity_without_project_defaults(self):
        for team, fingerprint in [('AAAAAAAAAA', 'A'), ('BBBBBBBBBB', 'B')]:
            with self.subTest(team=team):
                selected = self.signing.select_identity([self.identity(team=team, fingerprint=fingerprint)], 'release')
                self.assertEqual(selected['teamIdentifier'], team)
                self.assertEqual(selected['identitySHA1'], fingerprint * 40)

    def test_multiple_teams_require_an_invocation_filter(self):
        candidates = [self.identity(), self.identity(team='BBBBBBBBBB', fingerprint='B')]
        with self.assertRaisesRegex(ValueError, 'Multiple Apple signing teams'):
            self.signing.select_identity(candidates, 'release')
        self.assertEqual(self.signing.select_identity(candidates, 'release', team='BBBBBBBBBB')['identitySHA1'], 'B' * 40)
        self.assertEqual(self.signing.select_identity(candidates, 'release', identity='A' * 40)['teamIdentifier'], 'AAAAAAAAAA')

    def test_selection_is_stable_and_prefers_variant_then_expiry(self):
        developer = self.identity()
        older = self.identity(name='Apple Distribution: Local Builder', fingerprint='B', expires='2029-01-01T00:00:00+00:00')
        newer = self.identity(name='Apple Distribution: Local Builder', fingerprint='C')
        for candidates in [[developer, older, newer], [newer, older, developer]]:
            self.assertEqual(self.signing.select_identity(candidates, 'release')['identitySHA1'], 'C' * 40)
            self.assertEqual(self.signing.select_identity(candidates, 'debug')['identitySHA1'], 'A' * 40)

    def test_expired_public_certificate_is_rejected(self):
        der = b'expired public certificate fixture'; fingerprint = hashlib.sha1(der).hexdigest().upper()
        pem = '-----BEGIN CERTIFICATE-----\n' + base64.b64encode(der).decode() + '\n-----END CERTIFICATE-----\n'
        details = 'subject=OU=AAAAAAAAAA\nnotBefore=Jan  1 00:00:00 2010 GMT\nnotAfter=Jan  1 00:00:00 2020 GMT\n'
        with mock.patch.object(self.signing, 'run', return_value=details):
            self.assertIsNone(self.signing.certificate_details(pem, fingerprint, 'Apple Development: Local Builder'))

    def test_rejects_wrong_team_and_adhoc_signature(self):
        for detail in ['TeamIdentifier=BBBBBBBBBB\n', 'TeamIdentifier=AAAAAAAAAA\nSignature=adhoc\n']:
            with mock.patch.object(self.signing, 'run', side_effect=['', detail]):
                with self.assertRaisesRegex(ValueError, 'Unexpected supplier XCFramework signing team'):
                    self.signing.verify_xcframework(Path('/fixture.xcframework'), 'AAAAAAAAAA')

    def test_rejects_a_different_certificate_even_with_the_same_team(self):
        def command(args, **kwargs):
            for value in args:
                if str(value).startswith('--extract-certificates='):
                    Path(str(value).split('=', 1)[1] + '0').write_bytes(b'other public certificate')
            return 'TeamIdentifier=AAAAAAAAAA\n'
        with mock.patch.object(self.signing, 'run', side_effect=command):
            with self.assertRaisesRegex(ValueError, 'differs from the selected identity'):
                self.signing.verify_xcframework(Path('/fixture.xcframework'), 'AAAAAAAAAA', 'a' * 64)


class TbbInputTest(unittest.TestCase):
    def test_source_and_creator_headers_must_match(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); source = root / 'source'; engine = root / 'engine'
            upstream = source / 'include/tbb/tbb.h'; upstream.parent.mkdir(parents=True)
            bundled = engine / 'external/sources/tbb/tbb.h'; bundled.parent.mkdir(parents=True)
            upstream.write_bytes(b'pinned\n'); bundled.write_bytes(b'pinned\r\n')
            pin = {'commit': 'a' * 40}
            with mock.patch.object(ios_tbb.subprocess, 'check_output', side_effect=[str(source), pin['commit'], '']):
                self.assertEqual(ios_tbb.check_source(source, engine, pin), 1)
            bundled.write_text('different\n')
            with mock.patch.object(ios_tbb.subprocess, 'check_output', side_effect=[str(source), pin['commit'], '']):
                with self.assertRaisesRegex(ValueError, 'headers differ'):
                    ios_tbb.check_source(source, engine, pin)

    def test_modified_dependency_checkout_is_rejected(self):
        source = Path('/pinned/tbb')
        with mock.patch.object(ios_tbb.subprocess, 'check_output', side_effect=[str(source), 'a' * 40, ' M src/tbb/arena.cpp']):
            with self.assertRaisesRegex(ValueError, 'clean at the locked commit'):
                ios_tbb.check_source(source, Path('/engine'), {'commit': 'a' * 40})


class AndroidEnvironmentTest(unittest.TestCase):
    def test_client_environment_has_no_game_or_capability_table(self):
        value = json.loads((distribution.ROOT/'contracts/game-platform-v2/android-environments.example.json').read_text())
        self.assertEqual(platform_artifact.validate(value, client=True), value)
        for field in ('games', 'sdkVersion', 'catalogKeys'):
            with self.subTest(field=field), self.assertRaises(ValueError):
                platform_artifact.validate(dict(value, **{field: []}), client=True)

    def test_production_cannot_accept_a_testing_artifact(self):
        value = json.loads((distribution.ROOT/'contracts/game-platform-v2/android-environments.example.json').read_text())
        value['environments'] = {'prod': value['environments']['test']}
        with self.assertRaises(ValueError): platform_artifact.validate(value, client=True)


class ExportValidationTest(unittest.TestCase):
    def test_ios_export_uses_ios_sdk_in_a_macos_shell(self):
        with mock.patch.dict(exporter.os.environ, {'SDKROOT': '/mock/MacOSX.sdk'}), \
             mock.patch.object(exporter.subprocess, 'check_output', return_value='/mock/iPhoneOS.sdk\n') as lookup:
            self.assertEqual(exporter.creator_environment('ios')['SDKROOT'], '/mock/iPhoneOS.sdk')
            self.assertEqual(exporter.os.environ['SDKROOT'], '/mock/MacOSX.sdk')
            self.assertEqual(exporter.creator_environment('android')['SDKROOT'], '/mock/MacOSX.sdk')
            lookup.assert_called_once_with(['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], text=True)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.data = self.root / 'build/android/data'
        self.scenes = {'main': 'db://assets/launcher/Launcher.scene',
                       'billiards': 'db://assets/billiards/scenes/EmbeddingProbe.scene',
                       'core-smoke': 'db://assets/core-smoke/Smoke.scene'}
        for name, scene in self.scenes.items():
            self.write(f'assets/{name}/cc.config.json', dict(name=name, scenes={scene: 'uuid'}, deps=[], hasPreloadScript=True))
            self.write(f'assets/{name}/index.js', 'System.register([], function() {});')
            self.write(f'assets/{name}/import/scene.json', [])
        self.write('src/settings.json', {'launch': {'launchScene': self.scenes['main']}})
        self.write('main.js', 'launch();')
        self.meta = self.root / 'assets/launcher/Launcher.scene.meta'
        self.meta.parent.mkdir(parents=True)
        self.meta.write_text(json.dumps({'importer': 'scene'}))

    def write(self, path, value):
        target = self.data / path; target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value if isinstance(value, str) else json.dumps(value))

    def test_complete_export(self):
        exporter.validate_export(self.root, 'android', True)

    def test_empty_scene_rejected_despite_main_js(self):
        self.write('assets/billiards/cc.config.json', dict(name='billiards', scenes={}, hasPreloadScript=True))
        with self.assertRaisesRegex(ValueError, 'entry scene'): exporter.validate_export(self.root, 'android')

    def test_missing_test_game(self):
        (self.data / 'assets/core-smoke/cc.config.json').unlink()
        with self.assertRaises(FileNotFoundError): exporter.validate_export(self.root, 'android', True)
        exporter.validate_export(self.root, 'android', False)

    def test_fallback_importer_rejects_even_stale_success(self):
        self.meta.write_text(json.dumps({'importer': '*'}))
        with self.assertRaisesRegex(ValueError, 'did not import'): exporter.validate_export(self.root, 'android')

    def test_game_must_not_depend_on_launcher(self):
        self.write('assets/billiards/cc.config.json', dict(name='billiards', scenes={self.scenes['billiards']: 'uuid'}, deps=['main'], hasPreloadScript=True))
        with self.assertRaisesRegex(ValueError, 'depends'): exporter.validate_export(self.root, 'android')

    def test_missing_script(self):
        (self.data / 'assets/billiards/index.js').unlink()
        with self.assertRaisesRegex(ValueError, 'scripts'): exporter.validate_export(self.root, 'android')

    def test_game_must_not_be_start_scene(self):
        self.write('src/settings.json', {'launch': {'launchScene': self.scenes['billiards']}})
        with self.assertRaisesRegex(ValueError, 'fixed Launcher'): exporter.validate_export(self.root, 'android')

    def test_missing_serialized_assets(self):
        (self.data / 'assets/billiards/import/scene.json').unlink()
        with self.assertRaisesRegex(ValueError, 'serialized'): exporter.validate_export(self.root, 'android')


    def test_native_stage_moves_only_creator_headers(self):
        engine = self.root / 'editor-engine'
        (engine / 'templates').mkdir(parents=True)
        (engine / 'native/external').mkdir(parents=True)
        notice = (b'/* Copyright Xiamen Yaji\r\n to use Cocos Creator solely to develop games\r\n'
                  b' You are not granted to publish */')
        body = b'#define SOURCE_LINE __LINE__\n'
        original = b'\xef\xbb\xbf' + notice + b'\n\n' + body
        inputs = ('cocos/bindings/sebind/class.inl', 'cocos/platform/openharmony/WorkerMessageQueue.cpp',
                  'cocos/platform/ios/View.mm')
        for relative in inputs:
            path = engine / 'native' / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(original)
        untouched = 'cocos/untouched.h'
        mit = b'/* Copyright Xiamen Yaji. MIT License. */\n' + body
        (engine / 'native' / untouched).write_bytes(mit)
        project = self.root / 'project'
        licenses = distribution.public_license_metadata
        licenses.stage_cocos_native_engine(engine, project)
        licenses.stage_cocos_native_engine(engine, project)
        staged = project / 'creator-engine'
        log = (staged / 'COCOS_SOURCE_NOTICES.txt').read_bytes()
        self.assertEqual(log.count(notice), len(inputs))
        self.assertEqual((staged / 'native/external').resolve(), (engine / 'native/external').resolve())
        self.assertEqual((staged / 'native' / untouched).read_bytes(), mit)
        for relative in inputs:
            with self.subTest(relative=relative):
                self.assertIn(f'native/{relative}\n'.encode() + notice, log)
                self.assertEqual((staged / 'native' / relative).read_bytes(),
                                 b'\xef\xbb\xbf\r\n\r\n\n\n' + body)
                self.assertEqual((engine / 'native' / relative).read_bytes(), original)

    def test_packaged_js_preserves_code_lines_and_unrelated_comments(self):
        source = self.root / 'original'
        source.mkdir()
        staged = self.root / 'staged'
        header = (b'/* Copyright Xiamen Yaji\n to use Cocos Creator solely to develop games\n'
                  b' You are not granted to publish */')
        prefix = b'function(require,module,exports){\n"use strict";\n\n'
        body = b'\n/* MIT */\nmodule.exports = 42;\n}'
        for name in ('engine-adapter.js', 'web-adapter.js'):
            (source / name).write_bytes(prefix + header + body)
        log = distribution.public_license_metadata.stage_cocos_js_adapters(source, staged)
        for name in ('engine-adapter.js', 'web-adapter.js'):
            with self.subTest(name=name):
                self.assertEqual((source / name).read_bytes(), prefix + header + body)
                self.assertEqual((staged / name).read_bytes(), prefix + b'\n\n' + body)
                self.assertIn(f'jsb-adapter/{name}:4\n'.encode() + header, log)


class ArtifactIsolationTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(); self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def artifacts(self, variant='debug', extra=None, class_bytes=None, service_api=True, init_signature=b'(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ldev/billiards/sdk/GamePlatformV2$ServiceConfig;)V'):
        if class_bytes is None:
            identity = distribution.catalog_signing.identity()
            class_bytes = (identity['keyId'] + identity['publicKey']).encode()
        for name in ['cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client']:
            classes=io.BytesIO()
            with zipfile.ZipFile(classes, 'w', zipfile.ZIP_DEFLATED) as jar:
                jar.writestr(name+'.class', class_bytes if name=='cocos-core' else b'public-api')
                if name == 'platform-client' and service_api:
                    jar.writestr('dev/billiards/sdk/GamePlatformV2$ServiceConfig.class', b'public-api')
                    jar.writestr('dev/billiards/sdk/GamePlatformV2$InitParams.class', init_signature)
            with zipfile.ZipFile(self.root/f'{name}-{variant}.aar','w') as archive:
                archive.writestr('classes.jar',classes.getvalue())
                if name=='cocos-core':
                    archive.writestr('assets/hjgame-runtime/main.js','launcher')
                    archive.writestr('jni/arm64-v8a/libhjgame_core.so','native')
                    if extra: archive.writestr(extra,b'\x00asm')
                if name=='billiards-capability': archive.writestr('jni/arm64-v8a/libhjgame_cap_billiards.so','native')
                if name=='gomoku-capability': archive.writestr('jni/arm64-v8a/libhjgame_cap_gomoku.so','native')

    def test_fixed_engine_is_not_a_dynamic_package(self):
        self.artifacts(extra='assets/hjgame-runtime/src/cocos-js/assets/bullet.wasm')
        # These tiny ZIP fixtures exercise payload isolation, not executable Native code.
        # The real Release AAR is consumed by ErrorCatalogArtifactTest instead.
        with mock.patch('hjgame.errors.verify_artifact') as check:
            # Four payload markers plus the two required ServiceConfig API classes.
            self.assertEqual(distribution.verify_android(self.root,'debug'),6)
            check.assert_called_once_with(self.root, 'android')
        with mock.patch('hjgame.errors.verify_artifact', side_effect=ValueError('missing compiled catalog')):
            with self.assertRaisesRegex(ValueError, 'missing compiled catalog'):
                distribution.verify_android(self.root, 'debug')

    def test_platform_client_without_service_config_is_rejected(self):
        self.artifacts(service_api=False)
        with mock.patch('hjgame.errors.verify_artifact') as check:
            with self.assertRaisesRegex(ValueError, 'lacks the host ServiceConfig API'):
                distribution.verify_android(self.root, 'debug')
            check.assert_not_called()

    def test_platform_client_with_old_environment_constructor_is_rejected(self):
        self.artifacts(init_signature=b'(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V')
        with mock.patch('hjgame.errors.verify_artifact') as check:
            with self.assertRaisesRegex(ValueError, 'lacks the ServiceConfig initialization signature'):
                distribution.verify_android(self.root, 'debug')
            check.assert_not_called()

    def test_gomoku_bundle_cannot_be_embedded(self):
        self.artifacts(extra='assets/hjgame-runtime/assets/gomoku/index.js')
        with self.assertRaisesRegex(ValueError,'dynamic game'): distribution.verify_android(self.root,'debug')

    def test_game_bundle_cannot_be_embedded(self):
        self.artifacts(extra='assets/hjgame-runtime/assets/billiards/index.js')
        with self.assertRaisesRegex(ValueError,'dynamic game'): distribution.verify_android(self.root,'debug')

    def test_wasm_cannot_escape_fixed_engine(self):
        self.artifacts(extra='assets/hjgame-runtime/assets/main/game.wasm')
        with self.assertRaisesRegex(ValueError,'Wasm outside'): distribution.verify_android(self.root,'debug')

    def test_release_inspects_decompressed_class_bytes(self):
        self.artifacts(variant='release',class_bytes=b'dev-current')
        with self.assertRaisesRegex(ValueError,'trust leak'): distribution.verify_android(self.root,'release')

    def test_sdk_requires_fixed_public_key_and_contains_no_private_key_file(self):
        self.artifacts(class_bytes=b'public-api-without-embedded-trust')
        with self.assertRaisesRegex(ValueError, 'fixed repository catalog trust'):
            distribution.verify_android(self.root, 'debug')
        self.artifacts(extra='assets/catalog-signing.private.pem')
        with self.assertRaisesRegex(ValueError, 'private key leaked'):
            distribution.verify_android(self.root, 'debug')


if __name__ == '__main__': unittest.main()
