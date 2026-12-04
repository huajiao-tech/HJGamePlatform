#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Game Platform contributors
# SPDX-License-Identifier: LGPL-2.1-only
"""Check actual Cocos export files before bundling a Web release."""
import argparse
from pathlib import Path
import re


SPINE_PATH = re.compile(r'(^|[/._-])spine([/._-]|$)', re.IGNORECASE)
SPINE_RUNTIME = re.compile(
    rb'sp\.Skeleton|jsb_spine|spine\.(?:wasm|asm\.js)|spineWasmInit|createSpineSkeletonData',
    re.IGNORECASE,
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('export', type=Path)
    output = parser.parse_args().export
    if not (output / 'index.html').is_file() or not (output / 'cocos-js').is_dir():
        parser.error(f'Cocos Web export incomplete: {output}')
    for path in sorted(output.rglob('*')):
        if not path.is_file():
            continue
        relative = path.relative_to(output).as_posix()
        if SPINE_PATH.search(relative) or (
            path.suffix.lower() in ('.js', '.wasm', '.bin', '.json') and SPINE_RUNTIME.search(path.read_bytes())
        ):
            parser.error(f'Spine must be absent from the Web export: {relative}')


if __name__ == '__main__':
    main()
