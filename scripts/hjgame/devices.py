"""Explicit-device USB transfer. No root, public storage, install or cache reset."""
import io
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tarfile
import tempfile
import uuid
from . import project

DISABLED = b'{"schemaVersion":1,"mode":"hjgame-disabled"}'
OWNER_ACK = b'HJGAME_OWNER_V1\n'


def transfer_inventory(directory, build_id):
    directory = Path(directory)
    if directory.is_symlink() or not re.fullmatch('[a-f0-9]{64}', build_id): raise ValueError('Invalid developer snapshot')
    paths = sorted(directory.iterdir())
    if any(p.is_symlink() or not p.is_file() for p in paths): raise ValueError('Transfer accepts only regular snapshot files')
    names = {p.name for p in paths}
    archives = [p for p in paths if re.fullmatch('[a-f0-9]{64}\\.zip', p.name)]
    if len(archives) != 1 or names != {'profile.json', 'catalog.json', archives[0].name}: raise ValueError('Unexpected developer transfer files')
    if (directory / 'profile.json').stat().st_size > 64 * 1024 or (directory / 'catalog.json').stat().st_size > 512 * 1024 or archives[0].stat().st_size > 64 * 1024 * 1024:
        raise ValueError('Developer transfer exceeds metadata/archive limits')
    profile = project.strict_json((directory / 'profile.json').read_bytes())
    if profile.get('buildId') != build_id or not re.fullmatch('[a-f0-9]{32}', profile.get('workspaceId', '')): raise ValueError('Transfer workspace/build differs from profile')
    inventory = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    if inventory['catalog.json'] != profile.get('catalogSha256') or inventory[archives[0].name] != archives[0].stem: raise ValueError('Transfer bytes changed after signing')
    return profile, inventory


def same_owner(raw, workspace_id):
    if not raw: return
    if len(raw) > 64 * 1024: raise ValueError('Oversized device workspace marker')
    profile = project.strict_json(raw)
    if profile == {'schemaVersion': 1, 'mode': 'hjgame-disabled'}: return
    if not isinstance(profile, dict) or profile.get('mode') != 'hjgame-local' or profile.get('workspaceId') != workspace_id:
        raise ValueError('This Debug app belongs to another/invalid workspace; disable local mode and restart it before switching')


def android_owner(device, application, workspace_id):
    script = 'set -eu; p=files/hjgame-dev/current.json; test ! -L "$p"; printf "HJGAME_OWNER_V1\\n"; if test -e "$p"; then head -c 65537 "$p"; fi'
    # exec-out/exec-in pass argv directly; unlike `adb shell`, they do not
    # need another shell-quoting layer around the complete script.
    result = subprocess.run(['adb', '-s', device, 'exec-out', 'run-as', application, 'sh', '-c', script],
                            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if not result.stdout.startswith(OWNER_ACK): raise ValueError('Unable to read Debug app ownership marker')
    same_owner(result.stdout[len(OWNER_ACK):], workspace_id)


def ios_owner(device, application, workspace_id):
    common = ['xcrun', 'devicectl', 'device']
    options = ['--device', device, '--domain-type', 'appDataContainer', '--domain-identifier', application, '--timeout', '30']
    with tempfile.TemporaryDirectory(prefix='hjgame-device-owner-') as temporary:
        root = Path(temporary)
        def listing(directory):
            output = root / 'listing.json'
            subprocess.run(common + ['info', 'files', *options, '--subdirectory', directory, '--no-recurse', '--json-output', str(output)],
                           check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            value = project.strict_json(output.read_bytes())
            if value.get('info', {}).get('outcome') != 'success' or not isinstance(value.get('result', {}).get('files'), list):
                raise ValueError('Unable to inspect selected Debug app workspace')
            return value['result']['files']
        folders = [item for item in listing('Documents') if item.get('name') == 'hjgame-dev']
        if not folders: return
        if len(folders) != 1 or folders[0].get('resources', {}).get('isSymbolicLink') is not False:
            raise ValueError('Unsafe Debug app workspace directory')
        markers = {entry.get('name'): entry for entry in listing('Documents/hjgame-dev') if entry.get('name') in ('current.json', 'pending.json')}
        # Match the host's precedence. A validated explicit disable/new pending
        # request supersedes current.json, even before the cold-start import.
        entry = markers.get('pending.json', markers.get('current.json'))
        if entry is not None:
            if entry.get('resources', {}).get('isSymbolicLink') is not False or not 0 < entry.get('metadata', {}).get('size', 0) <= 64 * 1024:
                raise ValueError('Invalid device workspace marker')
            target = root / entry['name']
            subprocess.run(common + ['copy', 'from', *options, '--source', 'Documents/hjgame-dev/' + entry['name'], '--destination', str(target)],
                           check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            same_owner(target.read_bytes(), workspace_id)


def disable(platform, device, application):
    safe_identifier(device); safe_identifier(application)
    if platform == 'android':
        script = 'set -eu; umask 077; mkdir -p files/hjgame-dev; cat > files/hjgame-dev/current.json.tmp; mv files/hjgame-dev/current.json.tmp files/hjgame-dev/current.json; printf HJGAME_DISABLED_V1'
        # shell -T transports both stdin and stdout with remote exit status.
        # exec-in is write-only on some adb versions and loses commit receipts.
        result = subprocess.run(['adb', '-s', device, 'shell', '-T', 'run-as', application, 'sh', '-c', shlex.quote(script)], input=DISABLED,
                                check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if result.stdout != b'HJGAME_DISABLED_V1': raise ValueError('Device did not confirm disabling local mode')
    elif platform == 'ios':
        with tempfile.TemporaryDirectory(prefix='hjgame-disable-') as temporary:
            marker = Path(temporary) / 'disabled.json'; marker.write_bytes(DISABLED)
            subprocess.run(['xcrun', 'devicectl', 'device', 'copy', 'to', '--device', device, '--domain-type', 'appDataContainer',
                            '--domain-identifier', application, '--source', str(marker), '--destination', 'Documents/hjgame-dev/pending.json', '--timeout', '30'],
                           check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    elif platform == 'harmony':
        prefix = harmony_device(device, application)
        with tempfile.TemporaryDirectory(prefix='hjgame-disable-') as temporary:
            marker = Path(temporary) / 'disabled.json'; marker.write_bytes(DISABLED)
            # Require the Debug bootstrap directory; never create a public-storage fallback.
            harmony_receive(prefix, application, 'current.json', Path(temporary) / 'current.json')
            harmony_send(prefix, application, marker, 'pending.json')
            target = Path(temporary) / 'pending.json'
            harmony_receive(prefix, application, 'pending.json', target)
            if target.read_bytes() != DISABLED: raise ValueError('USB disable marker read-back failed')
    else: raise ValueError('Unsupported local development platform')


def safe_identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}', value):
        raise ValueError('Explicit safe device/application identity required')
    return value


def android_push(device, application, directory, build_id):
    safe_identifier(device); safe_identifier(application)
    profile, inventory = transfer_inventory(directory, build_id)
    directory = Path(directory)
    paths = sorted(directory.rglob('*'))
    if not (directory / 'profile.json').is_file() or any(p.is_symlink() or (not p.is_file() and not p.is_dir()) for p in paths):
        raise ValueError('Invalid developer transfer directory')
    if sum(p.stat().st_size for p in paths if p.is_file()) > 72 * 1024 * 1024: raise ValueError('Developer transfer exceeds bounded staging size')
    # run-as itself is the Android debuggable-app gate. Never use su/adb root.
    subprocess.run(['adb', '-s', device, 'shell', 'run-as', application, 'id'], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    android_owner(device, application, profile['workspaceId'])
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode='w') as stream:
        for path in paths:
            if path.is_file(): stream.add(path, arcname=path.relative_to(directory).as_posix(), recursive=False)
    base = 'files/hjgame-dev'
    final = f'{base}/snapshots/{build_id}'
    checks = ''.join(f'{sha}  {name}\n' for name, sha in inventory.items())
    script = (f'set -eu; umask 077; mkdir -p {base}/snapshots; '
              f'test ! -e {final}.incoming; test ! -e {final}; mkdir {final}.incoming; '
              f'tar -xf - -C {final}.incoming; (cd {final}.incoming; printf %s {shlex.quote(checks)} | sha256sum -c -); mv {final}.incoming {final}; '
              f'cp {final}/profile.json {base}/current.json.tmp; mv {base}/current.json.tmp {base}/current.json; '
              f'printf HJGAME_COMMITTED_V1:{build_id}')
    result = subprocess.run(['adb', '-s', device, 'shell', '-T', 'run-as', application, 'sh', '-c', shlex.quote(script)],
                            input=archive.getvalue(), check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    # Some adb exec implementations return zero even when the remote shell
    # exits nonzero. Require an acknowledgement only emitted after atomic commit.
    if not result.stdout.endswith(('HJGAME_COMMITTED_V1:' + build_id).encode()):
        raise ValueError('Device did not confirm verified USB commit; selected snapshot was not acknowledged')


def ios_push(device, application, directory, build_id):
    safe_identifier(device); safe_identifier(application)
    profile, inventory = transfer_inventory(directory, build_id)
    directory = Path(directory)
    if directory.is_symlink() or not (directory / 'profile.json').is_file() or any(p.is_symlink() for p in directory.rglob('*')):
        raise ValueError('Invalid developer transfer directory')
    if sum(p.stat().st_size for p in directory.rglob('*') if p.is_file()) > 72 * 1024 * 1024: raise ValueError('Developer transfer exceeds bounded staging size')
    ios_owner(device, application, profile['workspaceId'])
    common = ['xcrun', 'devicectl', 'device', 'copy', 'to', '--device', device,
              '--domain-type', 'appDataContainer', '--domain-identifier', application, '--timeout', '30']
    # Immutable content first. The host validates pending.json and atomically
    # accepts it; a failed copy never replaces the currently selected snapshot.
    subprocess.run(common + ['--source', str(directory), '--destination', f'Documents/hjgame-dev/snapshots/{build_id}'],
                   check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    # Verify device bytes before publishing pending.json. Exit status alone is not integrity evidence.
    with tempfile.TemporaryDirectory(prefix='hjgame-usb-readback-') as temporary:
        for name, expected in inventory.items():
            target = Path(temporary) / name
            subprocess.run(['xcrun', 'devicectl', 'device', 'copy', 'from', '--device', device, '--domain-type', 'appDataContainer',
                            '--domain-identifier', application, '--source', f'Documents/hjgame-dev/snapshots/{build_id}/{name}',
                            '--destination', str(target), '--timeout', '30'], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if hashlib.sha256(target.read_bytes()).hexdigest() != expected: raise ValueError('USB read-back integrity failure; current snapshot was not changed')
    subprocess.run(common + ['--source', str(directory / 'profile.json'), '--destination', 'Documents/hjgame-dev/pending.json'],
                   check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


# The entry UIAbilityContext.filesDir is module-private, not the
# application context's /base/files directory. Match the SDK's actual context.
HARMONY_ROOT = '/data/storage/el2/base/haps/entry/files/hjgame-dev/'
HARMONY_USB_PARENT = '/data/storage/el2/base/haps/entry/files/game-platform-v2/'


def hdc_executable():
    sdk = Path(os.environ.get('OHOS_SDK_ROOT', '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony'))
    return shutil.which('hdc') or str(sdk / 'toolchains/hdc')


def harmony_device(device, application):
    safe_identifier(device); safe_identifier(application)
    prefix = [hdc_executable(), '-t', device]
    result = subprocess.run(prefix + ['shell', 'param', 'get', 'const.ohos.apiversion'],
                            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    value = result.stdout.strip()
    if not value.isdigit() or int(value) < 15: raise ValueError('Harmony USB sandbox transfer requires API 15 or newer')
    return prefix


def harmony_receive(prefix, application, relative, target, *, optional=False, root=HARMONY_ROOT):
    result = subprocess.run(prefix + ['file', 'recv', '-b', application, root + relative, str(target)],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    output = result.stdout + result.stderr
    missing = b'E005102' in output or b'Error opening file: no such file or directory' in output
    if optional and missing and not target.exists(): return False
    if result.returncode or b'[Fail]' in output or b'FileTransfer finish' not in output or not target.is_file():
        raise ValueError('Cannot read Harmony Debug app private files; start the USB-enabled Debug app first')
    return True


def harmony_send(prefix, application, source, relative, *, root=HARMONY_ROOT):
    result = subprocess.run(prefix + ['file', 'send', '-m', '-b', application, str(source), root + relative],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    if result.returncode or b'[Fail]' in result.stdout + result.stderr or b'FileTransfer finish' not in result.stdout:
        raise ValueError('Harmony USB transfer failed; current snapshot was not changed')


def harmony_push(device, application, directory, build_id):
    profile, inventory = transfer_inventory(directory, build_id)
    if Path(directory).name != build_id: raise ValueError('Harmony transfer directory must be named by buildId')
    if profile.get('platform') != 'harmony': raise ValueError('Harmony USB requires a Harmony snapshot')
    prefix = harmony_device(device, application)
    with tempfile.TemporaryDirectory(prefix='hjgame-harmony-readback-') as temporary:
        root = Path(temporary)
        # current.json is prepared by the explicit Debug bootstrap. pending has
        # the same precedence as the iOS importer, including explicit disable.
        current = root / 'current.json'
        harmony_receive(prefix, application, 'current.json', current)
        pending = root / 'pending.json'
        marker = pending if harmony_receive(prefix, application, 'pending.json', pending, optional=True) else current
        same_owner(marker.read_bytes(), profile['workspaceId'])
        # HDC recursively sends the buildId directory into the app-created snapshots directory.
        harmony_send(prefix, application, Path(directory), 'snapshots/')
        for name, expected in inventory.items():
            target = root / name
            harmony_receive(prefix, application, f'snapshots/{build_id}/{name}', target)
            if hashlib.sha256(target.read_bytes()).hexdigest() != expected:
                raise ValueError('USB read-back integrity failure; current snapshot was not changed')
        harmony_send(prefix, application, Path(directory) / 'profile.json', 'pending.json')
        target = root / 'published.json'
        harmony_receive(prefix, application, 'pending.json', target)
        if hashlib.sha256(target.read_bytes()).hexdigest() != inventory['profile.json']:
            raise ValueError('USB pending marker read-back integrity failure')


# V2 USB uses independent per-game receipts. Legacy dev-support above is unchanged.
def usb_root_path(platform):
    return {'android':'files/hjgame-runtime/usb', 'ios':'Library/Application Support/usb', 'harmony':'game-platform-v2/usb'}[platform]


def _usb_relative(value):
    if not isinstance(value, str) or not value or any(not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.-]*', p) or p in ('.', '..') for p in value.split('/')):
        raise ValueError('Unsafe USB-relative path')
    return value


def _ios_files(device, application, directory):
    with tempfile.TemporaryDirectory(prefix='hjgame-usb-list-') as temporary:
        output=Path(temporary)/'files.json'
        subprocess.run(['xcrun','devicectl','device','info','files','--device',device,'--domain-type','appDataContainer',
                        '--domain-identifier',application,'--subdirectory',directory,'--no-recurse','--json-output',str(output),'--timeout','30'],
                       check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        result=project.strict_json(output.read_bytes())
        if result.get('info',{}).get('outcome') != 'success' or not isinstance(result.get('result',{}).get('files'),list):
            raise ValueError('Cannot inspect selected Debug app USB directory')
        return result['result']['files']


def _ios_usb_copy(device,application,source,destination):
    subprocess.run(['xcrun','devicectl','device','copy','to','--device',device,'--domain-type','appDataContainer',
                    '--domain-identifier',application,'--source',str(source),'--destination',destination,'--timeout','30'],
                   check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)


def usb_games(platform,device,application):
    safe_identifier(device); safe_identifier(application)
    if platform == 'android':
        script='set -eu; p=files/hjgame-runtime/usb; test ! -L files/hjgame-runtime; test ! -L "$p"; test ! -L "$p/games"; if test -d "$p/games"; then for d in "$p/games/"*; do test ! -L "$d"; if test -d "$d"; then basename "$d"; fi; done; fi'
        raw=subprocess.check_output(['adb','-s',device,'exec-out','run-as',application,'sh','-c',script],stderr=subprocess.PIPE)
        names=raw.decode('utf-8').splitlines()
    elif platform == 'ios':
        parent='Library'
        for component in ('Application Support','usb','games'):
            entries=[e for e in _ios_files(device,application,parent) if e.get('name')==component]
            if not entries: return []
            if len(entries)!=1 or entries[0].get('resources',{}).get('isSymbolicLink') is not False: raise ValueError('Unsafe iOS USB directory')
            parent+='/'+component
        entries=_ios_files(device,application,parent)
        if any(e.get('resources',{}).get('isSymbolicLink') is not False for e in entries): raise ValueError('Unsafe iOS USB game directory')
        names=[e.get('name','') for e in entries]
    elif platform == 'harmony':
        prefix=harmony_device(device,application)
        # App-private HDC file operations do not offer a directory-list API.
        # The SDK writes this bounded index for discovery only; selection never trusts it.
        with tempfile.TemporaryDirectory(prefix='hjgame-usb-index-') as temporary:
            target=Path(temporary)/'games.json'
            if not harmony_receive(prefix,application,'usb/games.json',target,optional=True,root=HARMONY_USB_PARENT): return []
            if not 0 < target.stat().st_size <= 65536: raise ValueError('Harmony USB discovery index exceeds limit')
            value=project.strict_json(target.read_bytes())
            if not isinstance(value,list) or len(value)>1024: raise ValueError('Invalid Harmony USB discovery index')
            names=value
    else: raise ValueError('Unsupported USB platform')
    return sorted(project.game_id(n) for n in names)


def usb_read(platform,device,application,relative,optional=False):
    safe_identifier(device); safe_identifier(application); _usb_relative(relative)
    if platform == 'android':
        parts=('files/hjgame-runtime/usb/'+relative).split('/')
        checks='; '.join('test ! -L '+shlex.quote('/'.join(parts[:i])) for i in range(2,len(parts)+1))
        target=shlex.quote('/'.join(parts))
        script='set -eu; '+checks+'; printf HJGAME_USB_READ_V2; if test -f '+target+'; then test -s '+target+'; head -c 65537 '+target+'; elif test -e '+target+'; then exit 3; fi'
        raw=subprocess.check_output(['adb','-s',device,'exec-out','run-as',application,'sh','-c',script],stderr=subprocess.PIPE)
        if not raw.startswith(b'HJGAME_USB_READ_V2'): raise ValueError('USB read was not acknowledged')
        value=raw[len(b'HJGAME_USB_READ_V2'):]
        if not value:
            if optional: return None
            raise ValueError('USB metadata is missing')
        if len(value)>65536: raise ValueError('USB metadata exceeds limit')
        return value
    if platform == 'ios':
        parts=relative.split('/')
        if relative!='mode.json' and (len(parts)!=3 or parts[0]!='games'): raise ValueError('Expected USB mode or per-game receipt')
        parent='Library'
        for component in ['Application Support','usb',*parts[:-1]]:
            entries=[e for e in _ios_files(device,application,parent) if e.get('name')==component]
            if not entries:
                if optional: return None
                raise ValueError('USB directory is missing')
            if len(entries)!=1 or entries[0].get('resources',{}).get('isSymbolicLink') is not False: raise ValueError('Unsafe iOS USB directory')
            parent+='/'+component
        entries=[e for e in _ios_files(device,application,parent) if e.get('name')==parts[-1]]
        if not entries:
            if optional: return None
            raise ValueError('USB receipt is missing')
        if len(entries)!=1 or entries[0].get('resources',{}).get('isSymbolicLink') is not False or not 0 < entries[0].get('metadata',{}).get('size',0)<=65536:
            raise ValueError('Unsafe USB receipt')
        with tempfile.TemporaryDirectory(prefix='hjgame-usb-read-') as temporary:
            target=Path(temporary)/'receipt.json'
            subprocess.run(['xcrun','devicectl','device','copy','from','--device',device,'--domain-type','appDataContainer',
                            '--domain-identifier',application,'--source','Library/Application Support/usb/'+relative,'--destination',str(target),'--timeout','30'],
                           check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            return target.read_bytes()
    if platform == 'harmony':
        prefix=harmony_device(device,application)
        with tempfile.TemporaryDirectory(prefix='hjgame-usb-read-') as temporary:
            target=Path(temporary)/'receipt.json'
            if not harmony_receive(prefix,application,'usb/'+relative,target,optional=optional,root=HARMONY_USB_PARENT): return None
            if target.stat().st_size>65536: raise ValueError('USB metadata exceeds limit')
            return target.read_bytes()
    raise ValueError('Unsupported USB platform')


def usb_write_mode(platform,device,application,value):
    safe_identifier(device); safe_identifier(application)
    if value not in ('usb','network'): raise ValueError('Invalid USB mode')
    raw=json.dumps({'mode':value},separators=(',',':')).encode('utf-8')
    with tempfile.TemporaryDirectory(prefix='hjgame-usb-mode-') as temporary:
        base=Path(temporary); directory=(base/'Library'/'Application Support'/'usb') if platform=='ios' else base/'usb'; directory.mkdir(parents=True)
        marker=directory/'mode.json'; marker.write_bytes(raw)
        if platform=='android':
            stage='.mode-'+uuid.uuid4().hex
            script=('set -eu; umask 077; test ! -L files/hjgame-runtime; test ! -L files/hjgame-runtime/usb; '
                    'mkdir -p files/hjgame-runtime/usb; p=files/hjgame-runtime/usb; test ! -L "$p/mode.json"; '
                    'cat > "$p/'+stage+'"; mv "$p/'+stage+'" "$p/mode.json"; printf HJGAME_USB_MODE_V1')
            result=subprocess.run(['adb','-s',device,'shell','-T','run-as',application,'sh','-c',shlex.quote(script)],
                                  input=raw,check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            if not result.stdout.endswith(b'HJGAME_USB_MODE_V1'): raise ValueError('USB mode write was not acknowledged')
        elif platform=='ios':
            parent='Library'; local=base/'Library'
            for component in ('Application Support','usb','mode.json'):
                local=local/component
                entries=[e for e in _ios_files(device,application,parent) if e.get('name')==component]
                if entries and (len(entries)!=1 or entries[0].get('resources',{}).get('isSymbolicLink') is not False):
                    raise ValueError('Unsafe iOS USB mode destination')
                if not entries or component=='mode.json':
                    _ios_usb_copy(device,application,local,parent+'/'+component); break
                parent+='/'+component
        elif platform=='harmony':
            harmony_send(harmony_device(device,application),application,directory,'',root=HARMONY_USB_PARENT)
        else: raise ValueError('Unsupported USB platform')
    if usb_read(platform,device,application,'mode.json')!=raw: raise ValueError('USB mode read-back failed')


def usb_stage(platform,device,application,record,receipt):
    from . import usb
    safe_identifier(device); safe_identifier(application)
    value=usb.verify_receipt(receipt,platform,record['gameId'])
    relative=f'games/{record["gameId"]}'
    incoming=f'incoming/{value["revision"]}-{record["archiveSha256"]}.zip'
    with tempfile.TemporaryDirectory(prefix='hjgame-usb-stage-') as temporary:
        base=Path(temporary); usb_root=(base/'Library'/'Application Support'/'usb') if platform=='ios' else base/'usb'; folder=usb_root/relative
        package=folder/incoming; package.parent.mkdir(parents=True)
        shutil.copyfile(record['package'],package)
        marker=base/'pending.json'; marker.write_bytes(receipt)
        if package.stat().st_size!=record['archiveSize'] or hashlib.sha256(package.read_bytes()).hexdigest()!=record['archiveSha256']:
            raise ValueError('USB package changed before transfer')
        if platform=='android':
            payload=io.BytesIO()
            with tarfile.open(fileobj=payload,mode='w') as archive:
                archive.add(package,arcname='package.zip',recursive=False)
                archive.add(marker,arcname='pending.json',recursive=False)
            target='files/hjgame-runtime/usb/'+relative
            transfer=target+'/.transfer-'+uuid.uuid4().hex
            checks='; '.join('test ! -L '+shlex.quote('/'.join(target.split('/')[:i])) for i in range(2,len(target.split('/'))+1))
            checksum=record['archiveSha256']+'  package.zip\n'+hashlib.sha256(receipt).hexdigest()+'  pending.json\n'
            script=('set -eu; umask 077; '+checks+'; mkdir -p '+target+'/incoming; test ! -L '+target+'/incoming; mkdir '+transfer+'; '
                    'tar -xf - -C '+transfer+'; (cd '+transfer+'; printf %s '+shlex.quote(checksum)+' | sha256sum -c -); '
                    'mv '+transfer+'/package.zip '+target+'/'+incoming+'; mv '+transfer+'/pending.json '+target+'/pending.json; rmdir '+transfer+'; printf HJGAME_USB_PENDING_V2')
            result=subprocess.run(['adb','-s',device,'shell','-T','run-as',application,'sh','-c',shlex.quote(script)],input=payload.getvalue(),check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            if not result.stdout.endswith(b'HJGAME_USB_PENDING_V2'): raise ValueError('USB transfer was not acknowledged')
        elif platform=='ios':
            # Copy a new subtree at its first missing component; never replace
            # the game directory containing an existing accepted game.zip.
            parent='Library'; local=base/'Library'
            copied=False
            for component in ['Application Support','usb','games',record['gameId'],'incoming']:
                local=local/component
                entries=[e for e in _ios_files(device,application,parent) if e.get('name')==component]
                if not entries:
                    _ios_usb_copy(device,application,local,parent+'/'+component); copied=True; break
                if len(entries)!=1 or entries[0].get('resources',{}).get('isSymbolicLink') is not False: raise ValueError('Unsafe USB destination')
                parent+='/'+component
            if not copied: _ios_usb_copy(device,application,package,'Library/Application Support/usb/'+relative+'/'+incoming)
            readback=base/'readback.zip'
            subprocess.run(['xcrun','devicectl','device','copy','from','--device',device,'--domain-type','appDataContainer',
                            '--domain-identifier',application,'--source','Library/Application Support/usb/'+relative+'/'+incoming,'--destination',str(readback),'--timeout','30'],
                           check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            if readback.stat().st_size!=record['archiveSize'] or hashlib.sha256(readback.read_bytes()).hexdigest()!=record['archiveSha256']:
                raise ValueError('USB read-back integrity failure; accepted game.zip was not changed')
            _ios_usb_copy(device,application,marker,'Library/Application Support/usb/'+relative+'/pending.json')
        elif platform=='harmony':
            prefix=harmony_device(device,application)
            harmony_send(prefix,application,base/'usb','',root=HARMONY_USB_PARENT)
            readback=base/'readback.zip'
            harmony_receive(prefix,application,'usb/'+relative+'/'+incoming,readback,root=HARMONY_USB_PARENT)
            if readback.stat().st_size!=record['archiveSize'] or hashlib.sha256(readback.read_bytes()).hexdigest()!=record['archiveSha256']:
                raise ValueError('USB read-back integrity failure; accepted game.zip was not changed')
            harmony_send(prefix,application,marker,'usb/'+relative+'/pending.json',root=HARMONY_USB_PARENT)
            # Discovery is separate from selection and can never authorize a package.
            games=sorted(set(usb_games(platform,device,application)+[record['gameId']]))
            index=base/'games.json'; index.write_text(json.dumps(games,separators=(',',':')))
            harmony_send(prefix,application,index,'usb/games.json',root=HARMONY_USB_PARENT)
        else: raise ValueError('Unsupported USB platform')
        if usb_read(platform,device,application,relative+'/pending.json')!=receipt:
            raise ValueError('USB pending receipt read-back failed')
