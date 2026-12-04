#!/usr/bin/env python3
"""Driver boundary tests; no device or real fixture is accessed."""
import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import tarfile
from types import SimpleNamespace
import subprocess
import sys
import unittest
from unittest import mock
from contextlib import redirect_stdout
import io
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('driver',ROOT/'scripts/test-harmony-platform-v2.py')
driver=importlib.util.module_from_spec(spec);spec.loader.exec_module(driver)
class DriverTests(unittest.TestCase):
 def report(self):
  return {'schema':1,'runId':'a'*32,'scenario':'load','passed':True,'reason':'completed','cycles':1,
   'events':[{'event':x,'timeMs':1,'cycle':0} for x in ('game_started','authoritative_joined','authoritative_left','game_destroyed')]}
 def test_complete(self):
  value=self.report();self.assertEqual(driver.validate_report(value,'a'*32,'load'),value)
 def test_no_destroy_not_success(self):
  value=self.report();value['events'].pop()
  with self.assertRaises(ValueError):driver.validate_report(value,'a'*32,'load')
 def test_renewal_requires_one_real_expiry_and_reconnection(self):
  value=self.report();value['scenario']='renewal'
  for name in ('expire_code','code_updated','reauth_connected'):
   value['events'].append({'event':name,'timeMs':2,'cycle':0})
  self.assertEqual(driver.validate_report(value,'a'*32,'renewal'),value)
  for missing in ('expire_code','code_updated','reauth_connected'):
   broken={**value,'events':[v for v in value['events'] if v['event']!=missing]}
   with self.subTest(missing=missing):
    with self.assertRaises(ValueError):driver.validate_report(broken,'a'*32,'renewal')
 def test_renewal_fault_control_stays_local_and_requires_callback_evidence(self):
  for url in ('http://example.invalid:4000','http://127.0.0.1:4000/path','https://127.0.0.1:4000'):
   with self.assertRaises(ValueError):driver.RenewalFault({'admin_url':url},'uid','a'*32)
  fault=driver.RenewalFault({'admin_url':'http://127.0.0.1:4000','admin_token':'private'},'uid','a'*32)
  initial={'id':11,'path':'/callbacks/get_sstoken','action':'response','valid_signature':True}
  refresh={'id':12,'path':'/callbacks/update_sstoken','action':'response','valid_signature':True}
  reauth={'id':13,'path':'/callbacks/get_sstoken','action':'normal','valid_signature':True}
  with mock.patch.object(fault,'rows',return_value=[initial,refresh,reauth]),mock.patch.object(fault,'scenario') as scenario:
   fault.poll();self.assertTrue(fault.switched)
   self.assertEqual(scenario.call_args.args[0],'/callbacks/update_sstoken')
   self.assertEqual(scenario.call_args.args[1]['ret_code'],2009)
   self.assertTrue(all(fault.evidence().values()))
   fault.clear();self.assertEqual(scenario.call_args.args[0],'/callbacks/__unused_harmony_rule')
  with mock.patch.object(fault,'rows',return_value=[initial,refresh,{**reauth,'valid_signature':False}]):
   self.assertFalse(fault.evidence()['signaturesValid'])
 def test_mock_get_and_post_both_unwrap_the_independent_envelope(self):
  fault=driver.RenewalFault({'admin_url':'http://127.0.0.1:4000','admin_token':'private'},'uid','a'*32)
  for body in (None,{'kind':'ss'}):
   with mock.patch.object(fault.opener,'open',return_value=io.StringIO(json.dumps({'ret_code':0,'data':[{'id':1}]}))):
    self.assertEqual(fault.admin('/__test/journal',body),[{'id':1}])
  with mock.patch.object(fault.opener,'open',return_value=io.StringIO(json.dumps({'ret_code':2008,'data':None}))):
   with self.assertRaises(RuntimeError):fault.admin('/__test/journal')
 def test_unknown_fields_cannot_leak(self):
  value=self.report();value['token']='sentinel'
  with self.assertRaises(ValueError):driver.validate_report(value,'a'*32,'load')
 def test_unknown_event_cannot_leak(self):
  value=self.report();value['events'][0]['event']='sentinel-secret'
  with self.assertRaises(ValueError):driver.validate_report(value,'a'*32,'load')
 def test_stale_run_rejected(self):
  with self.assertRaises(ValueError):driver.validate_report(self.report(),'b'*32,'load')
 def test_non_owned_device_rejected(self):
  with tempfile.TemporaryDirectory() as path:
   with self.assertRaises(ValueError):driver.device_marker(Path(path))
 def test_only_exact_api24_image_accepted(self):
  with tempfile.TemporaryDirectory() as path:
   base=Path(path);image=base/'HarmonyOS-6.0.0/phone';image.mkdir(parents=True)
   (image/'sdk-pkg.json').write_text(json.dumps({'data':{'apiVersion':'20','version':'6.0.0.48','platformVersion':'6.0.0'}}))
   self.assertEqual([x['api'] for x in driver.images(base)],[20]);self.assertFalse(any(x['api']==24 for x in driver.images(base)))
 def test_no_real_har_no_build(self):
  with tempfile.TemporaryDirectory() as path:
   with self.assertRaises(driver.Blocked):driver.inspect_har(Path(path)/'absent.har')
 def har(self, path, changes=None, legacy_hash=False, test_artifact=True):
  environments={'schema':3,'hostContract':2,'testArtifact':test_artifact,'environments':{'test':{}}}
  raw=json.dumps(environments).encode();launcher=b'fixed current Launcher'
  manifest={'schema':3,'hostContract':2,'minimumAPI':14,'compileOnly':False,
    'launcherSHA256':hashlib.sha256(launcher).hexdigest()}
  manifest.update(changes or {})
  if legacy_hash: manifest['gameExportSHA256']=manifest.pop('launcherSHA256')
  prefix='package/src/main/resources/rawfile/Resources/'
  with tarfile.open(path,'w:gz') as package:
   for name,data in [(prefix+'sdk-manifest.json',json.dumps(manifest).encode()),
      (prefix+'assets/main/index.js',launcher),
      ('package/libs/arm64-v8a/libcocos.so',b'fixture native payload')]:
    info=tarfile.TarInfo(name);info.size=len(data);package.addfile(info,io.BytesIO(data))
  return manifest
 def test_current_har_manifest_is_accepted(self):
  with tempfile.TemporaryDirectory() as temporary:
   path=Path(temporary)/'current.har';expected=self.har(path)
   self.assertEqual(driver.inspect_har(path),expected)
 def test_current_har_still_rejects_wrong_identity_or_hash(self):
  for changes in ({'minimumAPI':24},{'launcherSHA256':'0'*64},{'compileOnly':True}):
   with self.subTest(changes=changes),tempfile.TemporaryDirectory() as temporary:
    path=Path(temporary)/'invalid.har';self.har(path,changes)
    with self.assertRaisesRegex(ValueError,'artifact_pairing_invalid'):driver.inspect_har(path)
 def test_old_export_hash_cannot_replace_the_launcher_hash(self):
  with tempfile.TemporaryDirectory() as temporary:
   path=Path(temporary)/'legacy.har';self.har(path,legacy_hash=True)
   with self.assertRaisesRegex(ValueError,'artifact_pairing_invalid'):driver.inspect_har(path)
 def test_har_has_no_environment_binding(self):
  with tempfile.TemporaryDirectory() as temporary:
   path=Path(temporary)/'shared.har';expected=self.har(path,test_artifact=False)
   self.assertEqual(driver.inspect_har(path),expected)
 def test_har_rejects_stale_environment_file(self):
  with tempfile.TemporaryDirectory() as temporary:
   path=Path(temporary)/'shared.har';self.har(path)
   with tarfile.open(path,'r:gz') as source:
    contents=[(member.name,source.extractfile(member).read()) for member in source.getmembers()]
   contents.append(('package/src/main/resources/rawfile/Resources/platform-environments.json',b'{}'))
   with tarfile.open(path,'w:gz') as package:
    for name,data in contents:
     member=tarfile.TarInfo(name);member.size=len(data);package.addfile(member,io.BytesIO(data))
   with self.assertRaisesRegex(ValueError,'obsolete_environment_table'):driver.inspect_har(path)

 def test_unsigned_requires_owned_created_api24_device(self):
  with tempfile.TemporaryDirectory() as path:
   hap=Path(path)/'fixture.hap';hap.write_bytes(b'test')
   args=SimpleNamespace(signed_hap=None,unsigned_hap=hap)
   owner={'owner':'billiards-platform-v2-local-e2e','created':True,'api':24}
   self.assertEqual(driver.journey_hap(args,owner,24),hap)
   for changes,api in [({'owner':'other'},24),({'created':False},24),({'cleaned':True},24),({'api':20},24),({},20)]:
    with self.subTest(changes=changes,api=api):
     with self.assertRaises(driver.Blocked):driver.journey_hap(args,{**owner,**changes},api)
 def test_hap_modes_exclusive(self):
  for signed,unsigned in [(None,None),(Path('signed.hap'),Path('unsigned.hap'))]:
   with self.assertRaises(ValueError):driver.journey_hap(SimpleNamespace(signed_hap=signed,unsigned_hap=unsigned),{},24)
  result=subprocess.run([sys.executable,str(ROOT/'scripts/test-harmony-platform-v2.py'),'check',
    '--signed-hap','signed.hap','--unsigned-hap','unsigned.hap'],capture_output=True,text=True)
  self.assertEqual(result.returncode,2);self.assertIn('not allowed with argument',result.stderr)
 def owner(self,base):
  directory=base/('device-'+'a'*32);directory.mkdir();(directory/'instance').mkdir()
  owner={'owner':'billiards-platform-v2-local-e2e','directory':str(directory.resolve()),
   'name':'gp_v2_'+'b'*32,'target':'127.0.0.1:12000','api':24,'created':True}
  driver.private_json(directory/'owner.json',owner);return directory,owner
 def test_owner_rejects_path_escape_and_unallocated_ports(self):
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary)
   with mock.patch.object(driver,'BASE',base):
    directory,owner=self.owner(base);self.assertEqual(driver.device_marker(directory),owner)
    owner['target']='127.0.0.1:22';driver.private_json(directory/'owner.json',owner)
    with self.assertRaises(ValueError):driver.device_marker(directory)
    owner['target']='127.0.0.1:12000';driver.private_json(directory/'owner.json',owner)
    (directory/'instance'/owner['name']).symlink_to(base)
    with self.assertRaises(ValueError):driver.device_marker(directory)
 def test_create_detaches_and_retries_hdc_timeout(self):
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary);image=base/'images/system-image/HarmonyOS-6.1.1/phone';image.mkdir(parents=True)
   (image/'sdk-pkg.json').write_text(json.dumps({'data':{'apiVersion':'24','version':'6.1.0.126','platformVersion':'6.1.1'}}))
   calls=[];queries=0
   def run(args,**kwargs):
    nonlocal queries
    calls.append(args)
    if '-create' in args:
     (Path(args[args.index('-instancePath')+1])/args[args.index('-create')+1]).mkdir()
     return SimpleNamespace(returncode=0,stdout='created',stderr='')
    queries+=1
    if queries==1:raise subprocess.TimeoutExpired(args,5)
    return SimpleNamespace(returncode=0,stdout='24',stderr='')
   process=mock.Mock();process.pid=98765;process.poll.return_value=None
   with mock.patch.object(driver,'BASE',base/'owned'),mock.patch.object(driver,'command',side_effect=run),mock.patch.object(driver.subprocess,'Popen',return_value=process) as popen,mock.patch.object(driver.time,'sleep'),redirect_stdout(io.StringIO()):
    self.assertEqual(driver.create_device(SimpleNamespace(image_root=image.parents[1],hold=False)),0)
    self.assertTrue(popen.call_args.kwargs['start_new_session']);self.assertEqual(popen.call_args.kwargs['stdin'],subprocess.DEVNULL)
    create=calls[0];self.assertEqual(create[create.index('-imageRoot')+1],image.parents[2].resolve());self.assertIn('-screen',create)
    marker=json.loads(next((base/'owned').glob('device-*/owner.json')).read_text());self.assertEqual(marker['bootStatus'],'booted')
    process.terminate.assert_not_called()
 def test_cleanup_does_not_claim_failed_delete(self):
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary)
   with mock.patch.object(driver,'BASE',base):
    directory,owner=self.owner(base);(directory/'instance'/owner['name']).mkdir()
    with mock.patch.object(driver,'command',return_value=SimpleNamespace(returncode=0,stdout='failure despite zero',stderr='')) as command:
     with self.assertRaises(driver.Blocked):driver.cleanup_device(SimpleNamespace(device_dir=directory))
    marker=json.loads((directory/'owner.json').read_text());self.assertTrue(marker['created']);self.assertNotIn('cleaned',marker)
    self.assertEqual(command.call_args.args[0][command.call_args.args[0].index('-instancePath')+1],(directory/'instance').resolve())
 def test_fixture_delivery_retries_mount_and_uses_absolute_sandbox_path(self):
  replies=[SimpleNamespace(returncode=0,stdout='[Fail]Invalid bundle name',stderr=''),
           SimpleNamespace(returncode=0,stdout='FileTransfer finish, Size:1',stderr='')]
  with mock.patch.object(driver,'command',side_effect=replies) as command,mock.patch.object(driver.time,'sleep'):
   driver.deliver_fixture(['hdc','-t','127.0.0.1:12000'],Path('private-fixture.json'))
  self.assertEqual(command.call_count,2)
  self.assertEqual(command.call_args.args[0][3:],['file','send','-m','-b',driver.BUNDLE,Path('private-fixture.json'),'/data/storage/el2/base/files/platform-fixture.json'])
 def test_fixture_delivery_rejects_zero_exit_failure(self):
  with mock.patch.object(driver,'command',return_value=SimpleNamespace(returncode=0,stdout='[Fail]Invalid bundle name',stderr='')),mock.patch.object(driver.time,'monotonic',side_effect=[0,1,16]),mock.patch.object(driver.time,'sleep'):
   with self.assertRaises(driver.Blocked):driver.deliver_fixture(['hdc'],Path('private-fixture.json'))
 def physical_args(self,**changes):
  return SimpleNamespace(**{'physical_target':'EXPLICIT_TEST_PHONE','device_dir':None,
   'signed_hap':Path('signed.hap'),'unsigned_hap':None,'har':Path('sdk.har'),**changes})
 def test_physical_requires_signed_and_explicit_target_before_any_device_io(self):
  for args,error in [(self.physical_args(signed_hap=None,unsigned_hap=Path('unsigned.hap')),driver.Blocked),
    (self.physical_args(device_dir=Path('device')),ValueError),
    (self.physical_args(physical_target='127.0.0.1:1234'),ValueError),
    (self.physical_args(physical_target=''),driver.Blocked)]:
   with self.subTest(args=args),mock.patch.object(driver,'command') as command:
    with self.assertRaises(error):driver.run_journey(args)
    command.assert_not_called()
 def test_physical_rejects_old_or_unknown_api_without_install(self):
  for api in ('23','unknown'):
   with self.subTest(api=api),mock.patch.object(driver,'command',return_value=SimpleNamespace(stdout=api)) as command:
    with self.assertRaises(driver.Blocked):driver.run_journey(self.physical_args())
    self.assertEqual(command.call_count,1)
    self.assertNotIn('install',command.call_args.args[0])
 def test_physical_preserves_existing_or_unknown_installation(self):
  for probe,reason in [('{"bundleName":"dev.billiards.sdkhost"}','existing_host_installation_preserved'),
                       ('permission denied','host_installation_state_unknown')]:
   replies=[SimpleNamespace(stdout='26'),SimpleNamespace(stdout=probe)]
   with self.subTest(probe=probe),mock.patch.object(driver,'command',side_effect=replies) as command,\
        mock.patch.object(driver,'journey_hap',return_value=Path('signed.hap')):
    with self.assertRaisesRegex(driver.Blocked,reason):driver.run_journey(self.physical_args())
    self.assertEqual(command.call_count,2)
    self.assertNotIn('install',command.call_args_list[-1].args[0])
 def test_physical_newer_api_can_reach_artifact_validation(self):
  replies=[SimpleNamespace(stdout='26'),SimpleNamespace(stdout='error: failed to get information')]
  with mock.patch.object(driver,'command',side_effect=replies) as command,\
       mock.patch.object(driver,'journey_hap',return_value=Path('signed.hap')),\
       mock.patch.object(driver,'inspect_har',side_effect=driver.Blocked('test_artifact_boundary')):
   with self.assertRaisesRegex(driver.Blocked,'test_artifact_boundary'):driver.run_journey(self.physical_args())
   self.assertEqual(command.call_count,2)
 def test_test_ca_rejects_private_keys_and_bundles_before_tool_or_write(self):
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary);ca=base/'root.pem';project=base/'project'
   for raw in (b'PRIVATE KEY',b'-----BEGIN CERTIFICATE-----\nPRIVATE KEY',b'-----BEGIN CERTIFICATE-----'*2):
    with self.subTest(raw=raw),mock.patch.object(driver,'command') as command:
     ca.write_bytes(raw)
     with self.assertRaisesRegex(ValueError,'invalid_test_ca'):driver.stage_test_ca(project,ca)
     command.assert_not_called();self.assertFalse(project.exists())
 def test_test_ca_stays_app_scoped_and_never_enables_user_ca(self):
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary);ca=base/'root.pem';project=base/'project'
   ca.write_bytes(b'-----BEGIN CERTIFICATE-----\nTEST_ONLY\n-----END CERTIFICATE-----\n')
   with mock.patch.object(driver,'command') as command,mock.patch.object(driver.shutil,'which',return_value='/test/openssl'):
    driver.stage_test_ca(project,ca)
    self.assertIn('-checkend',command.call_args.args[0])
   self.assertEqual((project/'entry/src/main/resources/resfile/gpV2TestCA/root.pem').read_bytes(),ca.read_bytes())
   config=json.loads((project/'entry/src/main/resources/base/profile/network_config.json').read_text())
   self.assertIs(config['trust-global-user-ca'],False);self.assertIs(config['trust-current-user-ca'],False)
   domains=config['network-security-config']['domain-config'][0]['domains']
   self.assertEqual({v['name'] for v in domains},{'127.0.0.1','localhost'})
   self.assertTrue(all(v['include-subdomains'] is False for v in domains))
 def test_artifact_rebuild_cannot_change_verified_or_installed_pair(self):
  import hashlib,stat
  with tempfile.TemporaryDirectory() as temporary:
   base=Path(temporary);private=base/'private';private.mkdir()
   har=base/'sdk.har';hap=base/'host.hap';har.write_bytes(b'har-A');hap.write_bytes(b'hap-A')
   captured=driver.snapshot_artifacts(har,hap,private)
   har.write_bytes(b'har-B');hap.write_bytes(b'hap-B')
   for (snapshot,digest),expected in zip(captured,(b'har-A',b'hap-A')):
    self.assertEqual(snapshot.read_bytes(),expected)
    self.assertEqual(digest,hashlib.sha256(expected).hexdigest())
    self.assertEqual(stat.S_IMODE(snapshot.stat().st_mode),0o600)
 def test_host_diagnostic_only_accepts_fixed_safe_fields(self):
  with tempfile.TemporaryDirectory() as temporary:
   destination=Path(temporary)/'diagnostic.json'
   def reply(args,**kwargs):
    destination.write_text(json.dumps(value));return SimpleNamespace(returncode=0,stdout='FileTransfer finish')
   with mock.patch.object(driver,'command',side_effect=reply):
    value={'schema':1,'phase':'catalog_ready'}
    self.assertEqual(driver.collect_diagnostic(['hdc'],destination),'catalog_ready')
    value={'schema':1,'phase':'game_destroyed_0'}
    self.assertEqual(driver.collect_diagnostic(['hdc'],destination),'game_destroyed_0')
    for value in ({'schema':1,'phase':'secret-value'}, {'schema':1,'phase':'stopped','token':'secret'},
                  {'schema':1,'phase':'game_started_100'}):
     with self.subTest(value=value):
      with self.assertRaises(ValueError):driver.collect_diagnostic(['hdc'],destination)
if __name__=='__main__':unittest.main()
