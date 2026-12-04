#!/usr/bin/env python3
"""Verify shipped AARs, including nested jars and native JNI names, not source intent."""
import argparse
import io
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent.parent
OLD = (b'com/google/androidgamesdk', b'com/android/vending/expansion/zipfile')


def classes(data, label, isolated=False):
    result = set()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name in archive.namelist():
            if name.endswith('.jar'):
                found = classes(archive.read(name), label + '!' + name, isolated)
                assert not result & found, f'Duplicate classes inside {label}: {result & found}'
                result.update(found)
            elif name.endswith('.class'):
                assert name not in result, f'Duplicate class entry: {label}!{name}'
                result.add(name)
                if isolated:
                    value = archive.read(name)
                    for old in OLD:
                        assert old not in value and old.replace(b'/', b'.') not in value, (
                            f'Unrelocated class reference: {label}!{name}')
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', type=Path, default=ROOT / 'dist/android-playable-preview')
    parser.add_argument('--variant', choices=('debug', 'release'), default='debug')
    parser.add_argument('--peer', type=Path, action='append', default=[],
                        help='Existing host AAR/jar to check for duplicate class names')
    args = parser.parse_args()
    runtime = args.directory / f'billiards-runtime-{args.variant}.aar'
    api = args.directory / f'billiards-sdk-{args.variant}.aar'
    runtime_classes = classes(runtime.read_bytes(), runtime.name, isolated=True)
    api_classes = classes(api.read_bytes(), api.name, isolated=True)
    assert not runtime_classes & api_classes, 'SDK API and runtime contain duplicate classes'
    shipped = runtime_classes | api_classes
    for expected in (
        'dev/billiards/internal/google/androidgamesdk/GameActivity.class',
        'dev/billiards/internal/google/androidgamesdk/ChoreographerCallback.class',
        'dev/billiards/internal/google/androidgamesdk/SwappyDisplayManager.class',
        'dev/billiards/internal/expansion/zipfile/ZipResourceFile.class',
    ):
        assert expected in shipped, f'Missing isolated helper: {expected}'
    with zipfile.ZipFile(runtime) as archive:
        native = archive.read('jni/arm64-v8a/libbilliards_cocos.so')
        assert b'Java_dev_billiards_internal_google_androidgamesdk_GameActivity_loadNativeCode' in native
        assert b'dev/billiards/internal/google/androidgamesdk/GameActivity' in native
        for old in OLD:
            assert old not in native and old.replace(b'/', b'_') not in native, (
                f'Unrelocated JNI name: {old!r}')
    for peer in args.peer:
        duplicates = shipped & classes(peer.read_bytes(), peer.name)
        assert not duplicates, f'Host conflict with {peer.name}: {sorted(duplicates)}'
    print(f'PASS: {len(shipped)} SDK classes, nested jars, private JNI names, '
          f'{len(args.peer)} peer archives')


if __name__ == '__main__':
    main()
