#!/usr/bin/env python3
"""Profile boundaries: new Bundle exports must not read an SDK or reset USB state."""
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile
sys.path.insert(0, str(Path(__file__).resolve().parent))
from hjgame import project, bundle, runtime, independent, cli, targets, usb, release, kit


class IndependentProfiles(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.config = project.initialize(self.root / 'new-game', 'new-game', minimum='0.4.1')
        self.definition = project.load(self.config)
        self.creator = self.root / 'CocosCreator'
        self.creator.write_text('#!/bin/sh\nexit 97\n')
        self.creator.chmod(0o755)

    def save(self, value):
        self.config.write_text(json.dumps(value))

    def package(self):
        folder = self.root / 'exported'; folder.mkdir(exist_ok=True)
        (folder / 'cc.config.json').write_text(json.dumps(dict(name='new-game', deps=[],
            scenes={'db://assets/new-game/scenes/Main.scene': 0}, hasPreloadScript=True)))
        (folder / 'index.js').write_text('System.register([],function(){return {execute:function(){}}});')
        return bundle.write_package(folder, self.definition, 'android', None, self.root / 'packages')

    def test_four_author_fields_and_explicit_initializer_floor(self):
        self.assertEqual(set(self.definition), project.INDEPENDENT_FIELDS)
        self.assertTrue(project.is_independent(self.definition))
        self.assertEqual(bundle.package_mode(self.definition), 'sdk-versioned')
        for p in ('android', 'ios', 'harmony'):
            self.assertEqual(project.for_platform(self.definition, p), self.definition)
        with self.assertRaisesRegex(ValueError, 'choose --min-sdk-version'):
            project.initialize(self.root / 'undecided', 'undecided')
        self.assertFalse((self.root / 'undecided').exists())
        with self.assertRaisesRegex(ValueError, 'does not take --runtime'):
            project.initialize(self.root / 'conflict', 'conflict', 'a'*40, minimum='0.4.1')

    def test_scene_names_accept_the_existing_sdk_identifier_range(self):
        original = self.config.parent / self.definition['entryScene']
        dotted = original.with_name('Main.v1.scene'); dotted.write_bytes(original.read_bytes())
        self.save(dict(self.definition,entryScene='assets/scenes/Main.v1.scene'))
        self.assertEqual(project.load(self.config)['entryScene'],'assets/scenes/Main.v1.scene')

    def test_public_usb_hosts_match_their_projects(self):
        self.assertEqual(cli.default_demo_host('android'), 'example.hjgame.host')
        self.assertEqual(cli.default_demo_host('ios'), 'dev.gameplatform.demo')
        self.assertEqual(cli.default_demo_host('harmony'), 'dev.gameplatform.demo.harmony')
        args = cli.parser().parse_args(['usb', 'list', '--device', 'harmony:qa'])
        self.assertEqual(args.app, 'demo')
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            cli.parser().parse_args(['usb', 'list', '--device', 'harmony:qa', '--app', 'private-host'])

    def test_explicit_035_is_retired_but_pinned_initialization_remains(self):
        retired = self.root / 'retired'
        error = io.StringIO()
        with contextlib.redirect_stderr(error):
            self.assertEqual(cli.main(['init', '--directory', str(retired), '--game-id', 'retired',
                                       '--runtime', 'a' * 40, '--min-sdk-version', '0.3.5']), 2)
        self.assertIn('version >= 0.4.1', error.getvalue())
        self.assertFalse(retired.exists())
        pinned = project.load(project.initialize(self.root / 'pinned', 'pinned', 'a' * 40))
        self.assertEqual(pinned['runtimeSourceCommit'], 'a' * 40)
        self.assertEqual(pinned['minSdkVersion'], '0.4.1')
        self.assertEqual(bundle.package_mode(pinned), 'sdk-versioned')
        self.assertFalse(project.is_independent(pinned))

    def test_development_check_reports_both_config_profiles(self):
        pinned = project.initialize(self.root / 'pinned', 'pinned', 'a' * 40)
        checker = Path(__file__).with_name('check-game-development.py')
        result = subprocess.check_output([sys.executable, checker, self.config, pinned], text=True)
        template, independent_game, pinned_game = json.loads(result)['projects']
        self.assertEqual(template['minSdkVersion'], '0.4.1')
        self.assertEqual(independent_game['minSdkVersion'], '0.4.1')
        self.assertNotIn('runtimeSourceCommit', independent_game)
        self.assertEqual(pinned_game['runtimeSourceCommit'], 'a' * 40)

    def test_invalid_or_ambiguous_configs_never_fall_back(self):
        cases = [dict(self.definition, minSdkVersion=v) for v in ('', None, 0.4, '0.4', '0.4.01', '0.3.5', '0.4.0')]
        cases += [{k:v for k,v in self.definition.items() if k!='minSdkVersion'},
                  dict(self.definition, packageFormat='legacy'), dict(self.definition, adapter='core'),
                  dict(self.definition, targets={'android':{'runtimeSourceCommit':'a'*40}}),
                  dict(self.definition, runtimeSourceCommit='a'*40)]
        for value in cases:
            with self.subTest(config=value):
                self.save(value)
                with self.assertRaises(ValueError): project.load(self.config)
        with self.assertRaisesRegex(ValueError, 'require sdk-versioned'):
            bundle.package_mode(dict(self.definition, packageFormat='legacy'))

    def test_dispatch_bypasses_all_sdk_lookups_and_rejects_legacy_overrides(self):
        with patch.dict(os.environ, {'HJGAME_CREATOR': str(self.creator)}), \
             patch.object(runtime, 'creator_executable', wraps=runtime.creator_executable) as creator, \
             patch.object(runtime, 'sdk_manifest', side_effect=AssertionError('SDK lookup')) as sdk, \
             patch.object(runtime, 'git_blob', side_effect=AssertionError('SDK Git snapshot')) as snapshot, \
             patch.object(subprocess, 'run', side_effect=AssertionError('No Creator process in routing test')) as run, \
             patch.object(independent, 'build', return_value={'profile':'independent'}) as export:
            for p in ('android', 'ios', 'harmony'):
                self.assertEqual(runtime.build(self.config, p), {'profile':'independent'})
            self.assertEqual(export.call_count, 3)
            with self.assertRaisesRegex(ValueError, 'require sdk-versioned'):
                runtime.build(self.config, 'android', package_format='legacy')
            with self.assertRaisesRegex(ValueError, 'does not consume --sdk-root'):
                runtime.build(self.config, 'android', sdk_root=self.root / 'missing-cache')
            self.assertEqual(export.call_count, 3)
            self.assertEqual(creator.call_count, 5)
            sdk.assert_not_called(); snapshot.assert_not_called(); run.assert_not_called()

    def test_build_requires_creator_before_config_or_sdk_work(self):
        environment = {key: value for key, value in os.environ.items()
                       if key not in ('HJGAME_CREATOR', 'COCOS_CREATOR')}
        with patch.dict(os.environ, environment, clear=True), \
             patch.object(project, 'load', side_effect=AssertionError('No config work')) as load, \
             patch.object(runtime, 'sdk_manifest', side_effect=AssertionError('No SDK work')) as sdk, \
             patch.object(independent, 'build', side_effect=AssertionError('No export')) as export, \
             patch.object(subprocess, 'run', side_effect=AssertionError('No subprocess')) as run, \
             patch.object(subprocess, 'check_output', side_effect=AssertionError('No source query')) as check:
            for config in (self.config, self.root / 'missing.json'):
                with self.subTest(config=config), self.assertRaisesRegex(ValueError, 'Cocos Creator is not configured'):
                    runtime.build(config, 'android')
            load.assert_not_called(); sdk.assert_not_called(); export.assert_not_called()
            run.assert_not_called(); check.assert_not_called()
        self.assertFalse((self.config.parent / '.hjgame/exports').exists())

    def test_zip_retains_reader_fields_without_fake_export_identity(self):
        row = self.package()
        with zipfile.ZipFile(row['package']) as archive:
            manifest = json.loads(archive.read('manifest.json'))
        self.assertEqual(set(manifest), {'schemaVersion','gameId','version','runtimeApiVersion','bundleName','entryScene','files','minSdkVersion'})
        self.assertEqual((manifest['schemaVersion'],manifest['minSdkVersion']), (4,'0.4.1'))
        for key in ('engineBuildId','runtimeSourceCommit','requiredCapabilities'): self.assertNotIn(key, row)
        for p in ('android','ios','harmony'): usb.inspect_package(row['package'], p)

    def test_prepare_and_game_settings_proof_without_sdk_files(self):
        settings = self.config.parent / 'settings/v2/packages'; settings.mkdir(parents=True)
        (settings / 'project.json').write_text('{"general":{"designResolution":{"width":720,"height":850}}}')
        evidence = {'inputs':independent.inputs(self.config, self.definition), 'nativeExport':{}}
        with patch.object(runtime,'git_blob',side_effect=AssertionError('SDK snapshot')), \
             patch.object(runtime,'sdk_manifest',side_effect=AssertionError('SDK lookup')):
            folder = independent.prepare(self.config,self.definition,'android','debug',evidence,'a'*32,1)
        self.assertTrue((folder / 'assets/new-game/scenes/Main.scene').is_file())
        self.assertFalse((folder / 'assets/launcher').exists())
        self.assertNotIn('runtimeSourceCommit', (folder / 'hjgame-build.json').read_text())
        self.assertIn('settings/v2/packages/project.json', [x['path'] for x in evidence['inputs']])
        self.assertEqual(json.loads((folder / 'package.json').read_text()),json.loads((self.config.parent / 'package.json').read_text()))

    def test_doctor_has_no_sdk_dependency_and_legacy_release_refuses_early(self):
        output = io.StringIO()
        with patch.object(cli,'creator_executable'), patch('hjgame.doctor.inspect',return_value={'issues':[]}), \
             patch.object(independent,'native_options',return_value={}), \
             patch.object(runtime,'sdk_manifest',side_effect=AssertionError('SDK lookup')), contextlib.redirect_stdout(output):
            self.assertEqual(cli.main(['doctor','--config',str(self.config),'--platform','all-native']),0)
        self.assertEqual(set(json.loads(output.getvalue())['targets']), {'android','ios','harmony'})
        with patch.object(runtime,'source_identity',side_effect=AssertionError('No release side effects')):
            with self.assertRaisesRegex(ValueError,'legacy shared-catalog release'):
                release.trigger(self.config,None,'test')

    def test_cli_release_rejects_independent_after_creator_check_without_publication(self):
        error = io.StringIO()
        with patch.dict(os.environ, {'HJGAME_CREATOR': str(self.creator)}), \
             patch.object(cli, 'creator_executable', wraps=cli.creator_executable) as creator, \
             patch.object(runtime, 'source_identity', side_effect=AssertionError('No release source query')) as source, \
             patch.object(runtime, 'build', side_effect=AssertionError('No legacy build')) as build, \
             patch.object(subprocess, 'run', side_effect=AssertionError('No uploader or executor')) as run, \
             patch.object(subprocess, 'check_output', side_effect=AssertionError('No source or device query')) as check, \
             contextlib.redirect_stderr(error):
            self.assertEqual(cli.main(['release', '--config', str(self.config), '--env', 'test']), 2)
        self.assertIn('legacy shared-catalog release', error.getvalue())
        creator.assert_called_once_with(); source.assert_not_called(); build.assert_not_called()
        run.assert_not_called(); check.assert_not_called()
        self.assertFalse((self.config.parent / '.hjgame/releases').exists())

    def test_dev_uses_v2_ownership_and_no_transfer_is_read_only(self):
        record = self.package()
        owner = usb.next_revision(self.config.parent,'new-game')
        state = self.config.parent / '.hjgame/usb-v2/new-game/owner.json'
        before = state.read_bytes()
        with patch.object(cli,'creator_executable'), patch.object(runtime,'build',return_value=record), \
             patch('hjgame.development.snapshot',side_effect=AssertionError('Legacy shared catalog')), \
             patch.object(usb,'push',return_value={'complete':True}) as transfer, \
             patch.object(targets,'remember'), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(['dev','--config',str(self.config),'--device','android:probe','--app','demo','--no-transfer']),0)
            transfer.assert_not_called(); self.assertEqual(state.read_bytes(),before)
            self.assertEqual(cli.main(['dev','--config',str(self.config),'--device','android:probe','--app','demo']),0)
            self.assertEqual(transfer.call_args.kwargs['root'],self.config.parent)
        after = usb.next_revision(self.config.parent,'new-game')
        self.assertEqual(after['workspaceId'],owner['workspaceId'])
        self.assertEqual(after['revision'],owner['revision']+1)

    def test_disabled_profile_uses_mode_without_resetting_owner_or_requiring_restart(self):
        owner = usb.next_revision(self.config.parent,'new-game')
        with patch.object(usb,'mode',return_value={'mode':'network'}) as mode, \
             patch('hjgame.devices.disable',side_effect=AssertionError('No legacy shared mode')), \
             contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(cli.main(['dev','--config',str(self.config),'--device','android:probe','--app','demo','--disable-local']),0)
        mode.assert_called_once_with('android','probe','example.hjgame.host','network')
        self.assertFalse(json.loads(output.getvalue())['restartRequired'])
        self.assertEqual(json.loads((self.config.parent / '.hjgame/usb-v2/new-game/owner.json').read_text()),owner)

    def test_sdk_independent_capsule_and_game_entry_keep_integrity_without_runtime_sha(self):
        archive = self.root / 'tools.tar.gz'
        args = ['kit', '--output', str(archive)]
        self.assertEqual(cli.parser().parse_args(args).profile, 'independent')
        self.assertEqual(cli.parser().parse_args([*args, '--profile', 'legacy']).profile, 'legacy')
        with patch.object(runtime,'source_identity',return_value={'sourceCommit':'b'*40,'sourceDirty':False}), \
             patch.object(kit.subprocess,'check_output',return_value='hjgame\n'), \
             patch.object(runtime,'git_blob',return_value=b'#!/usr/bin/env python3\n'), \
             patch.object(runtime,'sdk_manifest',side_effect=AssertionError('Independent tools must not inspect SDKs')):
            record = kit.build(archive)
        with tarfile.open(archive) as capsule:
            meta = json.loads(capsule.extractfile('.hjgame-toolkit.json').read())
            self.assertEqual(set(meta['files']), {'hjgame'})
            self.assertNotIn('runtimeSourceCommit', meta)
            self.assertEqual(meta['profile'],'independent')
        setup = [sys.executable,str(self.config.parent / 'hjgame'),'setup','--kit',str(archive),'--sha256',record['sha256']]
        result = subprocess.run(setup,capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        lock = json.loads((self.config.parent / 'hjgame.tools.json').read_text())
        self.assertEqual(lock['profile'],'independent'); self.assertNotIn('runtimeSourceCommit',lock)
        tool = self.config.parent / '.hjgame' / ('toolkit-'+record['sha256']) / 'hjgame'
        tool.write_text('tampered')
        refused = subprocess.run([sys.executable,str(self.config.parent / 'hjgame'),'--help'],capture_output=True,text=True)
        self.assertEqual(refused.returncode,2); self.assertIn('Toolkit file mismatch',refused.stderr)
        with self.assertRaisesRegex(ValueError,'do not take --runtime'):
            kit.build(self.root/'bad-kit.tar.gz','a'*40,profile='independent')
        with self.assertRaisesRegex(ValueError,'Legacy toolkits require'):
            kit.build(self.root/'bad-legacy.tar.gz', profile='legacy')

    def test_records_and_remembered_device_need_no_runtime_sha(self):
        row = dict(self.package(), profile='independent', producerCommit='actual-tools', gameSourceCommit=None, localDevelopment=True)
        result = runtime.export_packages(self.config,[row],'debug')
        self.assertIn('/dist/hjgame/independent/debug/0.1.0/',result['records'])
        targets.remember(self.config,'demo','android','probe')
        saved = json.loads((self.config.parent / '.hjgame/targets.json').read_text())['demo']
        self.assertEqual(saved,{'platform':'android','device':'probe','profile':'independent'})
        self.assertNotIn('runtimeSourceCommit',Path(result['records']).read_text())


if __name__ == '__main__': unittest.main()
