#!/usr/bin/env python3
"""Build only Gomoku in an isolated Creator project. No Worker/Wasm or credentials."""
import argparse
import hashlib
from hjgame import project as definition, runtime
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def prepare_project(project, source):
    if not (project/'package.json').exists():
        shutil.copy2(source/'package.json', project/'package.json')
        shutil.copytree(ROOT/'game/settings',project/'settings')
        shutil.copytree(source/'assets',project/'assets/gomoku')
        (project/'assets/gomoku.meta').write_text(json.dumps(dict(ver='1.2.0',importer='directory',imported=True,uuid='101e9143-7d36-55fc-9bd0-f932bb539521',files=[],subMetas={},userData=dict(isBundle=True,bundleName='gomoku',priority=8))))
        types=project/'assets/gomoku/launcher';types.mkdir()
        (types/'LauncherProtocol.d.ts').write_text((ROOT/'game/assets/launcher/LauncherProtocol.ts').read_text().split('\nfunction object(')[0])
    boot=project/'assets/web'; boot.mkdir(exist_ok=True)
    shutil.copy2(source/'host-demo/GomokuWebBoot.ts',boot/'GomokuWebBoot.ts')
    uid='897e2a11-01ac-4b31-b503-1eff13154f5f'
    (boot/'GomokuWebBoot.ts.meta').write_text(json.dumps(dict(ver='4.0.24',importer='typescript',imported=True,uuid=uid,files=[],subMetas={},userData={})))
    alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    raw=uid.replace('-',''); compressed=raw[:5]+''.join(alphabet[int(raw[i:i+3],16)>>6]+alphabet[int(raw[i:i+3],16)&63] for i in range(5,32,3))
    scene='12795120-7259-44fa-890c-24459dc0bffc'
    content=json.loads((ROOT/'game/assets/launcher/Launcher.scene').read_text()); content[0]['_name']=content[1]['_name']='GomokuWebBoot'; content[1]['_id']=scene; content[3]['__type__']=compressed
    (boot/'Web.scene').write_text(json.dumps(content))
    (boot/'Web.scene.meta').write_text(json.dumps(dict(ver='1.1.50',importer='scene',imported=True,uuid=scene,files=[],subMetas={},userData={})))
    # Fixed localhost URLs otherwise reuse old bundle JS/WAVs in the browser's
    # cache, even when another fingerprinted project is now being served.
    config = dict(name='GomokuH5', platform='web-mobile', debug=True, md5Cache=True, buildPath='project://build', outputName='web', startScene=scene,
                  scenes=[dict(url='db://assets/web/Web.scene',uuid=scene)], packages={'web-mobile':{'orientation':'portrait'}})
    config['engineModulesConfigKey'] = 'publicWeb'
    config_path = project/'gomoku-build.json'; config_path.write_text(json.dumps(config)+'\n')
    return config_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--standalone', action='store_true', help='Export only the V2 game scene for the standalone lobby')
    args = parser.parse_args()
    subprocess.run(['python3', ROOT / 'scripts/validate-gomoku-assets.py'], check=True)
    source = ROOT/'games/gomoku'
    definition.load(source/'game.config.json')
    files = sorted(p for p in (source/'assets').rglob('*') if p.is_file())
    files += [source/'package.json', source/'game.config.json', source/'host-demo/GomokuWebBoot.ts', ROOT/'game/assets/launcher/Launcher.scene',Path(__file__)]
    files.append(ROOT/'game/settings/v2/packages/engine.json')
    fingerprint = hashlib.sha256(b''.join(str(p.relative_to(ROOT)).encode()+hashlib.sha256(p.read_bytes()).digest() for p in files)).hexdigest()
    build_root = ROOT/'build/gomoku-h5'
    build_root.mkdir(parents=True, exist_ok=True)
    creator = os.environ.get('COCOS_CREATOR',str(ROOT/'work/tools/CocosCreator.app/Contents/MacOS/CocosCreator'))
    with runtime.workspace.lock(runtime.creator_lock(creator)):
        for attempt in range(3):
            # Creator can rewrite incoming .meta files when its importers fail to start.
            # Retry from a clean project rather than reusing that asset database.
            project = Path(tempfile.mkdtemp(prefix=f'{fingerprint[:20]}-', dir=build_root))
            config_path = prepare_project(project, source)
            log_path = project/'creator.log'
            with log_path.open('wb') as log:
                result = subprocess.run([creator,'--project',str(project),'--build','configPath='+str(config_path)],
                                        cwd=project,stdout=log,stderr=subprocess.STDOUT)
            if not runtime.importer_startup_failed(project):
                break
            if attempt == 2:
                raise SystemExit('Creator importers unavailable after three isolated attempts; see '+str(log_path))
    output = project/'build/web'
    if result.returncode != 36 or not (output/'index.html').is_file():
        raise SystemExit('Creator H5 export failed; see '+str(log_path))
    subprocess.run(['node', str(source/'tests/gomoku-audio.test.cjs'), str(output)], check=True)
    print(str(output), flush=True)


if __name__ == '__main__': main()
