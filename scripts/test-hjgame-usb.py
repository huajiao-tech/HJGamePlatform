#!/usr/bin/env python3
"""Offline V2 USB packaging/transfer regressions. No devices, server or database."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
from hjgame import usb, bundle, devices
import catalog_signing
from catalog_test_fixture import install_test_identity


class USBTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(); self.addCleanup(self.temporary.cleanup)
        self.root=Path(self.temporary.name).resolve()
        install_test_identity(self, self.root)
        self.real_mode_writer=devices.usb_write_mode
        writer=patch.object(devices,'usb_write_mode'); self.mode_writer=writer.start(); self.addCleanup(writer.stop)

    def package(self, game='probe', platform='android', modern=True):
        folder=self.root/game; folder.mkdir(exist_ok=True)
        (folder/'cc.config.json').write_text(json.dumps(dict(name=game,deps=[],hasPreloadScript=True,scenes={'db://assets/'+game+'/scenes/Main.scene':{}})))
        (folder/'index.js').write_text('export {};')
        definition=dict(gameId=game,version='1.2.3',entryScene='assets/scenes/Main.scene',minSdkVersion='0.4.1')
        if modern: definition['packageFormat']='sdk-versioned'
        else: definition.update(schemaVersion=1,templateVersion=1,runtimeSourceCommit='a'*40,packageFormat='legacy')
        return Path(bundle.write_package(folder,definition,platform,'historical-engine',self.root/'packages')['package'])

    def receipt(self, record, **changes):
        value=dict(schemaVersion=2,mode='hjgame-usb',workspaceId='a'*32,revision=1,**{k:v for k,v in record.items() if k!='package'})
        value.update(changes)
        return bundle.encoded(catalog_signing.sign(bundle.encoded(value)))

    def test_modern_package_is_identical_across_platforms_and_can_be_inspected_for_each(self):
        paths=[self.package(platform=p) for p in ('android','ios','harmony')]
        self.assertEqual(len(set(p.read_bytes() for p in paths)),1)
        for p in ('android','ios','harmony'):
            record=usb.inspect_package(paths[0],p)
            self.assertEqual(record['platform'],p); self.assertEqual(record['version'],'1.2.3')

    def test_legacy_platform_remains_bound_and_header_is_not_rewritten_for_usb(self):
        path=self.package(modern=False); before=path.read_bytes()
        self.assertEqual(usb.inspect_package(path,'android')['version'],'1.2.3')
        with self.assertRaises(ValueError):usb.inspect_package(path,'ios')
        with zipfile.ZipFile(path) as archive:
            value=json.loads(archive.read('manifest.json'))
            self.assertNotIn('minSdkVersion',value); self.assertEqual(value['engineBuildId'],'historical-engine')
        self.assertEqual(path.read_bytes(),before)

    def test_duplicate_game_is_rejected_before_signing_state_or_device_writes(self):
        path=self.package()
        with patch.object(devices,'usb_stage') as stage, patch.object(devices,'usb_read') as read:
            with self.assertRaisesRegex(ValueError,'duplicate'):usb.push([path,path],'android','device','app',self.root)
            stage.assert_not_called();read.assert_not_called()
        self.assertFalse((self.root/'.hjgame').exists())

    def test_two_games_are_signed_and_pushed_independently(self):
        paths=[self.package('billiards'),self.package('gomoku')]
        with patch.object(devices,'usb_stage') as stage,patch.object(devices,'usb_read',return_value=None):
            result=usb.push(paths,'android','device','app',self.root)
        self.assertTrue(result['complete']);self.assertEqual(stage.call_count,2)
        for call,game in zip(stage.call_args_list,['billiards','gomoku']):
            payload=usb.verify_receipt(call.args[-1],'android',game)
            self.assertEqual(payload['version'],'1.2.3');self.assertNotIn('runtimeSourceCommit',payload)
        self.assertEqual([r['status'] for r in result['games']],['pending','pending'])
        self.mode_writer.assert_called_once_with('android','device','app','usb')

    def test_failure_in_b_reports_partial_result_without_replacing_a(self):
        with patch.object(devices,'usb_stage',side_effect=[None,ValueError('failed')]),patch.object(devices,'usb_read',return_value=None):
            result=usb.push([self.package('billiards'),self.package('gomoku')],'android','device','app',self.root)
        self.assertFalse(result['complete']);self.assertEqual(result['games'][0]['status'],'pending')
        self.assertEqual(result['games'][1]['currentPackage'],'unchanged')
        self.mode_writer.assert_not_called()

    def test_mode_write_failure_keeps_push_incomplete(self):
        self.mode_writer.side_effect=ValueError('write failed')
        with patch.object(devices,'usb_stage'),patch.object(devices,'usb_read',return_value=None):
            result=usb.push([self.package()],'android','device','app',self.root)
        self.assertFalse(result['complete']);self.assertEqual(result['modeStatus'],'write-failed')

    def test_mode_query_is_read_only_and_defaults_to_network(self):
        with patch.object(devices,'usb_read',return_value=None):
            result=usb.mode('android','device','app')
        self.assertEqual(result['mode'],'network');self.assertFalse(result['configured']);self.mode_writer.assert_not_called()

    def test_mode_query_rejects_invalid_control_and_set_uses_shared_writer(self):
        for raw in [b'{}',b'{"mode":true}',b'{"mode":"other"}',b'{"mode":"usb","extra":1}']:
            with self.subTest(raw=raw),patch.object(devices,'usb_read',return_value=raw),self.assertRaises(ValueError):
                usb.mode('android','device','app')
        with patch.object(devices,'usb_read',return_value=b'{"mode":"network"}'):
            self.assertEqual(usb.mode('android','device','app','network')['mode'],'network')
        self.mode_writer.assert_called_once_with('android','device','app','network')

    def test_owner_and_revision_are_per_game_and_do_not_depend_on_runtime(self):
        a=usb.next_revision(self.root,'billiards');b=usb.next_revision(self.root,'gomoku');again=usb.next_revision(self.root,'billiards')
        self.assertEqual((a['revision'],b['revision'],again['revision']),(1,1,2))
        self.assertEqual(a['workspaceId'],again['workspaceId']);self.assertNotEqual(a['workspaceId'],b['workspaceId'])
        self.assertNotIn('runtimeSourceCommit',again)

    def test_receipt_requires_signature_exact_types_and_matching_game_platform(self):
        record=usb.inspect_package(self.package(),'android');raw=self.receipt(record)
        self.assertEqual(usb.verify_receipt(raw,'android','probe')['revision'],1)
        for changes in [dict(revision=True),dict(revision='1'),dict(revision=0),dict(platform='ios'),dict(gameId='../other'),dict(extra=1)]:
            with self.subTest(changes=changes),self.assertRaises(ValueError):usb.verify_receipt(self.receipt(record,**changes),'android','probe')
        value=json.loads(raw);value['signatureBase64']='AAAA'
        with self.assertRaises(ValueError):usb.verify_receipt(json.dumps(value).encode(),'android','probe')

    def test_corrupt_inventory_is_rejected_before_any_device_write(self):
        path=self.package()
        with zipfile.ZipFile(path) as archive: data={name:archive.read(name) for name in archive.namelist()}
        data['bundle/index.js']=b'changed'
        broken=self.root/'broken.zip'
        with zipfile.ZipFile(broken,'w') as archive:
            for name,raw in data.items():archive.writestr(name,raw)
        with patch.object(devices,'usb_stage') as stage:
            with self.assertRaises(ValueError):usb.push([broken],'android','device','app',self.root)
            stage.assert_not_called()

    def test_android_transfer_only_publishes_staging_and_pending_not_game_zip(self):
        record=usb.inspect_package(self.package(),'android');receipt=self.receipt(record)
        result=subprocess.CompletedProcess([],0,b'HJGAME_USB_PENDING_V2',b'')
        with patch.object(subprocess,'run',return_value=result) as run,patch.object(devices,'usb_read',return_value=receipt):
            # Signature validation remains exercised outside the transport mock.
            with patch.object(usb,'verify_receipt',return_value=usb.verify_receipt(receipt,'android','probe')):
                devices.usb_stage('android','device','app',record,receipt)
        command=run.call_args.args[0][-1]
        self.assertIn('incoming/1-',command);self.assertIn('pending.json',command);self.assertNotIn('/game.zip',command)

    def test_ios_corrupt_readback_does_not_publish_pending_or_replace_current(self):
        record=usb.inspect_package(self.package(),'ios');receipt=self.receipt(record)
        def listing(device,app,parent):
            names={'Library':['Application Support'],'Library/Application Support':['usb'],'Library/Application Support/usb':['games'],'Library/Application Support/usb/games':['probe'],
                   'Library/Application Support/usb/games/probe':['incoming','game.zip','current.json'],'Library/Application Support/usb/games/probe/incoming':[]}[parent]
            return [dict(name=n,resources=dict(isSymbolicLink=False)) for n in names]
        def copy_from(args,**kwargs):
            Path(args[args.index('--destination')+1]).write_bytes(b'corrupt')
            return subprocess.CompletedProcess(args,0,b'',b'')
        verified=usb.verify_receipt(receipt,'ios','probe')
        with patch.object(usb,'verify_receipt',return_value=verified),patch.object(devices,'_ios_files',side_effect=listing),patch.object(devices,'_ios_usb_copy') as copy,patch.object(subprocess,'run',side_effect=copy_from):
            with self.assertRaisesRegex(ValueError,'read-back'):devices.usb_stage('ios','device','app',record,receipt)
        self.assertTrue(all('/incoming/' in call.args[-1] for call in copy.call_args_list))

    def test_bad_or_unknown_local_receipt_is_visible_in_list(self):
        with patch.object(devices,'usb_games',return_value=['probe']),patch.object(devices,'usb_read',return_value=b'{}'):
            result=usb.listing('android','device','app')
        self.assertEqual(result['games'][0]['status'],'invalid-local-receipt')

    def test_harmony_discovery_is_bounded_and_cannot_be_used_as_an_authorization(self):
        def receive(prefix, app, relative, target, optional=False, root=None):
            self.assertEqual(root, devices.HARMONY_USB_PARENT)
            target.write_bytes(b' ' * 65537)
            return True
        with patch.object(devices,'harmony_device',return_value=['hdc']),patch.object(devices,'harmony_receive',side_effect=receive):
            with self.assertRaisesRegex(ValueError,'exceeds limit'):devices.usb_games('harmony','device','app')

    def test_ios_mode_uses_existing_container_copy_for_application_support(self):
        copies=[]
        def copy(device, app, source, destination):
            copies.append(destination)
            self.assertEqual(Path(source).name, 'Application Support')
            self.assertEqual((Path(source)/'usb/mode.json').read_bytes(), b'{"mode":"usb"}')
        with patch.object(devices,'_ios_files',return_value=[]),patch.object(devices,'_ios_usb_copy',side_effect=copy),patch.object(devices,'usb_read',return_value=b'{"mode":"usb"}'):
            self.real_mode_writer('ios','device','app','usb')
        self.assertEqual(copies, ['Library/Application Support'])

    def test_harmony_mode_uses_sibling_directory_without_changing_v1(self):
        result=subprocess.CompletedProcess([],0,b'FileTransfer finish',b'')
        with patch.object(devices,'harmony_device',return_value=['hdc']),patch.object(subprocess,'run',return_value=result) as run,patch.object(devices,'usb_read',return_value=b'{"mode":"network"}'):
            self.real_mode_writer('harmony','device','app','network')
        self.assertEqual(run.call_args.args[0][-1], '/data/storage/el2/base/haps/entry/files/game-platform-v2/')
        self.assertEqual(devices.HARMONY_ROOT, '/data/storage/el2/base/haps/entry/files/hjgame-dev/')

    def test_original_headers_are_frozen_as_reference_not_future_resource_versions(self):
        root=Path(__file__).resolve().parent/'fixtures/hjgame/legacy'
        for game in ('billiards','gomoku'):
            for platform in ('android','ios','harmony'):
                value=json.loads((root/game/(platform+'.json')).read_bytes());manifest=value['manifest']
                self.assertEqual(manifest['schemaVersion'],3);self.assertEqual(manifest['runtimeApiVersion'],1)
                self.assertEqual(manifest['gameId'],game);self.assertEqual(manifest['platform'],platform)
                self.assertNotIn('minSdkVersion',value['manifestFields'])
                if platform=='android':self.assertNotIn('requiredCapabilities',value['manifestFields'])
                else:self.assertEqual(manifest['requiredCapabilities'],[])
                self.assertRegex(value['referenceArchiveSHA256'],'^[a-f0-9]{64}$')
                folder=self.root/(game+'-'+platform); folder.mkdir()
                scene=manifest['entryScene']
                (folder/'cc.config.json').write_text(json.dumps(dict(name=game,deps=[],hasPreloadScript=True,
                    scenes={'db://assets/'+game+'/scenes/'+scene+'.scene':{}})))
                (folder/'index.js').write_text('export {};')
                definition=dict(schemaVersion=1,templateVersion=1,runtimeSourceCommit='a'*40,packageFormat='legacy',
                    gameId=game,version='1.2.3',entryScene='assets/scenes/'+scene+'.scene',minSdkVersion='0.4.1')
                record=bundle.write_package(folder,definition,platform,'selected-target-sdk-engine',self.root/'packages')
                with zipfile.ZipFile(record['package']) as archive: generated=json.loads(archive.read('manifest.json'))
                self.assertEqual(sorted(generated),value['manifestFields'])
                for field in ('schemaVersion','gameId','platform','runtimeApiVersion','bundleName','entryScene'):
                    self.assertEqual(generated[field],manifest[field])
                if platform!='android':self.assertEqual(generated['requiredCapabilities'],manifest['requiredCapabilities'])
                self.assertEqual(generated['engineBuildId'],'selected-target-sdk-engine')
                self.assertEqual(generated['version'],'1.2.3','resource version must remain independently releasable')


if __name__=='__main__':unittest.main()
