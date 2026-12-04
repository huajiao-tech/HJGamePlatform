#!/usr/bin/env python3
"""Rebuild Creator's unchanged WebP 0.2.1 for arm64 iOS 15 with real platform metadata.

Requires a clean pinned upstream checkout and byte-identical Creator public headers.
No binary load-command patching, dependency upgrade, or linker warning suppression.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def check_source(source, engine, pin):
    def git(*args): return subprocess.check_output(['git', '-C', str(source), *args], text=True).strip()
    if Path(git('rev-parse', '--show-toplevel')).resolve() != source.resolve() or git('rev-parse', 'HEAD') != pin['commit'] or git('status', '--porcelain', '--untracked-files=all'):
        raise ValueError('WebP source must be its own clean checkout at the locked commit')
    for name in ('decode.h', 'encode.h', 'types.h'):
        if (source / 'src/webp' / name).read_bytes().replace(b'\r\n', b'\n') != (engine / 'external/ios/include/webp' / name).read_bytes().replace(b'\r\n', b'\n'):
            raise ValueError('Creator and upstream WebP public headers differ: ' + name)
    if sha(engine / 'external/ios/libs/libwebp.a') != pin['replacedArchiveSha256']:
        raise ValueError('Pinned Creator device WebP archive changed')

def build(source, engine, output, jobs):
    pin = json.loads((ROOT / 'toolchain.lock.json').read_text())['iosSDK']['deviceWebp']
    check_source(source, engine, pin)
    output.mkdir(parents=True, exist_ok=True)
    sdk = subprocess.check_output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], text=True).strip()
    # This upstream version contains 32-bit ARM assembler, not arm64 NEON.
    # Use its unchanged portable implementation, as with the bundled arm64 codec.
    flags = ['-target', 'arm64-apple-ios15.0', '-isysroot', sdk, '-O2', '-g', '-fPIC',
             '-U__ARM_NEON__', '-U__ARM_NEON', '-I' + str(source / 'src')]
    inputs = []
    for group in ('dec', 'dsp', 'enc', 'utils'):
        text = (source / 'src' / group / 'Makefile.am').read_text()
        names = re.findall(r'^lib\w+_la_SOURCES \+= ([A-Za-z0-9_]+\.c)$', text, re.M)
        if not names: raise ValueError('Pinned WebP upstream object list changed')
        inputs.extend(source / 'src' / group / name for name in names)
    with tempfile.TemporaryDirectory(prefix='webp-device-', dir=output) as tmp:
        scratch = Path(tmp)
        def compile_file(path):
            obj = scratch / (path.parent.name + '_' + path.stem + '.o')
            subprocess.run(['xcrun', '--sdk', 'iphoneos', 'clang', *flags, '-c', str(path), '-o', str(obj)], check=True)
            info = subprocess.check_output(['xcrun', 'vtool', '-show-build', str(obj)], text=True)
            if not re.search(r'^\s*platform IOS\s*$', info, re.M) or not re.search(r'^\s*minos 15\.0\s*$', info, re.M):
                raise ValueError('WebP object has the wrong platform or minimum OS: ' + obj.name)
            return obj
        with ThreadPoolExecutor(max_workers=jobs) as pool: objects = list(pool.map(compile_file, inputs))
        archive = output / 'libwebp-arm64-aligned.a'
        subprocess.run(['xcrun', 'libtool', '-static', '-o', str(archive), *map(str, objects)], check=True)
        records = {}
        for obj in objects:
            raw = subprocess.check_output(['xcrun', 'ar', '-p', str(archive), obj.name])
            if hashlib.sha256(raw).hexdigest() != sha(obj): raise ValueError('WebP archiving changed object bytes')
            records[obj.name] = sha(obj)
    proof = dict(source=pin, target='arm64-apple-ios15.0', publicHeaders='byte-identical to Creator',
        compilerFlags=flags, compiler=subprocess.check_output(['xcrun', 'clang', '--version'], text=True).splitlines()[0],
        inputs={str(path.relative_to(source)): sha(path) for path in inputs}, objects=records, sha256=sha(archive))
    (output / 'webp-device-build.json').write_text(json.dumps(proof, indent=2) + '\n')
    (output / 'WEBP-COPYING.txt').write_bytes((source / 'COPYING').read_bytes())
    (output / 'WEBP-PATENTS.txt').write_bytes((source / 'PATENTS').read_bytes())
    check_source(source, engine, pin)
    return archive

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source', type=Path, default=ROOT / 'work/dependencies/webp-0.2.1')
    p.add_argument('--engine', type=Path, default=ROOT / 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native')
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--jobs', type=int, default=6)
    a = p.parse_args()
    if a.jobs < 1: p.error('jobs must be positive')
    print(build(a.source.resolve(), a.engine.resolve(), a.output.resolve(), a.jobs))

if __name__ == '__main__': main()
