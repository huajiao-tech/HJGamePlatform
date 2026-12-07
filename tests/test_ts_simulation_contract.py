import json
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from hjgame import bundle, native_contract, project, runtime


class BilliardsBundleContractTests(unittest.TestCase):
    def test_billiards_wasm_uses_the_expected_bundle_schema(self):
        game = project.ROOT / 'game'
        definition = project.load(game / 'game.config.json')
        self.assertEqual(definition['gameId'], 'billiards')
        self.assertTrue((game / 'assets/scripts/simulation/WasmPractice.ts').is_file())
        if not project.is_independent(definition):
            self.assertEqual(definition['adapter'], 'billiards-wasm-v1')
            self.assertEqual(bundle.package_mode(definition), 'legacy')
            return

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / 'bundle'
            folder.mkdir()
            scene = definition['entryScene'].removeprefix('assets/')
            (folder / 'cc.config.json').write_text(json.dumps({
                'name': 'billiards',
                'deps': [],
                'scenes': {f'db://assets/billiards/{scene}': 0},
                'hasPreloadScript': True,
            }))
            (folder / 'index.js').write_text('System.register([],function(){return {execute:function(){}}});')
            record = bundle.write_package(folder, definition, 'android', None, root / 'packages')
            with ZipFile(record['package']) as archive:
                manifest = json.loads(archive.read('manifest.json'))
        self.assertEqual(manifest['schemaVersion'], 4)
        self.assertEqual(manifest['gameId'], 'billiards')
        self.assertEqual(manifest['minSdkVersion'], definition['minSdkVersion'])
        self.assertTrue({'platform', 'engineBuildId', 'requiredCapabilities'}.isdisjoint(manifest))

    def test_billiards_profiles_do_not_stage_native_audio(self):
        game = project.ROOT / 'game'
        base = project.load(game / 'game.config.json')
        for platform, filename in (
            ('ios', 'game.config.json'),
            ('android', 'game.android.config.json'),
            ('harmony', 'game.harmony.config.json'),
        ):
            with self.subTest(platform=platform), tempfile.TemporaryDirectory() as temporary:
                config = game / filename
                definition = project.load(config)
                if project.is_independent(base):
                    self.assertEqual(definition, base)
                else:
                    self.assertEqual(definition['adapter'], 'billiards-wasm-v1')
                    self.assertEqual({cap['id'] for cap in definition['requiredCapabilities']},
                                     {'cocos.lifecycle', 'cocos.audio'})
                destination = Path(temporary)
                runtime.stage_native_audio(config, definition, destination, platform)
                self.assertEqual(list(destination.iterdir()), [])

    def test_native_adapter_still_rejects_missing_or_wrong_native_identity(self):
        game = project.ROOT / 'game'
        with self.assertRaisesRegex(ValueError, 'Native contract missing'):
            native_contract.verify_game(game, {'adapter': 'billiards-v1'}, None)
        contract = {'schemaVersion': 1, 'commands': list(range(34, 39)), 'simulationId': 'wrong'}
        with self.assertRaisesRegex(ValueError, 'identities differ'):
            native_contract.verify_game(game, {'adapter': 'billiards-v1'}, contract)

    def test_ts_sdk_admission_does_not_require_native_computation_metadata(self):
        # SDK inventory is a controlled fixture; this is not a real-device SDK acceptance.
        commit = 'a' * 40
        lock = (project.ROOT / 'toolchain.lock.json').read_bytes()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            sdk = root / commit / 'ios' / 'release'
            sdk.mkdir(parents=True)
            files = {}
            for module in ('HJGameCore', 'HJBilliardsCapability', 'GamePlatformV2'):
                name = module + '.xcframework/Info.plist'
                target = sdk / name
                target.parent.mkdir()
                raw = b'fixture'
                target.write_bytes(raw)
                files[name] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
            manifest = dict(sourceCommit=commit, trackedSourceDirty=False, platform='ios', variant='release', sdkVersion='0.4.1', supportedPackageSchemas=[4],
                            engineBuildId=runtime.legacy.engine_identity(commit, 'ios', 'release', json.loads(lock)),
                            runtimeCompatibility={'schemaVersion': 1, 'sourceInputs': {'fixture': True}}, files=files)
            (sdk / 'manifest.json').write_text(json.dumps(manifest))
            definition = {'adapter': 'billiards-wasm-v1', 'runtimeSourceCommit': commit}
            with patch.object(runtime, 'git_blob', return_value=lock), patch.object(runtime, 'source_inputs', return_value={'fixture': True}):
                path, result = runtime.sdk_manifest(definition, 'ios', 'release', root, project.ROOT / 'game')
            self.assertEqual(path, sdk / 'manifest.json')
            self.assertEqual(result['files'], files)

    def test_independent_profile_rejects_legacy_fields_and_legacy_adapter_is_billiards_only(self):
        definition = project.load(project.ROOT / 'game/game.config.json')
        if project.is_independent(definition):
            overrides = (
                {'adapter': 'billiards-wasm-v1'},
                {'requiredCapabilities': [{'id': 'game.billiards.core', 'apiVersion': 1}]},
            )
            message = 'Independent Bundle configuration requires exactly'
        else:
            overrides = ({'gameId': 'another-game'},)
            message = 'restricted to billiards'

        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / 'game.config.json'
            for override in overrides:
                with self.subTest(override=override):
                    config.write_text(json.dumps(dict(definition, **override)))
                    with self.assertRaisesRegex(ValueError, message):
                        project.load(config)


if __name__ == '__main__':
    unittest.main()
