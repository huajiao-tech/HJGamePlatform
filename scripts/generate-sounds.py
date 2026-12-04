#!/usr/bin/env python3
"""Synthesize the billiards sound bank and verify the SDK and Cocos copies."""
import argparse
import hashlib
import json
import math
import random
import shutil
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'assets/audio'
COCOS = ROOT / 'game/assets/resources/audio'
RATE = 48000
SOURCE = 'Original procedural synthesis in scripts/generate-sounds.py'
BACKGROUND_DURATION = 16.0

# duration, seed, (offset, duration, dominant frequency, noise mix, decay, gain)
IMPACTS = {
    'cue': (.14, 11, ((0, .14, 880, .35, 46, 1),)),
    'cue_strong': (.21, 12, ((0, .18, 730, .5, 33, 1), (.013, .197, 178, .28, 30, .4))),
    'ball': (.11, 13, ((0, .11, 1620, .14, 60, 1),)),
    'rail': (.22, 14, ((0, .22, 268, .31, 25, 1),)),
    'pocket': (.37, 15, ((0, .18, 231, .65, 32, 1), (.052, .16, 156, .48, 23, .72),
                       (.135, .235, 98, .54, 24, .42))),
    'aim_wheel_short': (.07, 16, ((0, .07, 1446, .25, 65, 1),)),
    'aim_wheel_long': (.12, 17, ((0, .066, 1350, .27, 60, 1), (.047, .073, 1170, .26, 60, .55))),
    'rack': (.41, 18, ((0, .16, 590, .62, 32, 1), (.085, .16, 390, .56, 32, .6),
                     (.155, .255, 540, .46, 25, .43))),
}

# duration, (offset, length, MIDI note, gain)
CHIMES = {
    'button': (.10, ((0, .10, 79, 1),)),
    'button_confirm': (.24, ((0, .15, 72, .8), (.09, .15, 79, 1))),
    'click_target_ball': (.18, ((0, .125, 76, 1), (.054, .126, 83, .58))),
    'you_are_turn': (.42, ((0, .21, 74, .9), (.155, .265, 81, 1))),
    'combo': (.58, ((0, .19, 69, .78), (.10, .23, 74, .85), (.235, .345, 81, 1))),
    'clock': (.39, ((0, .155, 81, 1), (.20, .19, 81, .85))),
    'win': (1.05, ((0, .24, 72, .8), (.135, .23, 76, .8), (.27, .25, 79, .87),
                   (.45, .60, 84, 1), (.45, .60, 76, .27))),
    'lose': (.82, ((0, .28, 76, 1), (.18, .29, 72, .82), (.39, .43, 67, .7))),
    'amazing': (.94, ((0, .23, 76, .7), (.12, .24, 81, .85), (.23, .28, 86, 1),
                       (.39, .55, 88, .82))),
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def envelope(t, duration, attack, release):
    return min(1, t / attack, (duration - t) / release)


def mix_impact(samples, randomizer, offset, duration, frequency, noise, decay, gain):
    start = round(offset * RATE)
    for i in range(min(round(duration * RATE), len(samples) - start)):
        t = i / RATE
        phase = math.tau * frequency * t
        tone = .76 * math.sin(phase) + .24 * math.sin(2.31 * phase)
        transient = (2 * randomizer.random() - 1) * math.exp(-47 * t)
        value = (1 - noise) * tone + noise * transient
        samples[start + i] += value * envelope(t, duration, .0014, .018) * math.exp(-decay * t) * gain


def mix_note(samples, offset, duration, midi, gain, *, music=False):
    frequency = 440 * 2 ** ((midi - 69) / 12)
    start = round(offset * RATE)
    attack, release, decay = (.016, .12, 2.6) if music else (.004, .06, 7.5)
    for i in range(min(round(duration * RATE), len(samples) - start)):
        t = i / RATE
        phase = math.tau * frequency * t
        tone = math.sin(phase) + .21 * math.sin(phase * 2) + .09 * math.sin(phase * 3)
        samples[start + i] += tone * envelope(t, duration, attack, release) * math.exp(-decay * t) * gain


def pcm(samples, peak):
    gain = 32767 * peak / max(map(abs, samples))
    values = [round(sample * gain) for sample in samples]
    return struct.pack(f'<{len(values)}h', *values), max(map(abs, values)) / 32767


def effect_samples(name):
    if name in IMPACTS:
        duration, seed, hits = IMPACTS[name]
        samples = [0.0] * round(duration * RATE)
        randomizer = random.Random(seed)
        for hit in hits:
            mix_impact(samples, randomizer, *hit)
    else:
        duration, notes = CHIMES[name]
        samples = [0.0] * round(duration * RATE)
        for note in notes:
            mix_note(samples, *note)
    return samples


def background_samples():
    samples = [0.0] * round(BACKGROUND_DURATION * RATE)
    bars = (
        (45, (64, 71, 72, 76)), (41, (65, 69, 76, 72)), (48, (67, 71, 74, 72)),
        (43, (62, 67, 71, 74)), (45, (64, 72, 76, 71)), (41, (60, 67, 69, 76)),
        (38, (65, 69, 74, 72)), (43, (62, 71, 67, 64)),
    )
    for i, (bass, melody) in enumerate(bars):
        start = 2.0 * i
        mix_note(samples, start, .94, bass, .48, music=True)
        mix_note(samples, start + 1, .88, bass + 12, .25, music=True)
        for offset, length, note, gain in zip((.06, .53, 1.05, 1.46), (.58, .51, .59, .52),
                                              melody, (.38, .30, .34, .25)):
            mix_note(samples, start + offset, length, note, gain, music=True)
    return samples


def write_wav(path, frames):
    with wave.open(str(path), 'wb') as audio:
        audio.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        audio.writeframes(frames)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='verify existing assets without an MP3 encoder')
    parser.add_argument('--ffmpeg', default='ffmpeg', help='FFmpeg executable with libmp3lame')
    args = parser.parse_args()
    manifest_path = OUTPUT / 'manifest.json'
    manifest = {'source': SOURCE, 'sounds': {}}
    names = sorted(IMPACTS.keys() | CHIMES.keys())
    if not args.check:
        for folder in (OUTPUT, COCOS):
            folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='billiards-music-') as temporary:
            music = Path(temporary) / 'background.wav'
            mp3 = music.with_suffix('.mp3')
            write_wav(music, pcm(background_samples(), .52)[0])
            subprocess.run([args.ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', str(music),
                            '-codec:a', 'libmp3lame', '-b:a', '96k', '-map_metadata', '-1',
                            '-id3v2_version', '0', str(mp3)], check=True)
            for folder in (OUTPUT, COCOS):
                shutil.copyfile(mp3, folder / 'background.mp3')

    for name in names:
        samples = effect_samples(name)
        frames, peak = pcm(samples, .7)
        path = OUTPUT / f'{name}.wav'
        if not args.check:
            write_wav(path, frames)
            shutil.copyfile(path, COCOS / path.name)
        with wave.open(str(path), 'rb') as audio:
            actual = (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getnframes())
            if actual != (1, 2, RATE, len(samples)) or audio.readframes(len(samples)) != frames:
                raise ValueError(f'Unexpected synthesized effect data: {path}')
        manifest['sounds'][name] = dict(frames=len(samples), sampleRate=RATE, channels=1, peak=peak,
                                        durationSeconds=len(samples) / RATE, sha256=digest(path))

    background = OUTPUT / 'background.mp3'
    if background.stat().st_size == 0:
        raise ValueError('Missing background audio data')
    manifest['background'] = dict(file=background.name, sha256=digest(background), bytes=background.stat().st_size,
                                  durationSeconds=BACKGROUND_DURATION)
    for folder in (OUTPUT, COCOS):
        if {p.name for p in folder.glob('*.wav')} != {f'{name}.wav' for name in names} or {
                p.name for p in folder.glob('*.mp3')} != {'background.mp3'}:
            raise ValueError(f'Unexpected/missing runtime audio: {folder}')
    for asset in (*[f'{name}.wav' for name in names], background.name):
        if digest(OUTPUT / asset) != digest(COCOS / asset):
            raise ValueError(f'Cocos/SDK audio mismatch: {asset}')
        meta = json.loads((COCOS / f'{asset}.meta').read_text())
        if meta.get('importer') != 'audio-clip' or not meta.get('uuid'):
            raise ValueError(f'Invalid Cocos AudioClip metadata: {asset}')
    if args.check:
        if json.loads(manifest_path.read_text()) != manifest:
            raise ValueError('Billiards audio manifest differs from the runtime copies')
    else:
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print(f'{"Verified" if args.check else "Generated"} {len(names)} procedural effects and one original loop')


if __name__ == '__main__':
    main()
