"""Interactive convenience, with explicit targets required in automation."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from . import devices, project, workspace


def connected():
    result = []
    try:
        raw = subprocess.check_output([devices.hdc_executable(), 'list', 'targets'], stderr=subprocess.PIPE, text=True)
        result.extend(('harmony', line.strip()) for line in raw.splitlines() if line.strip() and line.strip() != '[Empty]')
    except (OSError, subprocess.CalledProcessError): pass
    try:
        raw = subprocess.check_output(['adb', 'devices'], stderr=subprocess.PIPE, text=True)
        result.extend(('android', line.split()[0]) for line in raw.splitlines()[1:] if len(line.split()) == 2 and line.split()[1] == 'device')
    except (OSError, subprocess.CalledProcessError): pass
    try:
        with tempfile.TemporaryDirectory(prefix='hjgame-devices-') as temporary:
            output = Path(temporary) / 'devices.json'
            subprocess.run(['xcrun', 'devicectl', 'list', 'devices', '--json-output', str(output)], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            for item in project.strict_json(output.read_bytes()).get('result', {}).get('devices', []):
                if item.get('connectionProperties', {}).get('transportType') == 'wired' and item.get('deviceProperties', {}).get('developerModeStatus') == 'enabled':
                    identity = item.get('hardwareProperties', {}).get('udid')
                    if identity: result.append(('ios', identity))
    except (OSError, subprocess.CalledProcessError): pass
    return sorted(set(result))


def select(explicit, config, app):
    if explicit:
        if ':' not in explicit: raise ValueError('Use android:serial, ios:UDID or harmony:serial')
        platform, device = explicit.split(':', 1)
        if platform not in ('android', 'ios', 'harmony'): raise ValueError('Use Android/iOS/Harmony local development')
        devices.safe_identifier(device)
        return platform, device
    if not sys.stdin.isatty(): raise ValueError('Non-interactive dev requires --device android:serial, ios:UDID or harmony:serial')
    candidates = connected()
    if not candidates: raise ValueError('No trusted, unlocked USB device found')
    saved = Path(config).resolve().parent / '.hjgame/targets.json'
    entries = project.strict_json(saved.read_bytes()) if saved.is_file() and not saved.is_symlink() else {}
    previous = entries.get(app)
    definition = project.load(config)
    if previous and previous.get('runtimeSourceCommit') == definition.get('runtimeSourceCommit') and previous.get('profile') == ('independent' if project.is_independent(definition) else None):
        choice = (previous.get('platform'), previous.get('device'))
        if choice in candidates and input('Reuse ' + ':'.join(choice) + ' for ' + app + '? [y/N] ').lower() == 'y': return choice
    for index, (platform, device) in enumerate(candidates, 1): print(str(index) + '. ' + platform + ':' + device, file=sys.stderr)
    try: index = int(input('Choose ONE device: ')) - 1
    except ValueError: raise ValueError('Choose an explicit device number')
    if not 0 <= index < len(candidates): raise ValueError('Invalid device selection')
    return candidates[index]


def remember(config, app, platform, device):
    saved = Path(config).resolve().parent / '.hjgame/targets.json'
    entries = project.strict_json(saved.read_bytes()) if saved.is_file() and not saved.is_symlink() else {}
    definition = project.load(config)
    entries[app] = {'platform': platform, 'device': device}
    if project.is_independent(definition): entries[app]['profile'] = 'independent'
    else: entries[app]['runtimeSourceCommit'] = definition['runtimeSourceCommit']
    workspace.atomic_json(saved, entries)
