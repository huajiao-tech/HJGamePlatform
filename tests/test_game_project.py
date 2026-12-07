import importlib.util
import io
import json
import os
import base64
import plistlib
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from hjgame import project, targets, runtime, kit, release, workspace, development, bundle, creator, doctor, cli


class CreatorConfigurationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.shared = self.make_creator(self.root / 'Shared Creator.app')
        self.other = self.make_creator(self.root / 'Other Creator.app')
        self.checkout = self.root / 'worktree'
        # An existing worktree-local installation must never be an implicit fallback.
        self.make_creator(self.checkout / 'work/tools/CocosCreator.app')
        scripts = self.checkout / 'scripts'
        (scripts / 'hjgame').mkdir(parents=True)
        for relative in ('scripts/env.sh', 'scripts/hjgame/creator.py', 'toolchain.lock.json'):
            shutil.copy2(ROOT / relative, self.checkout / relative)
        self.environment = {key: value for key, value in os.environ.items()
                            if key not in ('HJGAME_CREATOR', 'COCOS_CREATOR')}

    def make_creator(self, app):
        executable = app / 'Contents/MacOS/CocosCreator'
        executable.parent.mkdir(parents=True)
        executable.write_text('#!/bin/sh\nexit 0\n')
        executable.chmod(0o755)
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleShortVersionString': '3.8.8'}))
        return executable

    def test_requires_at_least_one_nonempty_explicit_variable(self):
        for variables in ({}, {'HJGAME_CREATOR': ''}, {'COCOS_CREATOR': ''},
                          {'HJGAME_CREATOR': '', 'COCOS_CREATOR': ''}):
            with self.subTest(variables=variables), patch.dict(os.environ, dict(self.environment, **variables), clear=True):
                with self.assertRaisesRegex(ValueError, 'Set HJGAME_CREATOR or COCOS_CREATOR'):
                    creator.executable()

    def test_either_variable_works_and_hjgame_has_priority(self):
        for variables in ({'HJGAME_CREATOR': str(self.shared)}, {'COCOS_CREATOR': str(self.shared)},
                          {'HJGAME_CREATOR': '', 'COCOS_CREATOR': str(self.shared)},
                          {'HJGAME_CREATOR': str(self.shared), 'COCOS_CREATOR': str(self.other)},
                          {'HJGAME_CREATOR': str(self.shared), 'COCOS_CREATOR': '/missing/Creator'}):
            with self.subTest(variables=variables), patch.dict(os.environ, dict(self.environment, **variables), clear=True):
                self.assertEqual(creator.executable(), self.shared)

    def test_invalid_selected_path_never_falls_back(self):
        not_executable = self.root / 'not-executable'
        not_executable.write_text('not executable')
        not_executable.chmod(0o644)
        for path in (self.root / 'missing', self.root, not_executable):
            for name in ('HJGAME_CREATOR', 'COCOS_CREATOR'):
                variables = {name: str(path)}
                if name == 'HJGAME_CREATOR': variables['COCOS_CREATOR'] = str(self.shared)
                with self.subTest(path=path, name=name), patch.dict(os.environ, dict(self.environment, **variables), clear=True):
                    with self.assertRaisesRegex(ValueError, name + ' must point to an executable'):
                        creator.executable()

    def test_configured_symlink_resolves_to_the_shared_installation(self):
        link = self.root / 'creator-link'
        link.symlink_to(self.shared)
        with patch.dict(os.environ, dict(self.environment, HJGAME_CREATOR=str(link)), clear=True):
            self.assertEqual(creator.executable(), self.shared)

    def test_python_entry_points_fail_before_subprocesses_or_build_directories(self):
        actions = (
            lambda: runtime.build(self.root / 'missing-game.json', 'android'),
            lambda: doctor.inspect(self.root / 'missing-game.json', ['android']),

        )
        with patch.dict(os.environ, self.environment, clear=True), patch.object(project, 'ROOT', self.checkout), patch.object(runtime, 'ROOT', self.checkout):
            for action in actions:
                with self.subTest(action=action), patch.object(subprocess, 'run') as run, patch.object(subprocess, 'check_output') as check:
                    with self.assertRaisesRegex(ValueError, 'Cocos Creator is not configured'):
                        action()
                    run.assert_not_called()
                    check.assert_not_called()
        self.assertFalse((self.checkout / 'build').exists())
        self.assertFalse((self.root / 'output').exists())

    def test_cli_reports_missing_creator_before_other_prerequisites(self):
        commands = (['doctor'], ['build'], ['dev', '--device', 'android:device-1'],
                    ['release', '--env', 'test'],
                    ['doctor', '--config', str(self.root / 'missing-config.json')])
        with patch.dict(os.environ, self.environment, clear=True):
            for command in commands:
                error = io.StringIO()
                with self.subTest(command=command), patch('sys.stderr', error), patch.object(subprocess, 'run') as run, patch.object(subprocess, 'check_output') as check:
                    self.assertEqual(cli.main(command), 2)
                    self.assertIn('Cocos Creator is not configured', error.getvalue())
                    run.assert_not_called()
                    check.assert_not_called()

    def test_doctor_records_explicit_creator_path_and_version(self):
        for name in ('HJGAME_CREATOR', 'COCOS_CREATOR'):
            with self.subTest(name=name), patch.dict(os.environ, dict(self.environment, **{name: str(self.shared), 'HJGAME_NODE': 'fixture-node20'}), clear=True), patch.object(subprocess, 'check_output', return_value='v20.0.0\n'):
                result = doctor.inspect(self.root / 'game.config.json', [])
                self.assertEqual(result['tools']['creator'], {'path': str(self.shared), 'version': '3.8.8'})

    def source_environment(self, variables, marker):
        command = 'source "$1"; printf "%s\\n%s\\n" "$HJGAME_CREATOR" "$COCOS_CREATOR"; : > "$2"'
        return subprocess.run(['bash', '--noprofile', '--norc', '-e', '-c', command, 'creator-test',
                               str(self.checkout / 'scripts/env.sh'), str(marker)],
                              env=dict(self.environment, **variables), capture_output=True, text=True)

    def test_shell_exports_one_shared_creator_for_both_names(self):
        for variables in ({'HJGAME_CREATOR': str(self.shared)}, {'COCOS_CREATOR': str(self.shared)},
                          {'HJGAME_CREATOR': '', 'COCOS_CREATOR': str(self.shared)},
                          {'HJGAME_CREATOR': str(self.shared), 'COCOS_CREATOR': str(self.other)}):
            with self.subTest(variables=variables):
                marker = self.root / 'continued'
                result = self.source_environment(variables, marker)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.splitlines(), [str(self.shared), str(self.shared)])
                self.assertTrue(marker.exists())
                marker.unlink()

    def test_shell_missing_or_invalid_creator_stops_the_calling_build(self):
        for variables in ({}, {'HJGAME_CREATOR': '', 'COCOS_CREATOR': ''},
                          {'HJGAME_CREATOR': '/missing/Creator', 'COCOS_CREATOR': str(self.shared)},
                          {'COCOS_CREATOR': str(self.root)}):
            with self.subTest(variables=variables):
                marker = self.root / 'continued'
                result = self.source_environment(variables, marker)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Creator', result.stderr)
                self.assertFalse(marker.exists())

    def test_shell_can_also_fail_when_executed_directly(self):
        result = subprocess.run(['bash', str(self.checkout / 'scripts/env.sh')], env=self.environment,
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Cocos Creator is not configured', result.stderr)

    def test_exporter_rejects_missing_or_invalid_creator_before_git_or_staging(self):
        spec = importlib.util.spec_from_file_location('creator_export_test', ROOT / 'scripts/export-dynamic-cocos.py')
        exporter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(exporter)
        for flags in ([], ['--prepare-only']):
            for variables in ({}, {'HJGAME_CREATOR': '/missing/Creator', 'COCOS_CREATOR': str(self.shared)}):
                with self.subTest(flags=flags, variables=variables), patch.dict(os.environ, dict(self.environment, **variables), clear=True), patch.object(exporter, 'ROOT', self.checkout), patch('sys.argv', ['export-dynamic-cocos.py', '--platform', 'android', *flags]), patch.object(subprocess, 'run') as run, patch.object(subprocess, 'check_output') as check:
                    with self.assertRaises(SystemExit) as failure:
                        exporter.main()
                    self.assertIn('Creator', str(failure.exception))
                    run.assert_not_called()
                    check.assert_not_called()
        self.assertFalse((self.checkout / 'build').exists())


class GameProjectTest(unittest.TestCase):
    def test_platform_packages_share_catalog_metadata_without_capability_admission(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / 'bundle'; folder.mkdir()
            (folder / 'cc.config.json').write_text(json.dumps(dict(
                name='sample', deps=[], hasPreloadScript=True,
                scenes={'db://assets/sample/Main.scene': 'scene-id'})))
            (folder / 'index.js').write_text('game bundle fixture')
            definition = dict(gameId='sample', version='1.3.12', entryScene='assets/Main.scene', minSdkVersion='0.4.1',
                              requiredCapabilities=[dict(id='game.future', apiVersion=42)])
            records = [bundle.write_package(folder, definition, platform, 'runtime-' + platform, root / 'out')
                       for platform in ('android', 'ios')]
            for record in records:
                self.assertEqual(record['requiredCapabilities'], [])
                with zipfile.ZipFile(record['package']) as archive:
                    manifest = json.loads(archive.read('manifest.json'))
                self.assertEqual(manifest['schemaVersion'], 4)
                self.assertNotIn('requiredCapabilities', manifest)
                self.assertNotIn('engineBuildId', manifest)
                self.assertNotIn('platform', manifest)
            shared = ('gameId', 'version', 'entryBundle', 'entryScene', 'requiredCapabilities')
            self.assertEqual({k: records[0][k] for k in shared}, {k: records[1][k] for k in shared})

    def test_release_script_policy_is_installed_only_as_a_project_local_extension(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            runtime.install_release_script_policy(root, {'gameId': 'sample'})
            plugin = root / 'extensions/hjgame-resource-scripts'
            self.assertEqual(json.loads((plugin / 'policy.json').read_bytes()), {'gameId': 'sample'})
            self.assertEqual((plugin / 'hooks.js').read_bytes(), (ROOT / 'scripts/hjgame/creator-script-policy.js').read_bytes())
            self.assertIn('scripts/hjgame/creator-script-policy.js', [p['path'] for p in runtime.producer_inputs()])

    def test_release_script_policy_rejects_missing_or_tampered_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); folder = root / 'bundle'; folder.mkdir()
            script = folder / 'index.js'; script.write_bytes(b'unminified game script')
            definition = {'gameId': 'sample'}
            with self.assertRaisesRegex(ValueError, 'not applied'):
                runtime.verify_release_script_policy(root, folder, definition, 'ios')
            receipt = dict(schemaVersion=1, gameId='sample', platform='ios', runtimeDebug=False,
                           gameScriptMinified=False, scriptSha256=runtime.legacy.file_sha256(script))
            marker = root / 'hjgame-script-policy.json'; marker.write_text(json.dumps(receipt))
            self.assertEqual(runtime.verify_release_script_policy(root, folder, definition, 'ios'), receipt)
            for change in ({'runtimeDebug': True}, {'gameScriptMinified': True}, {'gameId': 'other'}, {'platform': 'android'}):
                marker.write_text(json.dumps(dict(receipt, **change)))
                with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'differs'):
                    runtime.verify_release_script_policy(root, folder, definition, 'ios')
            marker.write_text(json.dumps(receipt)); script.write_bytes(b'changed after compilation')
            with self.assertRaisesRegex(ValueError, 'differs'):
                runtime.verify_release_script_policy(root, folder, definition, 'ios')

    def test_creator_uses_locked_node_and_target_sdk_without_mutating_host(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve();node=root/'node20/bin/node';node.parent.mkdir(parents=True);node.touch()
            sdk=root/'iPhoneOS.sdk';sdk.mkdir()
            with patch.dict(os.environ,{'PATH':'/system/node24','SDKROOT':'/wrong/MacOSX.sdk'}),patch.object(subprocess,'check_output',return_value=str(sdk)+'\n') as command:
                result=runtime.export_environment(node,'ios')
                self.assertEqual(result['PATH'],str(node.parent)+os.pathsep+'/system/node24')
                self.assertEqual(result['SDKROOT'],str(sdk))
                command.assert_called_once_with(['xcrun','--sdk','iphoneos','--show-sdk-path'],text=True)
                self.assertEqual(os.environ['SDKROOT'],'/wrong/MacOSX.sdk')
                self.assertNotIn('SDKROOT',runtime.export_environment(node,'android'))
    def test_creator_lock_is_shared_across_toolkit_worktrees(self):
        first=runtime.creator_lock('/Applications/Creator.app/Contents/MacOS/Creator')
        with patch.object(runtime,'ROOT',Path('/another/isolated/toolkit')):
            self.assertEqual(first,runtime.creator_lock('/Applications/Creator.app/Contents/MacOS/Creator'))
        self.assertNotEqual(first,runtime.creator_lock('/Applications/AnotherCreator.app/Creator'))
        with workspace.lock(first):
            with self.assertRaisesRegex(ValueError,'Another operation'):
                with workspace.lock(runtime.creator_lock('/Applications/Creator.app/Contents/MacOS/Creator')):pass
    def test_exported_packages_are_visible_and_immutable(self):
        from hjgame.bundle import digest
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve()
            config=project.initialize(root/'game','probe','a'*40)
            archive=root/'probe.zip';archive.write_bytes(b'unit-fixture')
            record={'package':str(archive),'archiveSha256':digest(archive.read_bytes()),'platform':'android'}
            result=runtime.export_packages(config,[record],'debug')
            self.assertIn('/dist/hjgame/',result['records'])
            self.assertEqual(runtime.export_packages(config,[record],'debug'),result)
            target=Path(result['packages'][0]['package']);target.write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError,'collision'):runtime.export_packages(config,[record],'debug')
    def test_release_cannot_claim_ignored_fixture_as_committed_source(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            subprocess.run(['git','init','-q',str(root)],check=True)
            (root/'tracked.txt').write_text('committed')
            subprocess.run(['git','-C',str(root),'add','tracked.txt'],check=True)
            config=root/'game.config.json';config.write_text('{}')
            with self.assertRaisesRegex(ValueError,'ignored or uncommitted'):
                runtime.require_committed_inputs(config,[{'path':'game.config.json','sha256':'a'*64}])
    def test_automation_never_reuses_an_implicit_device(self):
        with patch('sys.stdin.isatty', return_value=False):
            with self.assertRaisesRegex(ValueError, 'requires --device'):
                targets.select(None, ROOT / 'game/game.config.json', 'demo')

    def test_explicit_device_cannot_mean_all_devices(self):
        self.assertEqual(targets.select('ios:device-1', None, 'demo'), ('ios', 'device-1'))
        self.assertEqual(targets.select('harmony:device', None, 'demo'), ('harmony', 'device'))
        for value in ['all', 'unknown:device', 'android:bad;command']:
            with self.assertRaises(ValueError): targets.select(value, None, 'demo')

    def test_template_carries_a_portable_setup_entry(self):
        with tempfile.TemporaryDirectory() as temporary:
            config = project.initialize(Path(temporary) / 'sample', 'sample', 'a' * 40)
            entry = config.parent / 'hjgame'
            self.assertTrue(entry.stat().st_mode & 0o100)
            result = subprocess.run([sys.executable, str(entry), 'doctor'], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertIn('setup --kit', result.stderr)

    def test_toolkit_detects_modified_tools_and_native_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            artifact = root / 'scripts/main.py'; artifact.parent.mkdir(); artifact.write_bytes(b'original')
            from hjgame.bundle import digest
            marker = {'schemaVersion': 1, 'files': {'scripts/main.py': {'bytes': 8, 'sha256': digest(b'original')}}}
            (root / kit.MARKER).write_text(json.dumps(marker))
            kit.metadata(root)
            artifact.write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError, 'integrity'): kit.metadata(root)

    def test_billiards_adapter_type_declaration_does_not_export_a_second_launcher(self):
        text = (ROOT / 'scripts/hjgame/runtime.py').read_text()
        self.assertIn("LauncherProtocol.d.ts", text)
        self.assertIn("protocol.split", text)

    def test_gomoku_requires_its_own_sdk_artifact_and_valid_hash(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve(); commit='a'*40; folder=root/commit/'android/debug'; folder.mkdir(parents=True)
            manifest=dict(sourceCommit=commit,trackedSourceDirty=False,platform='android',variant='debug',
                engineBuildId='fixed',sdkVersion='0.4.1',supportedPackageSchemas=[4],
                runtimeCompatibility=dict(schemaVersion=1,sourceInputs={}),files={})
            for name in ('cocos-core','billiards-capability','platform-client'):
                raw=name.encode(); filename=name+'-debug.aar'; (folder/filename).write_bytes(raw)
                manifest['files'][filename]=dict(bytes=len(raw),sha256=bundle.digest(raw))
            definition=dict(adapter='gomoku-v1',runtimeSourceCommit=commit)
            def source_blob(revision, name):
                return b'Core requires Cocos WebSocket' if name=='android/cocos-core/CMakeLists.txt' else b'{}'
            with patch.object(runtime,'git_blob',side_effect=source_blob),patch.object(runtime,'source_inputs',return_value={}),patch.object(runtime.legacy,'engine_identity',return_value='fixed'):
                (folder/'manifest.json').write_text(json.dumps(manifest))
                with self.assertRaisesRegex(ValueError,'Cocos WebSocket'): runtime.sdk_manifest(definition,'android',sdk_root=root)
                manifest['nativeContracts']={'cocos.websocket':runtime.native_contract.describe_websocket(lambda name:source_blob(commit,name),'android')}
                (folder/'manifest.json').write_text(json.dumps(manifest))
                with self.assertRaisesRegex(ValueError,'Incomplete SDK'): runtime.sdk_manifest(definition,'android',sdk_root=root)
                name='gomoku-capability-debug.aar'; raw=b'gomoku-sdk-fixture'; (folder/name).write_bytes(raw)
                manifest['files'][name]=dict(bytes=len(raw),sha256=bundle.digest(raw)); (folder/'manifest.json').write_text(json.dumps(manifest))
                self.assertEqual(runtime.sdk_manifest(definition,'android',sdk_root=root)[1]['engineBuildId'],'fixed')
                (folder/name).write_bytes(b'corrupt')
                with self.assertRaisesRegex(ValueError,'integrity'): runtime.sdk_manifest(definition,'android',sdk_root=root)


if __name__ == '__main__': unittest.main()
