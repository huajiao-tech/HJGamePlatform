#!/usr/bin/env python3
"""Fail when an existing public Core API binary signature is removed or changed."""
import argparse
import io
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

def normalize(signatures: set[str]) -> set[str]:
    # Kotlin explicitly marks methods final in an already-final class. This does
    # not change Java source or JVM linkage; never erase final for extensible types.
    final_owners = {entry.split('|')[0] for entry in signatures
                    if '|public final class ' in entry and entry.endswith('{')}
    result = set()
    for entry in signatures:
        owner, declaration, *rest = entry.split('|')
        if owner in final_owners and '(' in declaration:
            declaration = declaration.replace('public final ', 'public ')
            declaration = declaration.replace('public static final ', 'public static ')
        result.add('|'.join([owner, declaration, *rest]))
    return result

def signatures(aar: Path) -> set[str]:
    with zipfile.ZipFile(aar) as package:
        classes = package.read('classes.jar')
    with tempfile.TemporaryDirectory() as directory:
        jar = Path(directory) / 'classes.jar'
        jar.write_bytes(classes)
        with zipfile.ZipFile(io.BytesIO(classes)) as archive:
            names = sorted(name[:-6].replace('/', '.') for name in archive.namelist()
                if name.startswith('dev/gameplatform/sdk/') and name.endswith('.class')
                and '/internal/' not in name and '$1' not in name and '/BuildConfig.class' not in name)
        result = set()
        for name in names:
            output = subprocess.run(['javap', '-public', '-s', '-classpath', str(jar), name],
                capture_output=True, text=True, check=True).stdout
            lines = [line.strip() for line in output.splitlines() if line.strip()]
            header = next((line for line in lines if line.startswith('public ') and line.endswith('{')), None)
            if header is None:
                continue
            result.add(f'{name}|{header}')
            declaration = None
            for line in lines:
                if line.startswith('public ') or line.startswith('protected '):
                    if line != header:
                        declaration = line
                elif line.startswith('descriptor:') and declaration is not None:
                    result.add(f'{name}|{declaration}|{line}')
                    declaration = None
        return result

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--aar', type=Path, default=ROOT/'android/cocos-core/build/outputs/aar/cocos-core-debug.aar')
    parser.add_argument('--baseline', type=Path, default=ROOT/'api/android-core-1.0.0.txt')
    parser.add_argument('--print-current', action='store_true')
    parser.add_argument('--type', action='append', default=[],
                        help='Explicit migration slice only (also includes nested types); omit for the full release gate')
    args = parser.parse_args()
    current = signatures(args.aar)
    if args.print_current:
        print('\n'.join(sorted(current)))
        return
    baseline = normalize(set(args.baseline.read_text().splitlines()))
    current = normalize(current)
    if args.type:
        names = ['dev.gameplatform.sdk.' + name for name in args.type]
        for name in names:
            if not any(entry.startswith(name + '|') for entry in baseline):
                raise SystemExit('Unknown baseline API type: ' + name)
        def selected(entry):
            owner = entry.split('|')[0]
            return any(owner == name or owner.startswith(name + '$') for name in names)
        baseline = {entry for entry in baseline if selected(entry)}
        current = {entry for entry in current if selected(entry)}
    removed = sorted(baseline-current)
    if removed:
        raise SystemExit('Public Core API removed or changed:\n'+'\n'.join(removed))
    scope = 'selected migration slice, NOT full API' if args.type else 'full Core API'
    print(f'PASS ({scope}): {len(baseline)} baseline signatures retained; {len(current-baseline)} additions')

if __name__ == '__main__':
    main()
