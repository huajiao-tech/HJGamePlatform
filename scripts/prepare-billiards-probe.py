"""Prepare a signed instrumentation fixture offline; never package a private key."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path
import catalog_signing

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--bundle', type=Path, required=True)
p.add_argument('--output', type=Path, required=True)
args = p.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
encoded = lambda value: json.dumps(value, separators=(',', ':')).encode()
sha = lambda raw: hashlib.sha256(raw).hexdigest()
files = {'bundle/' + f.relative_to(args.bundle).as_posix(): f.read_bytes() for f in sorted(args.bundle.rglob('*')) if f.is_file()}
if not files: raise ValueError('Exported billiards probe bundle is required')
caps = [dict(id=name, apiVersion=1) for name in ['cocos.lifecycle', 'cocos.audio', 'game.billiards.core']]
manifest = dict(schemaVersion=3, gameId='billiards', version='1.0.0', platform='android', engineBuildId='instrumentation-probe', runtimeApiVersion=1,
                bundleName='billiards', entryScene='EmbeddingProbe', requiredCapabilities=caps,
                files=[dict(path=name, size=len(raw), sha256=sha(raw)) for name, raw in files.items()])
archive = args.output / 'billiards-probe.zip'
with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as z:
    for name, raw in {**files, 'manifest.json': encoded(manifest)}.items(): z.writestr(name, raw)
raw = archive.read_bytes()
game = dict(gameId='billiards', version='1.0.0', status='active', entryBundle='billiards', entryScene='EmbeddingProbe', requiredCapabilities=caps,
            artifacts=dict(android=dict(platform='android', engineBuildId='instrumentation-probe', packageUrl='https://example.invalid/billiards.zip', archiveSize=len(raw), archiveSha256=sha(raw))))
payload = encoded(dict(catalogRevision=1, runtimeApiVersion=1, games=[game]))
(args.output / 'billiards-probe.catalog.json').write_bytes(encoded(catalog_signing.sign(payload)))
