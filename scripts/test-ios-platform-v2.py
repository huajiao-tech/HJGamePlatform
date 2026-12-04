#!/usr/bin/env python3
"""Compile real iOS API sources or run a built standalone host on a fresh simulator.

The caller owns the live platform/Mock fixture. This runner neither creates fake
platform endpoints nor changes the user's existing simulators or keychains.
"""
import argparse, json, os, plistlib, shutil, signal, subprocess, time, uuid, urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def run(*command, **kwargs):
    return subprocess.run(command,check=True,text=True,capture_output=True,**kwargs).stdout.strip()
def syntax():
    import tempfile
    results=[]
    with tempfile.TemporaryDirectory(prefix='v2-ios-api-') as temp:
        base=Path(temp)
        for sdk,triple in [('iphoneos','arm64-apple-ios15.0'),('iphonesimulator','arm64-apple-ios15.0-simulator')]:
            sysroot=run('xcrun','--sdk',sdk,'--show-sdk-path')
            framework=base/sdk/'HJGameCore.framework';headers=framework/'Headers';headers.mkdir(parents=True)
            trust=base/'EmbeddedCatalogTrust.generated.swift';build_info=base/'EmbeddedSDKBuildInfo.generated.swift'
            run('python3',str(ROOT/'scripts/catalog_signing.py'),'--swift-output',str(trust))
            run('python3',str(ROOT/'scripts/generate-ios-sdk-build-info.py'),'--variant','debug','--output',str(build_info))
            run('xcrun','swiftc','-emit-module','-module-name','HJGameCore','-emit-objc-header-path',str(headers/'HJGameCore-Swift.h'),
                '-sdk',sysroot,'-target',triple,*[str(p) for p in sorted((ROOT/'ios/sdk/Core/Sources/HJGameCore').glob('*.swift'))],str(trust),str(build_info),'-emit-module-path',str(base/sdk/'HJGameCore.swiftmodule'))
            command=['xcrun','--sdk',sdk,'clang++','-fsyntax-only','-fobjc-arc','-std=c++17','-Wall','-Wextra','-Werror','-Wno-unused-parameter','-Wno-nullability-completeness',
                '-target',triple,'-isysroot',sysroot,'-F'+str(base/sdk),'-I'+str(ROOT/'ios/sdk/Platform')]
            for source in ['Platform/GamePlatformV2.mm','Host/PlatformV2Tests.mm']:
                run(*command,str(ROOT/'ios/sdk'/source));results.append({'sdk':sdk,'source':source,'result':'PASS'})
    return {'result':'PASS','scope':'actual-Core-facade-and-contract-source-syntax-only','checks':results,'runtimeExecuted':False,'e2eExecuted':False}
def initial_exchange_observed(journal, after_id):
    # Reset clears fault rules, not durable journals from previous journeys.
    return any(row.get('id',0)>after_id and row.get('path')=='/callbacks/get_sstoken' and
               row.get('action')=='response' for row in journal)
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--syntax-only',action='store_true')
    parser.add_argument('--case',choices=['contract','load','lifecycle','renewal','switch'],default='contract')
    parser.add_argument('--app',type=Path,default=ROOT/'build/ios-sdk-simulator/Debug-iphonesimulator/BilliardsSDKHost.app')
    parser.add_argument('--external-fixture',type=Path,help='Private local supervisor fixture; renewal fault uses isolated Mock B only')
    parser.add_argument('--fixture',type=Path,help='0600 private application login fixture, including the host service baseUrl')
    parser.add_argument('--ca',type=Path,help='Run-specific CA certificate, trusted only by the fresh simulator')
    parser.add_argument('--runtime',default='com.apple.CoreSimulator.SimRuntime.iOS-26-5')
    parser.add_argument('--timeout',type=int,default=150)
    args=parser.parse_args();evidence=ROOT/'work/ios-sdk'/('platform-v2-'+uuid.uuid4().hex);evidence.mkdir(parents=True)
    result={'result':'FAIL','scope':'standalone-ios-host','case':args.case};device=None
    status=1;fault_app=None;journal_after=0
    def admin(path,body):
        request=urllib.request.Request(fault_app['admin_url']+path,json.dumps(body).encode(),{'Content-Type':'application/json','Authorization':'Bearer '+fault_app['admin_token']})
        with urllib.request.urlopen(request,timeout=5) as response:
            value=json.load(response)
        if value.get('ret_code')!=0:raise RuntimeError('Mock fault control failed')
        return value.get('data')
    def interrupted(signum,frame):raise InterruptedError('interrupted')
    signal.signal(signal.SIGTERM,interrupted)
    try:
        if args.syntax_only:
            result=syntax();status=0
            return 0
        if not args.app.is_dir():raise RuntimeError('Build the real iOS simulator host first')
        info=plistlib.loads((args.app/'Info.plist').read_bytes());identifier=info['CFBundleIdentifier']
        if (args.app/'Frameworks/GamePlatformV2.framework/GamePlatformConfiguration.bundle').exists():raise RuntimeError('Obsolete SDK environment bundle')
        if args.case!='contract':
            if not args.fixture or not args.ca:raise RuntimeError('Network journeys require a live private fixture and its CA certificate')
            if args.fixture.stat().st_mode&0o077:raise RuntimeError('Private fixture permissions must be 0600')
            fixture=json.loads(args.fixture.read_text());fixture['scenario']=args.case
            if args.case=='renewal':
                if not args.external_fixture or args.external_fixture.stat().st_mode&0o077:raise RuntimeError('Renewal requires private local supervisor fixture')
                external=json.loads(args.external_fixture.read_text());fault_app=external['apps']['b']
                fixture.update({'appId':fault_app['app']['app_id'],'appKey':fault_app['app']['app_key'],'mockOrigin':fault_app['public_url'],'password':fault_app['password'],
                                'userId':'ios-renew-'+uuid.uuid4().hex,'roomId':'ios-renew-room-'+uuid.uuid4().hex})
            if any(k in fixture for k in ['endpoint','serverUrl','apiBaseUrl','wssEndpoint','httpsOrigin']):raise RuntimeError('Host cannot override platform endpoints')
        device=run('xcrun','simctl','create','GamePlatformV2-'+uuid.uuid4().hex[:8],'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',args.runtime)
        run('xcrun','simctl','boot',device);run('xcrun','simctl','bootstatus',device,'-b',timeout=180)
        if args.ca:run('xcrun','simctl','keychain',device,'add-root-cert',str(args.ca.resolve()))
        run('xcrun','simctl','install',device,str(args.app.resolve()))
        container=Path(run('xcrun','simctl','get_app_container',device,identifier,'data'));documents=container/'Documents';documents.mkdir(exist_ok=True)
        if args.case!='contract':
            private=documents/'platform-fixture.json';private.write_text(json.dumps(fixture));private.chmod(0o600)
        if fault_app:
            admin('/__test/reset',{})
            baseline=urllib.request.Request(fault_app['admin_url']+'/__test/journal',headers={'Authorization':'Bearer '+fault_app['admin_token']})
            with urllib.request.urlopen(baseline,timeout=5) as response:
                journal_after=max((row['id'] for row in json.load(response)['data']),default=0)
            token=admin('/__test/token',{'kind':'ss','uid':fixture['userId'],'ttl_ms':30000})
            initial={'ret_code':0,'ret_msg':'success','data':{'ss_token':token['token'],'expire_date':token['expire_date'],
                       'user_info':{'uid':fixture['userId'],'nick_name':'iOS renewal fixture','avatar_url':'','gender':''}}}
            admin('/__test/scenario',{'scenario_id':'IOS-RENEW-INITIAL','match':{'method':'POST','path':'/callbacks/get_sstoken','call_index':1},
                                    'action':{'type':'response','body':initial},'otherwise':'normal'})
        run('xcrun','simctl','launch','--stdout='+str(evidence/'stdout.log'),'--stderr='+str(evidence/'stderr.log'),device,identifier,
            '-platform-v2-contract' if args.case=='contract' else '-platform-v2-e2e')
        deadline=time.monotonic()+args.timeout;output=documents/'platform-v2-result.json'
        renewal_fault=False
        while time.monotonic()<deadline and not output.exists():
            if fault_app and not renewal_fault:
                request=urllib.request.Request(fault_app['admin_url']+'/__test/journal',headers={'Authorization':'Bearer '+fault_app['admin_token']})
                with urllib.request.urlopen(request,timeout=5) as response:journal=json.load(response)['data']
                if initial_exchange_observed(journal,journal_after):
                    admin('/__test/scenario',{'scenario_id':'IOS-RENEW-EXPIRED','match':{'method':'POST','path':'/callbacks/update_sstoken','call_index':1},
                                            'action':{'type':'response','body':{'ret_code':2009,'ret_msg':'code_expired','sdk_error_code':1005}},'otherwise':'normal'})
                    renewal_fault=True
            time.sleep(.25)
        if not output.exists():raise RuntimeError('Host result deadline exceeded')
        result=json.loads(output.read_text());shutil.copy2(output,evidence/'host-result.json')
        run('xcrun','simctl','io',device,'screenshot',str(evidence/'host.png'))
        if args.case=='switch' and (result.get('started')!=3 or result.get('destroyed')!=3 or not any(e.get('event')=='probe_authority' for e in result.get('events',[]))):result['result']='FAIL';result['reason']='game switch evidence incomplete'
        if fault_app and (not renewal_fault or result.get('expireCode',0)<1):result['result']='FAIL';result['reason']='renewal fault/callback not observed'
        status=0 if result.get('result')=='PASS' else 1
    except (OSError,ValueError,RuntimeError,subprocess.SubprocessError,InterruptedError,KeyboardInterrupt) as error:
        result={'result':'FAIL','case':args.case,'reason':str(error)}
        if isinstance(error,subprocess.CalledProcessError):
            (evidence/'command-stderr.txt').write_text(error.stderr or '')
        status=1
    finally:
        if fault_app:
            try:admin('/__test/reset',{})
            except (OSError,ValueError,RuntimeError):result['result']='FAIL';result['cleanupError']='Mock B fault reset failed';status=1
        if device:
            for action in ['shutdown','delete']:
                cleanup=subprocess.run(['xcrun','simctl',action,device],text=True,capture_output=True)
                if cleanup.returncode and action=='delete':result['cleanupError']='Failed to delete dedicated simulator '+device;result['result']='FAIL';status=1
        (evidence/'summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps({'evidence':str(evidence),'result':result.get('result'),'scope':result.get('scope','host-run')},ensure_ascii=False))
    return status
if __name__=='__main__':raise SystemExit(main())
