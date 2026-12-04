#!/usr/bin/env python3
"""Compile a minimal host against the delivered HAR; never install or start it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
from hjgame.errors import verify_artifact

ROOT = Path(__file__).resolve().parents[1]


def run(command, log, cwd, env):
    with log.open('w', encoding='utf-8') as output:
        subprocess.run([str(v) for v in command], cwd=cwd, env=env,
                       stdout=output, stderr=subprocess.STDOUT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--har', type=Path, default=ROOT/'dist/harmony/game-platform-v2.har')
    parser.add_argument('--output', type=Path, default=ROOT/'build/error-har-consumer')
    parser.add_argument('--deveco', type=Path, default=Path('/Applications/DevEco-Studio.app/Contents'))
    args = parser.parse_args()
    har, base, deveco = args.har.resolve(), args.output.resolve(), args.deveco.resolve()
    verify_artifact(har, 'harmony')
    base.mkdir(parents=True, exist_ok=True)
    project = base/'project'
    shutil.copytree(ROOT/'harmony/host', project, dirs_exist_ok=True)
    # This fixture only verifies imports/builds; it has no networking or gameplay harness.
    (project/'entry/src/main/ets/HostHarness.ets').unlink(missing_ok=True)
    (project/'entry/src/main/ets/pages/Index.ets').write_text("""import { common } from '@kit.AbilityKit';
import { GamePlatformV2, SDK_VERSION } from 'game-platform-v2';
@Entry
@Component
struct Index {
  private sdk?: GamePlatformV2;
  aboutToAppear(): void {
    this.sdk = new GamePlatformV2(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }
  build() { Column() { Text(SDK_VERSION) } }
}
""", encoding='utf-8')
    (project/'entry/src/main/ets/entryability/EntryAbility.ets').write_text("""import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void { stage.loadContent('pages/Index'); }
}
""", encoding='utf-8')
    (project/'entry/libs').mkdir(exist_ok=True)
    shutil.copy2(har, project/'entry/libs/game-platform-v2.har')
    har_sha = hashlib.sha256(har.read_bytes()).hexdigest()
    resources = project/'entry/src/main/resources/rawfile'
    resources.mkdir(parents=True, exist_ok=True)
    (resources/'platform-host-manifest.json').write_text(json.dumps(
        {'schema': 1, 'harSHA256': har_sha, 'testOnly': True})+'\n', encoding='utf-8')
    # Match the SDK lock only in this disposable fixture; the shipping host is unchanged.
    lock = json.loads((ROOT/'toolchain.lock.json').read_text(encoding='utf-8'))
    profile_path = project/'build-profile.json5'
    profile = json.loads(profile_path.read_text(encoding='utf-8'))
    version = lock['harmonyNativeSdk']
    for product in profile['app']['products']:
        for key in ('compileSdkVersion', 'targetSdkVersion'):
            product[key] = version
    profile_path.write_text(json.dumps(profile, indent=2)+'\n', encoding='utf-8')
    (project/'local.properties').write_text('sdk.dir='+str(deveco/'sdk')+'\n', encoding='utf-8')
    env = os.environ.copy()
    env['DEVECO_SDK_HOME'] = str(deveco/'sdk')
    env['PATH'] = str(deveco/'tools/node/bin')+os.pathsep+env['PATH']
    run([deveco/'tools/ohpm/bin/ohpm', 'install', '--all'], base/'dependencies.log', project, env)
    run([deveco/'tools/hvigor/bin/hvigorw', '--mode', 'module', '-p', 'module=entry@default',
         '-p', 'product=default', '-p', 'buildMode=debug', 'assembleHap', '--no-daemon'],
        base/'compile.log', project, env)
    # Execute the pure lookup table read from this exact HAR, not from the checkout.
    with tarfile.open(har, 'r:gz') as package:
        raw = package.extractfile('package/src/main/ets/ErrorCatalogGenerated.ets').read()
    source = base/'delivered-error-table.ets'
    source.write_bytes(raw)
    javascript = r"""
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const ts=require(process.argv[2]),moduleValue={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(process.argv[1],'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
}).outputText,{module:moduleValue,exports:moduleValue.exports});
const C=moduleValue.exports.ErrorCatalogGenerated;
const catalog=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));
let cases=0;
for(const entry of catalog.errors) for(const b of entry.bindings) {
  if(b.platform!=='harmony') continue;
  const r=C.report(b.source,b.code,b.legacyCode,'checking');
  for(const field of ['key','category','message']) assert.equal(r[field],entry[field]);
  assert.equal(r.catalogSha256,C.SHA256); assert.equal(r.sourceRetryable,undefined); cases++;
}
let r=C.report('content','resource_download_failed',2103,'downloading',true);
assert.equal(r.key,'RESOURCE_NETWORK'); assert.equal(r.sourceRetryable,true); cases++;
r=C.report('future','unknown',2103,'checking');
assert.equal(r.key,'UNKNOWN'); assert.equal(r.sourceRetryable,undefined); cases++;
console.log(JSON.stringify({catalogSha256:C.SHA256,errorTableCases:cases}));
"""
    result = subprocess.run([str(deveco/'tools/node/bin/node'), '-e', javascript, str(source),
        str(deveco/'sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript'),
        str(ROOT/'contracts/game-platform-v2/error-catalog.json')], text=True, capture_output=True, check=True)
    report = {'scope': 'compile-only-HAP-and-delivered-HAR-pure-error-table',
              'harSHA256': har_sha, 'consumerCompiled': True, 'deviceRuntimeValidated': False,
              **json.loads(result.stdout)}
    (base/'result.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
