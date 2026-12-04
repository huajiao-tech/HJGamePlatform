import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from hjgame import bundle, project, development
from catalog_test_fixture import install_test_identity
spec = importlib.util.spec_from_file_location('demo_host', ROOT / 'scripts/demo-host.py')
demo = importlib.util.module_from_spec(spec); spec.loader.exec_module(demo)
spec = importlib.util.spec_from_file_location('demo_bundles', ROOT / 'scripts/demo-bundles.py')
bundles = importlib.util.module_from_spec(spec); spec.loader.exec_module(bundles)


class DemoHostTests(unittest.TestCase):
    def test_release_only_generates_matching_network_source_not_local_trust(self):
        config = {'networks': {'release': {'url': 'https://example.test/catalog?channel=verify-release',
                                           'channel': 'verify-release'}}}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root / 'config').mkdir()
            (root / 'config/demo-host.json').write_text(json.dumps({'test-runtime': config}))
            sdk = root / 'sdk'; (sdk / 'release').mkdir(parents=True)
            (sdk / 'release/manifest.json').write_text(json.dumps(dict(sourceCommit='test-runtime', engineBuildId='release-engine')))
            with patch.object(demo, 'ROOT', root), patch.object(demo.subprocess, 'run'):
                demo.prepare(sdk, 'android', root / 'out', variant='release')
            index = json.loads((root / 'out/index.json').read_bytes())
            self.assertEqual(index['engineBuildId'], 'release-engine')
            self.assertEqual(index['network']['channel'], 'verify-release')
            self.assertEqual(set(index['network']), {'url', 'channel'})
            self.assertEqual(index['games'], [])
            self.assertEqual([p.name for p in (root / 'out').iterdir()], ['index.json'])

    def test_release_rejects_host_injected_catalog_keys(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root / 'config').mkdir()
            network = dict(url='https://example.test/catalog?channel=verify', channel='verify', keys={'override': 'invalid'})
            (root / 'config/demo-host.json').write_text(json.dumps({'runtime': {'networks': {'release': network}}}))
            sdk = root / 'sdk'; (sdk / 'release').mkdir(parents=True)
            (sdk / 'release/manifest.json').write_text('{"sourceCommit":"runtime","engineBuildId":"release-engine"}')
            with patch.object(demo, 'ROOT', root), patch.object(demo.subprocess, 'run'):
                with self.assertRaisesRegex(ValueError, 'trust is embedded'):
                    demo.prepare(sdk, 'android', root / 'out', variant='release')
            self.assertFalse((root / 'out/index.json').exists())

    def test_release_never_inherits_debug_or_unknown_runtime_trust(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root / 'config').mkdir()
            (root / 'config/demo-host.json').write_text('{"test-runtime":{"network":{"keys":{"dev-current":"invalid"}}}}')
            sdk = root / 'sdk'; (sdk / 'release').mkdir(parents=True)
            (sdk / 'release/manifest.json').write_text('{"sourceCommit":"test-runtime","engineBuildId":"release-engine"}')
            with patch.object(demo, 'ROOT', root), patch.object(demo.subprocess, 'run'):
                demo.prepare(sdk, 'ios', root / 'out', variant='release')
            self.assertIsNone(json.loads((root / 'out/index.json').read_bytes())['network'])
    def test_unknown_runtime_reaches_explicit_records_without_network_preset(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root / 'config').mkdir()
            (root / 'config/demo-host.json').write_text('{}')
            sdk = root / 'sdk'; (sdk / 'debug').mkdir(parents=True)
            (sdk / 'debug/manifest.json').write_text('{"sourceCommit":"new-runtime"}')
            records = root / 'records.json'; records.write_text('[]')
            with patch.object(demo, 'ROOT', root), patch.object(demo.subprocess, 'run'):
                with self.assertRaisesRegex(ValueError, 'Selected examples missing'):
                    demo.prepare(sdk, 'android', root / 'out', inputs=[records])

    def rows(self): return [dict(gameId=g, platform=p) for g in ('core-smoke', 'sample-game') for p in ('android', 'ios')]
    def test_minimal_selected_all_are_explicit(self):
        self.assertEqual(demo.choose(self.rows(), 'minimal', [])[1], ['core-smoke'])
        self.assertEqual(demo.choose(self.rows(), 'selected', ['sample-game'])[1], ['sample-game'])
        self.assertEqual(demo.choose(self.rows(), 'all', [])[1], ['core-smoke', 'sample-game'])
    def test_missing_duplicate_and_unsafe_input_rejected(self):
        for rows, mode, selected in [(self.rows(), 'selected', ['missing']), (self.rows() + self.rows(), 'all', []), (self.rows()[:1], 'all', []), ([dict(gameId='../escape', platform='android')], 'all', [])]:
            with self.assertRaises(ValueError): demo.choose(rows, mode, selected)
    def fixture(self, root, platform='android', *, minimum=None):
        folder = root / 'bundle'; folder.mkdir()
        (folder / 'index.js').write_text('// neutral example')
        definition = dict(gameId='sample-game', version='1.0.0', entryScene='assets/Main.scene')
        # The writer removes assets/ from configured entryScene.
        (folder / 'cc.config.json').write_bytes(bundle.encoded(dict(name='sample-game', deps=[], scenes={'db://assets/sample-game/Main.scene': 'scene'}, hasPreloadScript=True)))
        sdk = dict(engineBuildId='test-engine-' + platform, sourceCommit='a' * 40,
                   sdkVersion='0.4.2', supportedPackageSchemas=[3, 4])
        if minimum is not None:
            definition['minSdkVersion'] = minimum
            record = bundle.write_package(folder, definition, platform, None, root / 'out')
        else:
            definition['requiredCapabilities'] = [dict(id='cocos.lifecycle', apiVersion=1)]
            record = bundle.write_package(folder, definition, platform, sdk['engineBuildId'], root / 'out')
            record['runtimeSourceCommit'] = sdk['sourceCommit']
        return record, sdk
    def test_full_archive_validation_and_wrong_runtime(self):
        with tempfile.TemporaryDirectory() as temp:
            row, manifest = self.fixture(Path(temp))
            self.assertTrue(demo.validate(row, manifest)['localDevelopment'])
            for change in [dict(engineBuildId='wrong'), dict(archiveSha256='0' * 64), dict(requiredCapabilities=[dict(id='native.new', apiVersion=1)]), dict(requiredCapabilities=[dict(id='cocos.lifecycle', apiVersion=1)])]:
                with self.assertRaises(ValueError): demo.validate(dict(row, **change), manifest)
    def test_undeclared_and_native_entries_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            row, manifest = self.fixture(Path(temp))
            file = Path(row['package'])
            with zipfile.ZipFile(file, 'a') as archive: archive.writestr('bundle/extra.so', b'native')
            raw = file.read_bytes(); row.update(archiveSize=len(raw), archiveSha256=bundle.digest(raw))
            with self.assertRaises(ValueError): demo.validate(row, manifest)

    def test_independent_bundle_enters_signed_android_demo_unchanged(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            install_test_identity(self, root)
            records, manifests = {}, {}
            for platform in ('android', 'ios'):
                (root / platform / 'debug').mkdir(parents=True)
                records[platform], manifests[platform] = self.fixture(root / platform, platform, minimum='0.4.1')
                (root / platform / 'debug/manifest.json').write_bytes(bundle.encoded(manifests[platform]))
            inputs = root / 'records.json'
            inputs.write_bytes(bundle.encoded(dict(packages=list(records.values()))))
            out = root / 'demo'
            with patch.object(demo, 'ROOT', root), patch.object(demo, 'subprocess', Mock()):
                with patch.object(demo.importlib.util, 'spec_from_file_location', return_value=spec):
                    demo.prepare(root / 'android', 'android', out, mode='selected',
                                 selected=['sample-game'], inputs=[inputs])
            metadata = project.strict_json((out / 'index.json').read_bytes())
            folder = out / metadata['games'][0]['root']
            profile = project.strict_json((folder / 'current.json').read_bytes())
            catalog = development.verify_catalog((folder / profile['catalogPath']).read_bytes(),
                {profile['keyId']: profile['publicKeyBase64']}, profile['catalogChannel'])
            self.assertEqual(catalog['games'][0]['requiredCapabilities'], [])
            for platform, artifact in catalog['games'][0]['artifacts'].items():
                self.assertEqual(artifact['engineBuildId'], manifests[platform]['engineBuildId'])
                self.assertEqual(artifact['archiveSha256'], records[platform]['archiveSha256'])
            package, = profile['packages'].values()
            self.assertEqual((folder / package).read_bytes(), Path(records['android']['package']).read_bytes())
            self.assertNotIn('engineBuildId', records['android'])

    def test_independent_bundle_rejects_unsupported_sdk_and_changed_record(self):
        with tempfile.TemporaryDirectory() as temp:
            row, sdk = self.fixture(Path(temp), minimum='0.4.1')
            for changed in (dict(sdk, supportedPackageSchemas=[3]), dict(sdk, sdkVersion='0.4.0')):
                with self.assertRaises(ValueError):
                    demo.validate(row, changed)
            for change in (dict(minSdkVersion='0.4.2'), dict(entryScene='other'),
                           dict(archiveSha256='0' * 64), dict(requiredCapabilities=[dict(id='native.new', apiVersion=1)])):
                with self.assertRaises(ValueError):
                    demo.validate(dict(row, **change), sdk)
    def test_verifier_generation_only_copies_read_only_inputs(self):
        script = (ROOT / 'scripts/demo-preview-sources.py').read_text()
        for forbidden in ('CatalogRepository', 'PackageStore', 'ContentDisk', 'GameSessionImpl'):
            self.assertNotIn(forbidden, script)

    def bundled_rows(self, root):
        rows = []
        for game in ('billiards', 'gomoku'):
            for platform in ('android', 'ios'):
                file = root / (game + '-' + platform + '.zip')
                raw = (game + platform).encode(); file.write_bytes(raw)
                rows.append(dict(gameId=game, platform=platform, package=str(file),
                    version='0.1.0', runtimeSourceCommit='a'*40, engineBuildId='engine-'+platform,
                    entryBundle=game, entryScene='Main', requiredCapabilities=[dict(id='cocos.lifecycle',apiVersion=1)],
                    archiveSize=len(raw), archiveSha256=bundle.digest(raw)))
        return rows

    def test_multi_game_catalog_and_provider_share_one_trust_identity(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); install_test_identity(self, root); rows=self.bundled_rows(root)
            index=bundles.write(root/'out',root/'private',rows,'android')
            profiles=[project.strict_json((root/'out'/i['root']/'current.json').read_bytes()) for i in index]
            keys=('workspaceId','keyId','publicKeyBase64','catalogChannel','revision','buildId','engineBuildId','catalogSha256')
            self.assertEqual([{k:p[k] for k in keys} for p in profiles],[{k:profiles[0][k] for k in keys}]*2)
            self.assertTrue(all(len(p['packages'])==1 for p in profiles),'USB/local schema stays single-target')
            catalogs=[(root/'out'/i['root']/p['catalogPath']).read_bytes() for i,p in zip(index,profiles)]
            self.assertEqual(catalogs[0],catalogs[1])
            catalog=development.verify_catalog(catalogs[0],{profiles[0]['keyId']:profiles[0]['publicKeyBase64']},profiles[0]['catalogChannel'])
            self.assertEqual({g['gameId'] for g in catalog['games']},{'billiards','gomoku'})
            again=bundles.write(root/'new-out',root/'private',rows,'android')
            following=project.strict_json((root/'new-out'/again[0]['root']/'current.json').read_bytes())
            self.assertEqual(following['workspaceId'],profiles[0]['workspaceId'])
            self.assertEqual(following['revision'],profiles[0]['revision']+1)

    def test_multi_game_rejects_missing_platform_changed_bytes_or_engine(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); rows=self.bundled_rows(root)
            invalid=[rows[:-1],rows+rows[:1],rows+[dict(rows[0],platform='other')]]
            for key,value in [('gameId','../escape'),('engineBuildId','different'),('entryBundle','wrong'),('runtimeSourceCommit','b'*40),('archiveSha256','0'*64)]:
                invalid.append([dict(rows[0],**{key:value})]+rows[1:])
            for records in invalid:
                with self.subTest(records=records),self.assertRaises(ValueError): bundles.write(root/'out',root/'private',records,'android')


if __name__ == '__main__': unittest.main()
