#!/usr/bin/env python3
"""Build an independent debug HAP and run V2 journeys on an explicit test device.

Never disables TLS, signs using guessed credentials, modifies global emulator
configuration. Physical devices require an explicit target and a signed HAP;
an existing same-bundle installation is never replaced. No raw host output
or fixture values are written to reports.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tarfile
import tempfile
import time
from urllib.parse import urlsplit
import urllib.request
import uuid
import zipfile

ROOT=Path(__file__).resolve().parents[1]
DEVECO=Path(os.environ.get('DEVECO_HOME','/Applications/DevEco-Studio.app/Contents'))
SDK=Path(os.environ.get('OHOS_SDK_ROOT',DEVECO/'sdk/default/openharmony'))
HD=SDK/'toolchains/hdc'
EMULATOR=DEVECO/'tools/emulator/Emulator'
BASE=ROOT/'work/harmony-local-e2e'
BUNDLE='dev.billiards.sdkhost'
EVENTS={'init_ok','app_login_ok','app_code_ok','game_started','authoritative_joined','authoritative_left',
        'game_destroyed','expire_code','code_updated','reauth_connected'}

class Blocked(RuntimeError): pass

def private_json(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
    with os.fdopen(fd,'w') as f:json.dump(value,f,ensure_ascii=False,indent=2);f.write('\n')

def command(args,*,cwd=ROOT,env=None,timeout=60,allow_failure=False):
    result=subprocess.run([str(a) for a in args],cwd=cwd,env=env,capture_output=True,text=True,timeout=timeout)
    if not allow_failure and (result.returncode or '[Fail]' in result.stdout or '[Fail]' in result.stderr):
        raise RuntimeError('tool_failed:'+Path(str(args[0])).name)
    return result

def images(image_root):
    result=[]
    if image_root.is_dir():
        for p in sorted(image_root.glob('*/*/sdk-pkg.json')):
            try:
                data=json.loads(p.read_text())['data']
                result.append({'api':int(data['apiVersion']),'version':data['version'],
                    'platformVersion':data['platformVersion'],'path':str(p.parent)})
            except (ValueError,KeyError,TypeError):pass
    return result

def inspect_har(path):
    if not path.is_file():raise Blocked('complete_har_missing')
    with tarfile.open(path,'r:gz') as package:
        prefix='package/src/main/resources/rawfile/Resources/'
        def raw(name):
            member=package.getmember(name)
            if member.size>32*1024*1024:raise ValueError('artifact_oversize')
            return package.extractfile(member).read()
        manifest=json.loads(raw(prefix+'sdk-manifest.json'))
        if any(name.endswith('/platform-environments.json') for name in package.getnames()):raise ValueError('obsolete_environment_table')
        game=raw(prefix+'assets/main/index.js')
        if manifest.get('hostContract')!=2 or manifest.get('minimumAPI')!=14 or manifest.get('compileOnly') is not False or \
           manifest.get('launcherSHA256')!=hashlib.sha256(game).hexdigest():raise ValueError('artifact_pairing_invalid')
        package.getmember('package/libs/arm64-v8a/libcocos.so')
        return manifest

def generated_dir(name):
    BASE.mkdir(parents=True,exist_ok=True)
    run=BASE/(name+'-'+uuid.uuid4().hex);run.mkdir(mode=0o700)
    return run

def build(args):
    inspect_har(args.har)
    run=generated_dir('host');project=run/'project'
    shutil.copytree(ROOT/'harmony/host',project)
    (project/'entry/libs').mkdir();shutil.copy2(args.har,project/'entry/libs/game-platform-v2.har')
    private_json(project/'entry/src/main/resources/rawfile/platform-host-manifest.json',
                 {'schema':1,'harSHA256':hashlib.sha256(args.har.read_bytes()).hexdigest(),'testOnly':True})
    if getattr(args,'ca_file',None):stage_test_ca(project,args.ca_file)
    (project/'local.properties').write_text(f'sdk.dir={DEVECO / "sdk"}\n')
    env=os.environ.copy();env['DEVECO_SDK_HOME']=str(DEVECO/'sdk');env['PATH']=str(DEVECO/'tools/node/bin')+os.pathsep+env['PATH']
    dependencies=command([DEVECO/'tools/ohpm/bin/ohpm','install','--all'],cwd=project,env=env,timeout=120,allow_failure=True)
    (run/'dependencies.log').write_text(dependencies.stdout+dependencies.stderr)
    if dependencies.returncode:raise RuntimeError('host_dependencies_failed')
    result=command([DEVECO/'tools/hvigor/bin/hvigorw','--mode','module','-p','module=entry@default','-p','product=default',
                    '-p','buildMode=debug','assembleHap','--no-daemon'],cwd=project,env=env,timeout=600,allow_failure=True)
    # Build logs contain source paths only; no fixture is read during build.
    (run/'build.log').write_text(result.stdout+result.stderr)
    if result.returncode:raise RuntimeError('host_build_failed:'+str(run/'build.log'))
    haps=list((project/'entry/build/default/outputs/default').glob('*.hap'))
    if len(haps)!=1:raise RuntimeError('host_hap_missing_or_ambiguous')
    report={'schema':1,'artifact':str(haps[0]),'harSHA256':hashlib.sha256(args.har.read_bytes()).hexdigest(),
            'hapSHA256':hashlib.sha256(haps[0].read_bytes()).hexdigest(),'signed':False,'runtimeValidated':False}
    private_json(run/'build-result.json',report);print(json.dumps(report));return 0

def stage_test_ca(project,ca_file):
    """Application-managed test CA, never a system/user trust-store change."""
    raw=ca_file.read_bytes()
    if raw.count(b'-----BEGIN CERTIFICATE-----')!=1 or b'PRIVATE KEY' in raw:
        raise ValueError('invalid_test_ca')
    openssl=shutil.which('openssl')
    if not openssl:raise Blocked('openssl_required_for_test_ca')
    command([openssl,'x509','-in',ca_file,'-noout','-checkend','0'])
    folder=project/'entry/src/main/resources/resfile/gpV2TestCA'
    folder.mkdir(parents=True,exist_ok=True);(folder/'root.pem').write_bytes(raw)
    config={'network-security-config':{'domain-config':[{'domains':[{'include-subdomains':False,'name':'127.0.0.1'},
      {'include-subdomains':False,'name':'localhost'}],'trust-anchors':[{'certificates':'/data/storage/el1/bundle/entry/resources/resfile/gpV2TestCA'}]}]},
      'trust-global-user-ca':False,'trust-current-user-ca':False}
    private_json(project/'entry/src/main/resources/base/profile/network_config.json',config)

def device_marker(path):
    if path.is_symlink():raise ValueError('device_not_task_owned')
    path=path.resolve()
    if path.parent!=BASE.resolve() or not re.fullmatch(r'device-[a-f0-9]{32}',path.name):raise ValueError('device_not_task_owned')
    if (path/'owner.json').is_symlink() or (path/'instance').is_symlink():raise ValueError('device_ownership_invalid')
    value=json.loads((path/'owner.json').read_text())
    if value.get('owner')!='billiards-platform-v2-local-e2e' or value.get('directory')!=str(path) or \
      not re.fullmatch(r'gp_v2_[a-f0-9]{32}',value.get('name','')) or not re.fullmatch(r'127\.0\.0\.1:[0-9]+',value.get('target','')):
        raise ValueError('device_ownership_invalid')
    if not 12000<=int(value['target'].rsplit(':',1)[1])<=16555 or value.get('api')!=24 or type(value.get('created')) is not bool:
        raise ValueError('device_ownership_invalid')
    if (path/'instance'/value['name']).is_symlink():raise ValueError('device_ownership_invalid')
    return value

def create_device(args):
    candidates=[v for v in images(args.image_root) if v['api']==24]
    if not candidates:raise Blocked('api24_emulator_image_missing')
    # image discovery reads system-image/, while the vendor CLI expects its
    # SDK parent and appends system-image itself.
    if args.image_root.name!='system-image':raise ValueError('image_root_must_be_system_image_directory')
    vendor_image_root=args.image_root.resolve().parent
    run=generated_dir('device');name='gp_v2_'+uuid.uuid4().hex
    hdc_port=None
    for number in range(12000,16556):
        with socket.socket() as candidate:
            try:candidate.bind(('127.0.0.1',number));hdc_port=number;break
            except OSError:continue
    if hdc_port is None:raise Blocked('emulator_hdc_port_unavailable')
    owner={'owner':'billiards-platform-v2-local-e2e','directory':str(run.resolve()),'name':name,
      'target':f'127.0.0.1:{hdc_port}','imageRoot':str(args.image_root.resolve()),'api':24,'created':False}
    private_json(run/'owner.json',owner)
    # The vendor CLI returns 0 even if a missing instance root makes creation
    # fail. Create that root and check the actual private instance afterwards.
    (run/'instance').mkdir()
    created=command([EMULATOR,'-create',name,'-deviceType','Phone','-osVersion',f'HarmonyOS {candidates[0]["platformVersion"]}(24)',
      '-instancePath',run/'instance','-imageRoot',vendor_image_root,'-screen','1080 2340 480 6.5',
      '-memory','4','-storage','8','-hotBoot','false'],timeout=120)
    (run/'create.log').write_text(created.stdout+created.stderr)
    if not (run/'instance'/name).is_dir():raise Blocked('isolated_emulator_instance_not_created')
    owner['created']=True;private_json(run/'owner.json',owner)
    print(json.dumps({'createdDeviceDirectory':str(run),'caTrust':'not_configured'}),flush=True)
    proc=None
    try:
        with (run/'emulator.log').open('w') as log:
            proc=subprocess.Popen([str(EMULATOR),'-start',name,'-instancePath',str(run/'instance'),'-imageRoot',str(vendor_image_root),
              '-bootmode','coldboot','-hdcPort',str(hdc_port)],stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,
              start_new_session=True)
        owner['launcherPID']=proc.pid;owner['bootStatus']='starting';private_json(run/'owner.json',owner)
        deadline=time.monotonic()+120
        while time.monotonic()<deadline:
            if proc.poll() is not None:raise Blocked('isolated_emulator_launcher_exited')
            try:
                result=command([HD,'-t',owner['target'],'shell','param','get','const.ohos.apiversion'],timeout=5,allow_failure=True)
            except subprocess.TimeoutExpired:
                time.sleep(2);continue
            if result.returncode==0 and result.stdout.strip()=='24':
                owner['bootStatus']='booted';private_json(run/'owner.json',owner)
                print(json.dumps({'deviceDirectory':str(run),'api':24,'caTrust':'not_configured','systemTLSVerification':True}),flush=True)
                # Some automation runners reap descendants even after setsid. Keep
                # this supervisor alive there and use another command for E2E.
                if getattr(args,'hold',False):
                    owner['launcherExit']=proc.wait();private_json(run/'owner.json',owner)
                return 0
            time.sleep(2)
        raise Blocked('isolated_emulator_boot_not_confirmed')
    except Exception as error:
        owner['bootStatus']='failed'
        owner['bootError']=str(error) if isinstance(error,Blocked) else type(error).__name__
        # Only this invocation's freshly spawned process may be terminated here.
        # Keep its private image/instance and logs for inspection or cleanup-device.
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:proc.wait(timeout=10)
            except subprocess.TimeoutExpired:owner['launcherStopUnconfirmed']=True
        if proc is not None:owner['launcherExit']=proc.poll()
        private_json(run/'owner.json',owner)
        raise

def validate_report(value,run_id,scenario):
    if not isinstance(value,dict) or set(value)!={'schema','runId','scenario','passed','reason','cycles','events'}:raise ValueError('invalid_host_report')
    if value['schema']!=1 or value['runId']!=run_id or value['scenario']!=scenario or type(value['passed']) is not bool or \
       not isinstance(value['reason'],str) or not re.fullmatch(r'[a-z0-9_]{1,80}',value['reason']):raise ValueError('invalid_host_report')
    if type(value['cycles']) is not int or not 0<=value['cycles']<=3 or not isinstance(value['events'],list) or len(value['events'])>100:raise ValueError('invalid_host_report')
    for event in value['events']:
        if not isinstance(event,dict) or set(event)!={'event','timeMs','cycle'} or event['event'] not in EVENTS or \
          type(event['timeMs']) is not int or type(event['cycle']) is not int:raise ValueError('invalid_host_event')
    expected=3 if scenario in ('lifecycle','switch') else 1
    names=[v['event'] for v in value['events']]
    if value['passed'] and (value['cycles']!=expected or any(names.count(name)!=expected for name in
      ('game_started','authoritative_joined','authoritative_left','game_destroyed')) or \
      (scenario in ('reauth','renewal') and names.count('reauth_connected')!=1) or
      (scenario=='renewal' and any(names.count(name)!=1 for name in ('expire_code','code_updated')))):
        raise ValueError('incomplete_journey')
    return value

def journey_hap(args,owner,actual_api):
    signed=getattr(args,'signed_hap',None);unsigned=getattr(args,'unsigned_hap',None)
    if bool(signed)==bool(unsigned):raise ValueError('select_one_host_hap')
    if unsigned and (owner.get('owner')!='billiards-platform-v2-local-e2e' or
      owner.get('created') is not True or owner.get('cleaned') is True or owner.get('api')!=24 or actual_api!=24):
        raise Blocked('unsigned_hap_requires_task_owned_api24_emulator')
    hap=signed or unsigned
    if not hap.is_file():raise Blocked('host_hap_missing')
    return hap

def deliver_fixture(prefix,source):
    # API 24 creates the debug-app mount after first Ability startup. The app
    # waits for this file; shell -b mkdir/chmod are not available on this image.
    deadline=time.monotonic()+15
    while time.monotonic()<deadline:
        try:
            result=command(prefix+['file','send','-m','-b',BUNDLE,source,'/data/storage/el2/base/files/platform-fixture.json'],
                           timeout=5,allow_failure=True)
        except subprocess.TimeoutExpired:
            time.sleep(0.25);continue
        if result.returncode==0 and '[Fail]' not in result.stdout and '[Fail]' not in result.stderr and 'FileTransfer finish' in result.stdout:
            return
        time.sleep(0.25)
    raise Blocked('fixture_delivery_not_confirmed')

def collect_diagnostic(prefix,destination):
    result=command(prefix+['file','recv','-b',BUNDLE,'/data/storage/el2/base/files/platform-diagnostic.json',destination],
                   timeout=10,allow_failure=True)
    if result.returncode or '[Fail]' in result.stdout or not destination.is_file():return 'unavailable'
    if destination.stat().st_size>256:raise ValueError('invalid_host_diagnostic')
    value=json.loads(destination.read_text())
    if not isinstance(value,dict) or set(value)!={'schema','phase'} or value['schema']!=1 or \
      not (value['phase'] in ('waiting_fixture','sdk_init','catalog_ready','game_started','stopped','report_written') or
           any(value['phase']==event+'_'+str(cycle) for event in EVENTS for cycle in range(3))):
        raise ValueError('invalid_host_diagnostic')
    return value['phase']

class RenewalFault:
    """Local Mock-only fault control; its credential never enters the HAP/phone."""
    def __init__(self, app, uid, run_id):
        url=urlsplit(app['admin_url'])
        if url.scheme!='http' or url.hostname not in ('127.0.0.1','localhost') or not url.port or url.path not in ('','/'):
            raise ValueError('requires_local_mock_admin')
        self.app=app;self.uid=uid;self.run_id=run_id;self.baseline=0;self.switched=False
        self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def admin(self, path, body=None):
        headers={'Authorization':'Bearer '+self.app['admin_token']}
        if body is not None:headers['Content-Type']='application/json'
        request=urllib.request.Request(self.app['admin_url']+path,
            data=json.dumps(body).encode() if body is not None else None,headers=headers)
        with self.opener.open(request,timeout=5) as response:value=json.load(response)
        if not isinstance(value,dict) or value.get('ret_code')!=0:raise RuntimeError('mock_control_rejected')
        return value.get('data')
    def scenario(self, path, body):
        self.admin('/__test/scenario',{'scenario_id':'HARMONY-'+self.run_id,'match':{
            'method':'POST','path':path,'call_index':0},'action':{'type':'response','body':body},'otherwise':'normal'})
    def start(self):
        self.baseline=max((row['id'] for row in self.admin('/__test/journal')),default=0)
        token=self.admin('/__test/token',{'kind':'ss','uid':self.uid,'ttl_ms':30000})
        self.scenario('/callbacks/get_sstoken',{'ret_code':0,'ret_msg':'success','data':{
            'ss_token':token['token'],'expire_date':token['expire_date'],
            'user_info':{'uid':self.uid,'nick_name':'Harmony renewal','avatar_url':'','gender':''}}})
    def rows(self):
        return [row for row in self.admin('/__test/journal') if row.get('id',0)>self.baseline]
    def poll(self):
        if not self.switched and any(row.get('path')=='/callbacks/get_sstoken' and row.get('action')=='response' for row in self.rows()):
            self.scenario('/callbacks/update_sstoken',{'ret_code':2009,'ret_msg':'code_expired','sdk_error_code':1005})
            self.switched=True
    def evidence(self):
        rows=[row for row in self.rows() if row.get('path') in ('/callbacks/get_sstoken','/callbacks/update_sstoken')]
        exchanges=[row for row in rows if row.get('path')=='/callbacks/get_sstoken']
        refreshes=[row for row in rows if row.get('path')=='/callbacks/update_sstoken']
        return {'initialExchange':len(exchanges)==2 and exchanges[0].get('action')=='response',
            'expiredRefresh':self.switched and len(refreshes)==1 and refreshes[0].get('action')=='response',
            'newCodeExchange':len(exchanges)==2 and exchanges[1].get('action')=='normal',
            'signaturesValid':bool(rows) and all(row.get('valid_signature') is True for row in rows)}
    def clear(self):
        self.scenario('/callbacks/__unused_harmony_rule',{'ret_code':2009,'ret_msg':'unused'})


def snapshot_artifacts(har, hap, private):
    # Builds may replace dist/ while a device run is active. Verify, install and
    # report immutable private copies of the same pair, not later path contents.
    captured=[]
    for source,name in ((har,'sdk.har'),(hap,'host.hap')):
        target=private/name;shutil.copyfile(source,target);target.chmod(0o600)
        captured.append((target,hashlib.sha256(target.read_bytes()).hexdigest()))
    return captured

def run_journey(args):
    physical=bool(getattr(args,'physical_target',None))
    if physical:
        if args.device_dir:raise ValueError('select_one_device_mode')
        if not args.signed_hap or args.unsigned_hap:raise Blocked('physical_device_requires_signed_hap')
        if not re.fullmatch(r'[A-Za-z0-9_-]{4,128}',args.physical_target):raise ValueError('invalid_physical_target')
        owner={'target':args.physical_target}
    else:
        if not args.device_dir:raise Blocked('explicit_test_device_required')
        owner=device_marker(args.device_dir)
        if owner.get('created') is not True or owner.get('cleaned') is True:raise Blocked('task_device_not_active')
    target=owner['target'];prefix=[HD,'-t',target]
    result=command(prefix+['shell','param','get','const.ohos.apiversion'],timeout=10)
    try:actual_api=int(result.stdout.strip())
    except ValueError:raise Blocked('device_api_unknown')
    if actual_api<24 or not physical and actual_api!=24:raise Blocked('device_api_not_supported')
    hap=journey_hap(args,owner,actual_api)
    if physical:
        installed_probe=command(prefix+['shell','bm','dump','-n',BUNDLE],allow_failure=True)
        if '"bundleName"' in installed_probe.stdout or '"name"' in installed_probe.stdout:
            raise Blocked('existing_host_installation_preserved')
        if 'failed to get information' not in installed_probe.stdout:raise Blocked('host_installation_state_unknown')
    environment=inspect_har(args.har)
    run=generated_dir('journey');run_id=uuid.uuid4().hex
    created_ports=[];installed=False;cleanup=[]
    with tempfile.TemporaryDirectory(prefix='gp-v2-harmony-private-') as temporary:
        private=Path(temporary);private.chmod(0o700)
        (har_snapshot,har_sha),(hap,hap_sha)=snapshot_artifacts(args.har,hap,private)
        environment=inspect_har(har_snapshot)
        if args.signed_hap:
            command(['java','-jar',SDK/'toolchains/lib/hap-sign-tool.jar','verify-app','-inFile',hap,
                     '-outCertChain',private/'certificate.cer','-outProfile',private/'profile.p7b'],timeout=60)
        # Inspect app identity before installation. Signature verification alone does not prove build provenance.
        with zipfile.ZipFile(hap) as package:
            module=json.loads(package.read('module.json'))
            if module.get('app',{}).get('bundleName')!=BUNDLE or module.get('module',{}).get('name')!='entry':raise ValueError('wrong_host_hap')
            host_manifest=json.loads(package.read('resources/rawfile/platform-host-manifest.json'))
            if host_manifest!={'schema':1,'harSHA256':har_sha,'testOnly':True}:raise ValueError('host_source_pairing_invalid')
            sdk_manifest=json.loads(package.read('resources/rawfile/Resources/sdk-manifest.json'))
            if sdk_manifest!=environment:raise ValueError('host_har_pairing_invalid')
        if not args.client_ready or not args.client_ready.is_file():raise Blocked('live_local_fixture_required')
        ready=json.loads(args.client_ready.read_text());fixture=json.loads(Path(ready['iosFixture']).read_text())
        # The iOS physical fixture may use LAN. Harmony USB reverse stays on
        # the public loopback Mock endpoint, with no admin credential on device.
        external=json.loads(Path(ready['externalFixture']).read_text())
        fixture['mockOrigin']=external['apps']['a']['public_url']
        # Only the public local Mock app is used here. No admin secret is copied into the host.
        origin=urlsplit(fixture['mockOrigin']);platform=urlsplit(fixture['baseUrl'])
        if any(u.scheme!='https' or u.hostname not in ('127.0.0.1','localhost') or not u.port for u in (origin,platform)):
            raise ValueError('requires_local_loopback_fixture')
        fixture={key:fixture[key] for key in ('appId','appKey','environment','baseUrl','userId','roomId','mgId','mockOrigin','password')}
        fixture.update(schema=1,runId=run_id,scenario=args.scenario,probeMgId='1002',userId='harmony-'+run_id,
                       roomId='harmony-room-'+run_id)
        private_json(private/'platform-fixture.json',fixture)
        report={'schema':1,'runId':run_id,'scenario':args.scenario,'passed':False,'reason':'not_started','cleanup':False}
        fault=RenewalFault(external['apps']['a'],fixture['userId'],run_id) if args.scenario=='renewal' else None
        fault_started=False
        try:
            forwards=command(prefix+['fport','ls']).stdout
            for port in sorted({origin.port,platform.port}):
                if f'tcp:{port}' in forwards:raise ValueError('forward_already_exists')
                command(prefix+['rport',f'tcp:{port}',f'tcp:{port}']);created_ports.append(port)
            command(prefix+['install',hap],timeout=90);installed=True
            if fault:
                fault_started=True;fault.start()
            command(prefix+['shell','aa','start','-a','EntryAbility','-b',BUNDLE])
            deliver_fixture(prefix,private/'platform-fixture.json')
            deadline=time.monotonic()+110
            while time.monotonic()<deadline:
                if fault:fault.poll()
                response=command(prefix+['file','recv','-b',BUNDLE,'/data/storage/el2/base/files/platform-result.json',private/'result.json'],timeout=10,allow_failure=True)
                if response.returncode==0 and '[Fail]' not in response.stdout and (private/'result.json').is_file():
                    value=validate_report(json.loads((private/'result.json').read_text()),run_id,args.scenario)
                    report.update(value);break
                time.sleep(1)
            else:report['reason']='host_report_timeout'
            if fault:
                report['callbackEvidence']=fault.evidence()
                if not all(report['callbackEvidence'].values()):report.update(passed=False,reason='renewal_callback_evidence_incomplete')
            report['harSHA256']=har_sha
            report['hapSHA256']=hap_sha
            report['tlsVerification']='platform_verification_enabled';report['api']=actual_api;report['deviceType']='physical' if physical else 'task_emulator'
            report['hapSigning']='signed' if args.signed_hap else 'unsigned'
        finally:
            if fault and fault_started:
                try:fault.clear();report['mockFaultCleared']=True
                except Exception:cleanup.append(False);report['mockFaultCleared']=False
            if installed and not report['passed']:
                try:report['hostPhase']=collect_diagnostic(prefix,private/'diagnostic.json')
                except Exception:report['hostPhase']='unavailable'
            if installed:
                try:
                    result=command(prefix+['uninstall',BUNDLE],timeout=60,allow_failure=True)
                    cleanup.append(result.returncode==0 and '[Fail]' not in result.stdout and '[Fail]' not in result.stderr)
                except (OSError,subprocess.TimeoutExpired):cleanup.append(False)
            for port in reversed(created_ports):
                try:
                    result=command(prefix+['fport','rm',f'tcp:{port}',f'tcp:{port}'],allow_failure=True)
                    cleanup.append(result.returncode==0 and '[Fail]' not in result.stdout and '[Fail]' not in result.stderr)
                except (OSError,subprocess.TimeoutExpired):cleanup.append(False)
            report['cleanup']=all(cleanup);report['passed']=bool(report['passed'] and report['cleanup'])
            private_json(run/'result.json',report)
    print(json.dumps({'result':str(run/'result.json'),'passed':report['passed'],'reason':report['reason'],'cleanup':report['cleanup']}))
    return 0 if report['passed'] else 1

def cleanup_device(args):
    if not args.device_dir:raise ValueError('device_directory_required')
    owner=device_marker(args.device_dir)
    directory=Path(owner['directory']);instance=directory/'instance'/owner['name']
    if owner.get('created') or instance.exists():
        stopped=command([EMULATOR,'-stop',owner['name']],allow_failure=True)
        (directory/'stop.log').write_text(stopped.stdout+stopped.stderr)
        deleted=command([EMULATOR,'-delete',owner['name'],'-instancePath',directory/'instance','-force'],timeout=60,allow_failure=True)
        (directory/'delete.log').write_text(deleted.stdout+deleted.stderr)
        # Vendor CLI may return success on failure; prove private deletion.
        if instance.exists() or (directory/'instance'/(owner['name']+'.ini')).exists():
            owner['cleanupError']='isolated_emulator_delete_not_confirmed';private_json(directory/'owner.json',owner)
            raise Blocked('isolated_emulator_delete_not_confirmed')
    owner['created']=False;owner['cleaned']=True;private_json(directory/'owner.json',owner)
    print(json.dumps({'cleaned':True,'deviceDirectory':str(args.device_dir)}));return 0

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('action',choices=['check','build','create-device','run','cleanup-device'])
    p.add_argument('--har',type=Path,default=ROOT/'dist/harmony/game-platform-v2.har')
    p.add_argument('--image-root',type=Path,default=Path.home()/'Library/Huawei/Sdk/system-image')
    p.add_argument('--device-dir',type=Path)
    p.add_argument('--physical-target',help='Explicitly authorized physical hdc target; signed HAP required, no device cleanup')
    p.add_argument('--ca-file',type=Path,help='Build only: application-managed local test CA in this independent debug HAP')
    p.add_argument('--hold',action='store_true',help='Keep create-device supervisor running after boot for process-reaping automation runners')
    signing=p.add_mutually_exclusive_group()
    signing.add_argument('--signed-hap',type=Path)
    signing.add_argument('--unsigned-hap',type=Path,help='Only for a task-created, live API 24 emulator; actual installation is verified')
    p.add_argument('--client-ready',type=Path,default=ROOT/'work/platform-v2/fixture-ready.json')
    p.add_argument('--scenario',choices=['load','lifecycle','switch','reauth','renewal'],default='load')
    args=p.parse_args()
    try:
        if args.action=='check':
            found=images(args.image_root)
            available={'schema':1,'sdkAPI':json.loads((SDK/'ets/oh-uni-package.json').read_text())['apiVersion'],
                'images':found,'hdcTargets':command([HD,'list','targets']).stdout.strip(),'api24ImageAvailable':any(v['api']==24 for v in found),
                'completeHarPresent':args.har.is_file(),'signedHapProvided':bool(args.signed_hap and args.signed_hap.is_file()),
                'unsignedHapProvided':bool(args.unsigned_hap and args.unsigned_hap.is_file()),
                'caTrust':'not_checked','deviceE2E':False}
            print(json.dumps(available,indent=2));return 0 if available['api24ImageAvailable'] else 2
        return {'build':build,'create-device':create_device,'run':run_journey,'cleanup-device':cleanup_device}[args.action](args)
    except Blocked as e:print(json.dumps({'status':'blocked','reason':str(e),'deviceE2E':False}));return 2
    except Exception as e:
        # Fixed/controlled exception messages only; never repr a fixture or command output.
        message=str(e) if isinstance(e,(RuntimeError,ValueError)) and re.fullmatch(r'[a-z0-9_:/ .-]+',str(e)) else type(e).__name__
        print(json.dumps({'status':'failed','reason':message,'deviceE2E':False}));return 1
if __name__=='__main__':raise SystemExit(main())
