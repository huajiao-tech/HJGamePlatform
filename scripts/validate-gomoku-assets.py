#!/usr/bin/env python3
"""Verify the checked-in Gomoku artwork and sound inventory using the standard library."""

import hashlib
import json
from pathlib import Path
import re
import struct
import wave


ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / 'config/gomoku'
SOURCE = 'scripts/generate-gomoku-assets.py'


def read_asset(bundle, path, sha256):
    if path.is_symlink() or not path.resolve().is_relative_to(bundle.resolve()):
        raise ValueError(f'Asset symlink/escape: {path}')
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError(f'Asset hash mismatch: {path}')
    if not Path(str(path) + '.meta').is_file():
        raise ValueError(f'Missing Cocos metadata: {path}')
    return data


def validate(bundle):
    bundle = Path(bundle)
    resources = bundle / 'resources'
    data = json.loads((resources / 'asset-provenance.json').read_text())
    if data.get('schema') != 1 or data.get('packs') != ['gomoku-original']:
        raise ValueError('Invalid original asset inventory')
    layout = {key: (width, height) for key, width, height in json.loads((CONFIG / 'sprite-layout.json').read_text())}
    policy = json.loads((CONFIG / 'audio-assets.json').read_text())
    cue_ids = {f'SFX{i:03d}' for i in range(1, 11)}
    if policy.get('schema') != 1 or len(policy.get('files', [])) != 10 or {i['key'] for i in policy['files']} != cue_ids:
        raise ValueError('Invalid synthesized sound inventory')
    sound_policy = {item['key']: item for item in policy['files']}
    images, sounds = {}, {}
    for item in data['files']:
        key, relative = item['key'], item['path']
        if key in images or key in sounds or item.get('source') != SOURCE:
            raise ValueError(f'Duplicate key or non-local source: {key}')
        if key in layout:
            expected = 'images/' + key.replace(':', '-')
            width, height = layout[key]
            if (item['width'], item['height']) != (width, height) or relative != expected or item.get('origin') != 'original-procedural-art':
                raise ValueError(f'Invalid sprite entry: {key}')
            path = resources / f'{relative}.png'
            raw = read_asset(bundle, path, item['sha256'])
            if raw[:8] != b'\x89PNG\r\n\x1a\n' or raw[12:16] != b'IHDR' or struct.unpack('>II', raw[16:24]) != (width, height):
                raise ValueError(f'PNG dimension/header mismatch: {key}')
            images[key] = path
        elif key in sound_policy:
            if relative != f'sound/{key}' or item.get('origin') != 'original-synthesis' or item != sound_policy[key]:
                raise ValueError(f'Invalid sound entry: {key}')
            path = resources / f'{relative}.wav'
            read_asset(bundle, path, item['sha256'])
            read_asset(bundle, bundle / f'{relative}.wav', item['sha256'])
            with wave.open(str(path), 'rb') as audio:
                if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, item['sampleRate']):
                    raise ValueError(f'Invalid PCM format: {key}')
                if audio.getnframes() <= 0 or audio.getnframes() / audio.getframerate() != item['durationSeconds']:
                    raise ValueError(f'Invalid sound duration: {key}')
            sounds[key] = path
        else:
            raise ValueError(f'Unlisted asset key: {key}')
    if images.keys() != layout.keys() or sounds.keys() != cue_ids:
        raise ValueError('Missing sprite or sound entries')
    if set((resources / 'images').glob('*.png')) != set(images.values()):
        raise ValueError('Unlisted production sprites')
    if (set((resources / 'sound').glob('*.wav')) != set(sounds.values()) or
            {path.name for path in (bundle / 'sound').glob('*.wav')} != {path.name for path in sounds.values()}):
        raise ValueError('Unlisted Web or Native sounds')
    if images['UI025:trophy'].read_bytes() != images['PG013:trophy'].read_bytes():
        raise ValueError('Lobby and growth share one award emblem')
    scripts = '\n'.join(path.read_text() for path in (bundle / 'scripts').glob('*.ts'))
    used = set(re.findall(r"['\"]((?:UI|LB|PG)\d{3}:[a-z0-9-]+)['\"]", scripts))
    used |= {f'UI030:button-{tone}-{state}' for tone in ('green', 'gold', 'blue') for state in ('normal', 'pressed', 'disabled')}
    if used - images.keys():
        raise ValueError('UI references missing sprites: ' + ', '.join(sorted(used - images.keys())))

    animations = data.get('animations', [])
    if len(animations) != 1 or {k: animations[0].get(k) for k in ('key', 'path', 'source')} != {
            'key': 'gomoku.lobby-title', 'path': 'animations/lobby-title', 'source': 'config/gomoku/lobby-title.animation.json'}:
        raise ValueError('Missing or invalid title animation inventory')
    animation_bytes = read_asset(bundle, resources / 'animations/lobby-title.json', animations[0]['sha256'])
    if animation_bytes != (CONFIG / 'lobby-title.animation.json').read_bytes():
        raise ValueError('Title animation differs from source')
    clip = json.loads(animation_bytes)
    if clip.get('schema') != 1 or clip.get('id') != 'gomoku.lobby-title' or clip.get('loop') is not True or not 0 < clip.get('duration', 0) <= 10:
        raise ValueError('Invalid title animation resource')
    if {item['key'] for item in clip.get('sprites', [])} - images.keys():
        raise ValueError('Title animation missing sprites')
    for name in ['root', 'stone']:
        track = clip.get(name, [])
        if (len(track) < 2 or track[0]['time'] != 0 or track[-1]['time'] != clip['duration'] or
                any(right['time'] <= left['time'] for left, right in zip(track, track[1:])) or
                any(track[0][field] != track[-1][field] for field in ['x', 'y', 'scale', 'angle', 'strength'])):
            raise ValueError('Invalid or seamed title animation track')
    return len(images), len(sounds)


if __name__ == '__main__':
    images, sounds = validate(ROOT / 'games/gomoku/assets')
    print(f'Gomoku assets verified: {images} original PNGs, {sounds} identical Native/Web WAVs, all UI bindings present.')
