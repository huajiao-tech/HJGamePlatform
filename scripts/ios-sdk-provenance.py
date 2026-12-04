#!/usr/bin/env python3
"""Record/verify the exact source and resource inputs for one iOS native build."""
import argparse, hashlib, json, subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def inputs():
    tracked=subprocess.check_output(['git','ls-files','-co','--exclude-standard','-z','--','ios','core','game','scripts'],cwd=ROOT).decode().split('\0')
    return {name:digest(ROOT/name) for name in sorted(set(tracked)) if name and (ROOT/name).is_file() and
            (not name.startswith('scripts/') or 'ios' in Path(name).name or Path(name).name=='env.sh')}
def resources():
    directory=ROOT/'build/ios-sdk-resources/data'
    return {str(p.relative_to(directory)):digest(p) for p in sorted(directory.rglob('*')) if p.is_file()}
def record():
    return {'schema':2,'revision':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
        'sourceDirty':bool(subprocess.check_output(['git','status','--porcelain','--untracked-files=normal'],cwd=ROOT,text=True)),
        'sources':inputs(),'resources':resources()}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=['record','verify']);p.add_argument('target',choices=['device','simulator']);a=p.parse_args()
    output=ROOT/f'build/ios-sdk-{a.target}/build-provenance.json';current=record()
    if a.action=='record': output.write_text(json.dumps(current,indent=2)+'\n');return
    previous=json.loads(output.read_text())
    if previous!=current:raise SystemExit('iOS build input drift: rebuild this native target and its matching resources')
    print('iOS source/resource provenance matches '+a.target)
if __name__=='__main__':main()
