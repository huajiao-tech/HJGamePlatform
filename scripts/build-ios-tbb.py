#!/usr/bin/env python3
"""Rebuild pinned TBB 2020.2 for arm64 iOS Simulator 15.0, outside Creator.

Uses the upstream object list and recipes unchanged. Only the compiler target
and final static archive command are supplied by this adapter. No downloads.
"""
import argparse
import hashlib
import json
import re
import shlex
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_source(source, engine, pin):
    def git(*args):
        return subprocess.check_output(['git', '-C', str(source), *args], text=True).strip()
    if Path(git('rev-parse', '--show-toplevel')).resolve() != source.resolve():
        raise ValueError('TBB source must be its own pinned Git checkout')
    if git('rev-parse', 'HEAD') != pin['commit'] or git('status', '--porcelain', '--untracked-files=all'):
        raise ValueError('TBB source must be clean at the locked commit')
    headers = engine / 'external/sources/tbb'
    paths = sorted(headers.rglob('*.h'))
    if not paths:
        raise ValueError('Creator TBB headers are missing')
    for header in paths:
        counterpart = source / 'include/tbb' / header.relative_to(headers)
        if not counterpart.is_file() or header.read_bytes().replace(b'\r\n', b'\n') != counterpart.read_bytes().replace(b'\r\n', b'\n'):
            raise ValueError(f'Creator and upstream TBB headers differ: {header}')
    return len(paths)


def build(source, engine, output, jobs):
    pin = json.loads((ROOT / 'toolchain.lock.json').read_text())['iosSDK']['simulatorTbb']
    count = check_source(source, engine, pin)
    bundled = engine / 'external/ios-m1-simulator/libs/libtbb_static.a'
    if sha(bundled) != pin['replacedArchiveSha256']:
        raise ValueError('Pinned Creator simulator TBB archive changed; review the adapter')
    output.mkdir(parents=True, exist_ok=True)
    # Never reuse objects built with different flags or an earlier SDK.
    with tempfile.TemporaryDirectory(prefix='tbb-simulator-', dir=output) as scratch:
        scratch = Path(scratch)
        sdk = subprocess.check_output(['xcrun', '--sdk', 'iphonesimulator', '--show-sdk-path'], text=True).strip()
        flags = ['-target', 'arm64-apple-ios15.0-simulator', '-isysroot', sdk,
                 '-stdlib=libc++', '-std=gnu++11', '-O2', '-g', '-fPIC',
                 '-DUSE_PTHREAD', '-D__TBB_BUILD=1', '-DTBB_SUPPRESS_DEPRECATED_MESSAGES=1']
        command = ['make', '-f', str(source / 'build/Makefile.tbb'), f'-j{jobs}',
                   f'tbb_root={source}', 'arch=arm64', 'compiler=clang', 'cfg=release',
                   'target=ios', f'SDKROOT={sdk}', 'IPHONEOS_DEPLOYMENT_TARGET=15.0',
                   'CPLUS=xcrun --sdk iphonesimulator clang++', f'CPLUS_FLAGS={shlex.join(flags)}',
                   'TBB.DLL=libtbb_static.a', 'TBB.DEF=', 'LIB_LINK_CMD=xcrun libtool -static',
                   'LIB_OUTPUT_KEY=-o ', 'LIB_LINK_LIBS=', 'LIB_LINK_FLAGS=']
        subprocess.run(command, cwd=scratch, check=True)
        if subprocess.check_output(['xcrun', 'lipo', '-archs', str(scratch / 'libtbb_static.a')], text=True).split() != ['arm64']:
            raise ValueError('TBB archive must contain only arm64')
        objects = sorted(scratch.glob('*.o'))
        if not objects:
            raise ValueError('TBB build produced no objects')
        records = {}
        for obj in objects:
            info = subprocess.check_output(['xcrun', 'vtool', '-show-build', str(obj)], text=True)
            if not re.search(r'^\s*platform IOSSIMULATOR\s*$', info, re.M) or not re.search(r'^\s*minos 15\.0\s*$', info, re.M):
                raise ValueError(f'TBB object has the wrong platform or deployment target: {obj.name}')
            archived = subprocess.check_output(['xcrun', 'ar', '-p', str(scratch / 'libtbb_static.a'), obj.name])
            if hashlib.sha256(archived).hexdigest() != sha(obj):
                raise ValueError(f'TBB archive changed object bytes: {obj.name}')
            records[obj.name] = sha(obj)
        destination = output / 'libtbb-simulator-arm64-ios15.a'
        destination.write_bytes((scratch / 'libtbb_static.a').read_bytes())
    proof = {'source': pin, 'verifiedCreatorHeaders': count,
             'target': 'arm64-apple-ios15.0-simulator', 'compilerFlags': flags,
             'compiler': subprocess.check_output(['xcrun', 'clang++', '--version'], text=True).splitlines()[0],
             'objects': records, 'sha256': sha(destination)}
    (output / 'tbb-simulator-build.json').write_text(json.dumps(proof, indent=2) + '\n')
    (output / 'TBB-LICENSE.txt').write_bytes((source / 'LICENSE').read_bytes())
    # Catch concurrent source changes before using the result.
    check_source(source, engine, pin)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT / 'work/dependencies/tbb-2020.2')
    parser.add_argument('--engine', type=Path, default=ROOT / 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--jobs', type=int, default=6)
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error('--jobs must be positive')
    print(build(args.source.resolve(), args.engine.resolve(), args.output.resolve(), args.jobs))


if __name__ == '__main__':
    main()
