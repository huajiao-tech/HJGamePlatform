"""Invoke storage with a durable receipt; an unknown result must not reupload."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import stat
from urllib.parse import urlsplit
from . import workspace


def file_scope(path):
    digest = hashlib.sha256()
    signature = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    with path.open('rb') as source:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size <= 0:
            raise ValueError('Expected a non-empty regular upload file')
        size = 0
        for block in iter(lambda: source.read(256 * 1024), b''):
            digest.update(block); size += len(block)
        after = os.fstat(source.fileno())
        current = path.stat()
        if size != before.st_size or signature(before) != signature(after) or signature(before) != signature(current):
            raise ValueError('File changed while preparing storage upload')
    return dict(environment='prod', app_id=1001, user_id='1000001', scene='game_assets',
                file=str(path), size=size, sha256=digest.hexdigest())


def valid_url(value):
    if not isinstance(value, str):
        return False
    parsed = urlsplit(value)
    return (parsed.scheme == 'https' and parsed.hostname and parsed.username is None and
            parsed.password is None and not parsed.fragment and not parsed.query and not any(ord(c) <= 32 for c in value))


def matches(row, expected):
    return isinstance(row, dict) and all(type(row.get(k)) is type(v) and row[k] == v for k, v in expected.items())


def complete(row, scope):
    return matches(row, dict(scope, stage='complete', success=True, uploaded=True, reported=True,
                             verified=True, dry_run=False)) and valid_url(row.get('url'))


def progress(row, scope):
    """Persist only scoped, non-secret fields; never raw stdout/stderr/headers."""
    if not matches(row, {k: scope[k] for k in ['environment', 'app_id', 'user_id', 'scene', 'file']}):
        return {}
    result = {}
    if row.get('stage') in {'prepare', 'prepared', 'presign', 'upload', 'report', 'verify', 'complete'}:
        result['stage'] = row['stage']
    request_id = row.get('request_id')
    if isinstance(request_id, str) and re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', request_id):
        result['request_id'] = request_id
    for key in ['uploaded', 'reported', 'verified']:
        if type(row.get(key)) is bool:
            result[key] = row[key]
    # An access URL with a query may contain a credential. The request ID is
    # sufficient for reconciling a failed attempt; do not retain that query.
    if valid_url(row.get('url')) and not urlsplit(row['url']).query:
        result['url'] = row['url']
    return result


def unconfirmed(record, path):
    detail = 'stage=' + str(record.get('stage', 'unknown'))
    if record.get('request_id'):
        detail += ' requestId=' + record['request_id']
    return 'outcome unconfirmed; ' + detail + '; inspect receipt ' + str(path) + ' before retrying'


def upload(path, executable=None, receipt_file=None):
    path = Path(path).resolve()
    selected = executable or os.environ.get('STORAGE_UPLOAD_CLI')
    cli = Path(selected).resolve() if selected else Path(__file__).resolve().parents[2] / 'tools/storage-upload'
    if not cli.is_file() or not os.access(cli, os.X_OK):
        raise ValueError('Build tools/storage-upload with bash external/tools/storage-upload/build.sh first')
    scope = file_scope(path)
    key = hashlib.sha256(json.dumps(scope, sort_keys=True).encode()).hexdigest()
    receipt_file = Path(receipt_file) if receipt_file else Path(__file__).resolve().parents[2] / 'work/storage-upload-receipts' / (key + '.json')
    with workspace.lock(receipt_file.with_name(receipt_file.name + '.lock')):
        if receipt_file.is_symlink():
            raise ValueError('Symlinked storage receipt refused')
        if receipt_file.exists():
            if receipt_file.stat().st_size > 64 * 1024:
                raise ValueError('Storage receipt exceeds size limit')
            record = json.loads(receipt_file.read_text())
            if not isinstance(record, dict) or record.get('scope') != scope:
                raise ValueError('Storage receipt belongs to a different file/scope')
            if record.get('outcome') == 'complete' and complete(record.get('receipt'), scope):
                if file_scope(path) != scope:
                    raise ValueError('File changed while reading cached storage receipt')
                return record['receipt']['url']
            raise ValueError('Previous upload ' + unconfirmed(record, receipt_file))
        record = dict(schema=1, scope=scope, outcome='unconfirmed', stage='invoking')
        # Reserve the attempt before starting a child: timeout, crash or invalid
        # JSON cannot silently turn an unknown remote result into a fresh upload.
        workspace.atomic_json(receipt_file, record)
        try:
            result = subprocess.run([
                str(cli), 'upload', '--env', 'prod', '--app-id', '1001', '--user-id', '1000001',
                '--scene', 'game_assets', '--json', str(path),
            ], capture_output=True, text=True, timeout=660)
        except (subprocess.TimeoutExpired, OSError):
            raise ValueError('storage-upload ' + unconfirmed(record, receipt_file)) from None
        try:
            batch = json.loads(result.stdout)
            rows = batch['results']
            if not isinstance(rows, list) or len(rows) != 1:
                raise ValueError()
            row = rows[0]
            record.update(progress(row, scope))
            workspace.atomic_json(receipt_file, record)
            accepted = batch['success'] is True and complete(row, scope)
        except (ValueError, KeyError, TypeError, IndexError, AttributeError):
            accepted = False
        if result.returncode:
            raise ValueError('storage-upload failed (exit ' + str(result.returncode) + '); ' + unconfirmed(record, receipt_file))
        if not accepted:
            raise ValueError('storage-upload did not return one complete matching HTTPS file receipt; ' + unconfirmed(record, receipt_file))
        # The scope hash also guards changes made while the child was running.
        if file_scope(path) != scope:
            raise ValueError('File changed during storage upload; ' + unconfirmed(record, receipt_file))
        record.update(outcome='complete', receipt={**scope, 'stage': 'complete', 'success': True,
                      'uploaded': True, 'reported': True, 'verified': True, 'dry_run': False, 'url': row['url']})
        workspace.atomic_json(receipt_file, record)
        return row['url']
