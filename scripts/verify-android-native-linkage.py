#!/usr/bin/env python3
"""Check actual arm64 ELF imports against the pinned NDK and Android API stub exports.

This is a linkage gate, not a substitute for device loading, page-size or lifecycle tests.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent


def readelf(tool, *args):
    return subprocess.run([str(tool), *map(str, args)], check=True, capture_output=True, text=True).stdout


def symbols(tool, path, undefined):
    result = set()
    for line in readelf(tool, '--dyn-syms', '--wide', path).splitlines():
        fields = line.split()
        if len(fields) < 8 or not re.fullmatch(r'\d+:', fields[0]):
            continue
        if (fields[6] == 'UND') != undefined:
            continue
        if undefined and fields[4] != 'GLOBAL':
            continue  # Weak optional imports are reported by readelf, not treated as mandatory.
        if not undefined and (fields[4] not in ('GLOBAL', 'WEAK') or fields[5] not in ('DEFAULT', 'PROTECTED')):
            continue
        result.add(fields[7].split('@')[0])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library', type=Path, action='append', required=True)
    parser.add_argument('--sdk', type=Path, default=Path(os.environ.get('ANDROID_SDK_ROOT', ROOT / 'work/android-sdk')))
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    lock = json.loads((ROOT / 'toolchain.lock.json').read_text())
    ndk = args.sdk / 'ndk' / lock['androidNdk']
    host = 'darwin-x86_64' if platform.system() == 'Darwin' else 'linux-x86_64'
    tools = ndk / 'toolchains/llvm/prebuilt' / host
    tool = tools / 'bin/llvm-readelf'
    system = tools / 'sysroot/usr/lib/aarch64-linux-android' / str(lock['androidMinSdk'])
    cxx = tools / 'sysroot/usr/lib/aarch64-linux-android/libc++_shared.so'
    providers = {path.name: path for path in args.library}
    if len(providers) != len(args.library):
        raise SystemExit('Duplicate library filenames in the linkage set')
    if 'libc++_shared.so' in providers and providers['libc++_shared.so'].read_bytes() != cxx.read_bytes():
        raise SystemExit('libc++_shared.so does not match the pinned unmodified NDK input')
    reports = []
    for library in args.library:
        if not re.search(r'Machine:\s+AArch64', readelf(tool, '-h', library)):
            raise SystemExit(f'Not arm64: {library}')
        needed = re.findall(r'\(NEEDED\).*?\[([^\]]+)\]', readelf(tool, '-d', library))
        if library.name != 'libc++_shared.so' and 'libc++_shared.so' not in needed:
            raise SystemExit(f'Native library does not use the shared C++ runtime: {library.name}')
        available = set()
        dependencies = []
        for name in needed:
            provider = cxx if name == 'libc++_shared.so' else providers.get(name, system / name)
            if not provider.is_file():
                raise SystemExit(f'Unapproved or unavailable dependency {name} required by {library.name}')
            available |= symbols(tool, provider, False)
            dependencies.append(str(provider))
        imports = symbols(tool, library, True)
        missing = sorted(imports - available)
        if missing:
            raise SystemExit(f'Unresolved strong imports in {library.name}: {missing}')
        reports.append({'library': str(library), 'sha256': hashlib.sha256(library.read_bytes()).hexdigest(),
                        'strongImportCount': len(imports), 'resolvedStrongImportCount': len(imports),
                        'needed': needed, 'providers': dependencies})
    report = {'ndk': lock['androidNdk'], 'minimumApi': lock['androidMinSdk'],
              'cxxInputSha256': hashlib.sha256(cxx.read_bytes()).hexdigest(), 'libraries': reports,
              'deviceLoadingVerified': False, 'symbolVersionsVerified': False, 'pageSizeCompatibilityVerified': False}
    result = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.output:
        args.output.write_text(result)
    print(result, end='')


if __name__ == '__main__':
    main()
