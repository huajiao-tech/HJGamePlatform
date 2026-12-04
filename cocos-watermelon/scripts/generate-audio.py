#!/usr/bin/env python3
"""Original music and effects, synthesized without sampled game recordings."""
import array
import hashlib
import json
import math
from pathlib import Path
import random
import sys
import wave

OUTPUT = Path(__file__).resolve().parents[1] / "assets/resources/audio"
RATE = 22050
TAU = math.tau


def buffer(seconds):
    return array.array("d", [0.0]) * round(RATE * seconds)


def note(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def add(target, at, duration, frequency, gain, noise=0, end_frequency=None, wrap=False, seed=0):
    start, count = round(at * RATE), round(duration * RATE)
    rng = random.Random(seed)
    phase = 0.0
    for i in range(count):
        position = i / max(1, count - 1)
        t = i / RATE
        envelope = min(1, t / .004) * math.exp(-4 * position) * min(1, (1-position) * 18)
        hz = frequency if end_frequency is None else frequency + (end_frequency-frequency) * position
        phase += TAU * hz / RATE
        tone = math.sin(phase) + .22 * math.sin(phase * 2) + .06 * math.sin(phase * 3)
        sample = gain * envelope * ((1-noise)*tone + noise*rng.uniform(-1, 1))
        index = start + i
        if wrap:
            target[index % len(target)] += sample
        elif index < len(target):
            target[index] += sample


def save(name, data, peak=.55):
    maximum = max(abs(value) for value in data) or 1
    pcm = array.array("h", (round(max(-1, min(1, value / maximum * peak)) * 32767) for value in data))
    if sys.byteorder != "little":
        pcm.byteswap()
    path = OUTPUT / (name + ".wav")
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        output.writeframes(pcm.tobytes())
    return {"file": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "sampleRate": RATE, "duration": len(data)/RATE, "peak": peak,
            "rms": math.sqrt(sum(value*value for value in data)/len(data))/maximum*peak}


def music():
    beat = 60/112
    data = buffer(16 * 4 * beat)
    chords = [(48,52,55,59),(45,48,52,55),(41,45,48,52),(43,47,50,55),
              (50,53,57,60),(52,55,59,62),(41,45,48,52),(43,47,50,55)] * 2
    melody = [
        [72,76,79,76,74,72,None,67], [69,72,76,None,74,72,69,None],
        [69,72,77,76,72,69,None,72], [71,74,79,None,77,74,71,None],
        [74,77,81,77,76,74,None,69], [76,79,83,None,81,79,76,None],
        [77,76,72,69,72,76,77,None], [74,71,67,None,71,74,79,None],
        [79,84,83,79,76,79,76,None], [76,81,79,76,72,76,74,None],
        [77,81,84,None,81,77,76,72], [79,83,86,83,79,77,74,None],
        [81,84,86,84,81,77,74,None], [79,83,86,None,83,79,76,None],
        [77,76,72,69,72,76,77,79], [74,71,67,None,71,74,72,None],
    ]
    for bar, chord in enumerate(chords):
        base = bar*4*beat
        for step in range(8):
            add(data, base+step*.5*beat, .34, note(chord[[0,2,1,3,2,3,1,2][step]]+12), .06, wrap=True)
            midi = melody[bar][step]
            if midi is not None:
                add(data, base+step*.5*beat, .43, note(midi), .085, wrap=True)
            add(data, base+step*.5*beat, .035, 3300, .006, noise=.85, wrap=True, seed=bar*8+step)
        for step in (0,2):
            add(data, base+step*beat, .28, note(chord[0]-12), .095, wrap=True)
            add(data, base+step*beat, .11, 100, .025, end_frequency=48, wrap=True)
        for step in (1,3):
            add(data, base+step*beat, .085, 950, .014, noise=.8, wrap=True, seed=bar+step)
    return save("bgm", data, .38)


def effects():
    rows = []
    data=buffer(.075); add(data,0,.075,1150,1,end_frequency=680,noise=.12); rows.append(save("button",data))
    data=buffer(.12); add(data,0,.12,520,1,end_frequency=180); rows.append(save("drop",data))
    data=buffer(.18); add(data,0,.11,740,.65,end_frequency=1260); add(data,.045,.13,1120,.8,end_frequency=1660); rows.append(save("merge",data))
    data=buffer(.24); add(data,0,.14,145,1,end_frequency=65,noise=.25); add(data,.012,.20,460,.3,noise=.45); rows.append(save("hammer",data))
    data=buffer(.4)
    for i in range(8):
        add(data,i*.05,.048,300+(i%3)*180,.6,noise=.65,seed=i)
    rows.append(save("shake",data))
    for name, melody, spacing, duration in [("win",[72,76,79,84,88],.115,.9),("finish",[72,67,76,72],.14,.85)]:
        data=buffer(duration)
        for i,midi in enumerate(melody): add(data,i*spacing,.28,note(midi),.8)
        rows.append(save(name,data))
    return rows


def praise():
    cues = [
        ("cool", [83, 87, 90], .085, .52),
        ("sweet", [76, 84, 88, 84], .09, .61),
        ("delicious", [79, 83, 86, 90, 93], .075, .66),
        ("fantastic", [84, 88, 92, 88, 95], .10, .82),
    ]
    rows = []
    for name, melody, spacing, duration in cues:
        data = buffer(duration)
        for i, midi in enumerate(melody):
            at = .015 + i * spacing
            add(data, at, .26, note(midi), .73)
            add(data, at + .012, .18, note(midi + 12), .12)
        rows.append(save("praise_" + name, data, .54))
    return rows


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    rows = [music(), *effects()]
    praises = praise()
    for name, assets in [("procedural", rows), ("praise", praises)]:
        manifest = OUTPUT.parents[2] / f"docs/audio-{name}-manifest.json"
        manifest.write_text(json.dumps({
            "generator": "scripts/generate-audio.py",
            "source": "original synthesis from notes and envelopes without samples",
            "assets": assets,
        }, ensure_ascii=False, indent=2) + "\n")
    for row in [*rows, *praises]:
        print(json.dumps(row))
