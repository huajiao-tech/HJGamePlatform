#!/usr/bin/env python3
"""Embed the immutable iOS SDK release identity; hosts never supply this value."""
import argparse
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--variant', choices=('debug', 'release'), required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    release = (ROOT / "VERSION").read_text().strip()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text('internal enum EmbeddedSDKBuildInfo { static let sdkVersion = ' + json.dumps(release) + ' }\n')

if __name__ == '__main__':
    main()
