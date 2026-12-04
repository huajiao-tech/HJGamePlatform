#!/usr/bin/env python3
"""Compile the shared C++ core and stage it as a Cocos resource."""
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def stage(resources):
    resources = Path(resources)
    with tempfile.TemporaryDirectory() as temporary:
        binary = Path(temporary) / 'billiards-core.wasm'
        subprocess.run(['bash', str(ROOT / 'scripts/build-wasm.sh'), str(binary)], check=True, stdout=sys.stderr)
        value = {'base64': base64.b64encode(binary.read_bytes()).decode('ascii')}
    (resources / 'billiards-core.json').write_text(json.dumps(value, separators=(',', ':')) + '\n')
    metadata = dict(ver='2.0.1', importer='json', imported=True,
                    uuid='ffdcefe8-15e2-47a3-8878-de3a4d8100d0', files=['.json'], subMetas={}, userData={})
    (resources / 'billiards-core.json.meta').write_text(json.dumps(metadata) + '\n')


if __name__ == '__main__':
    stage(sys.argv[1])
