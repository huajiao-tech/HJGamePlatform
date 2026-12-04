#!/usr/bin/env python3
"""Prepare a private loopback development deployment; no Go-owned child process."""
import argparse, base64, json, os, re
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--dsn-file',required=True,type=Path);p.add_argument('--output',required=True,type=Path);p.add_argument('--port',type=int,default=8130);a=p.parse_args()
if a.dsn_file.stat().st_mode & 0o077:p.error('DSN file must be private (0600)')
dsn=a.dsn_file.read_text().strip()
if not re.search(r'/watermelon_(?:local|test)(?:_[a-z0-9]+)?(?:\?|$)',dsn):p.error('explicit dedicated local/test database required')
if not 0<=a.port<=65535:p.error('invalid port')
a.output=a.output.resolve();a.output.parent.mkdir(parents=True,exist_ok=True)
c=dict(listen=f'127.0.0.1:{a.port}',dsn=dsn,signingKey=base64.b64encode(os.urandom(32)).decode(),origins=['http://127.0.0.1:8767','http://localhost:8767',f'http://127.0.0.1:{a.port}'],maxConnections=128)
fd=os.open(a.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as f:json.dump(c,f,indent=2);f.write('\n')
print('Private configuration:',a.output)
