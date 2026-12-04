#!/usr/bin/env python3
"""Independent Python signature reference: no Go/Mock imports or execution."""
import base64
import hashlib
import hmac
import json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
vectors=json.loads((root/'contracts/game-platform-v2/signature-vectors.json').read_text())
assert len(vectors)>=3
for v in vectors:
    assert v['profile']=='GP2-HMAC-SHA256-SHARED-V1' and 'direction' not in v and 'key_id' not in v
    body=base64.b64decode(v['body_base64'],validate=True)
    digest=hashlib.sha256(body).hexdigest()
    canonical='\n'.join(str(v[k]) for k in ['profile','app_id','environment','timestamp','nonce','method','path','request_id'])+'\n'+digest
    signature=base64.b64encode(hmac.digest(base64.b64decode(v['key_base64'],validate=True),canonical.encode(),'sha256')).decode()
    assert digest==v['body_sha256'] and canonical==v['canonical'] and hmac.compare_digest(signature,v['signature']),v['name']
print(f'{len(vectors)} independently verified fixed signature vectors')
