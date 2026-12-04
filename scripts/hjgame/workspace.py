"""Private local trust and process locks, never shared database revisions."""
from contextlib import contextmanager
import base64
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import uuid
from .project import strict_json
import catalog_signing


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix='.' + path.name, dir=path.parent)
    temporary = Path(name)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, 'w') as stream:
            json.dump(value, stream, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            stream.flush(); os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists(): temporary.unlink()


@contextmanager
def lock(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try: fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error: raise ValueError('Another operation owns this workspace/device') from error
        yield
    finally:
        os.close(descriptor)


def next_build(root, runtime_commit):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    private = root / '.hjgame'
    if private.is_symlink(): raise ValueError('Symlinked developer directory refused')
    private.mkdir(mode=0o700, exist_ok=True)
    state = private / 'workspace.json'
    signing = catalog_signing.identity()
    catalog_signing.private_key()
    with lock(private / 'workspace.lock'):
        if state.exists():
            if state.is_symlink() or state.stat().st_size > 16384: raise ValueError('Invalid local workspace identity')
            value = strict_json(state.read_bytes())
            if not isinstance(value, dict) or set(value) != {'workspaceId', 'runtimeSourceCommit', 'revision'} or not re.fullmatch('[a-f0-9]{32}', value.get('workspaceId', '')) or type(value.get('revision')) is not int or value['revision'] < 1:
                raise ValueError('Corrupt local workspace identity; do not reset trusted revisions')
            if value['runtimeSourceCommit'] != runtime_commit: raise ValueError('Runtime changed: use another worktree for the new local Runtime')
            value['revision'] += 1
        else:
            value = dict(workspaceId=uuid.uuid4().hex, runtimeSourceCommit=runtime_commit, revision=1)
        if value['revision'] > 9007199254740991: raise ValueError('Local revision exhausted')
        atomic_json(state, value)
    identity = value['workspaceId']
    return dict(value, channel=f'dev-{runtime_commit[:12]}-{identity}', keyId=signing['keyId'],
                publicKeyBase64=signing['publicKey'])


@contextmanager
def device_lock(root, platform, device, owner):
    import hashlib
    key = hashlib.sha256((platform + ':' + device).encode()).hexdigest()
    with lock(Path(root) / (key + '.lock')):
        yield
