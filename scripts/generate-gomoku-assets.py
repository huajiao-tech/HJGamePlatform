#!/usr/bin/env python3
"""Generate the original Gomoku board artwork and synthesized game cues."""

import hashlib
import io
import json
import math
from pathlib import Path
import struct
import wave

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / 'config/gomoku'
ASSETS = ROOT / 'games/gomoku/assets'
SOURCE = 'scripts/generate-gomoku-assets.py'
INK = '#173532'
DEEP = '#21433e'
PAPER = '#fff1ca'
JADE = '#83d1a5'
GOLD = '#f5c361'
BLUE = '#397579'
RED = '#b95354'

# Hand-drawn stroke paths for the short, fixed labels in these sprites.
GLYPHS = {
    '五': '2,2 10,2;5,2 4,10;3,5 8,5 8,10;1,10 11,10',
    '子': '2,2 10,2 6,5 6,11 4,10;1,6 11,6',
    '棋': '3,1 3,11;1,4 5,4;3,5 1,8;3,6 5,8;6,3 11,3;7,1 7,8;10,1 10,8;7,5 10,5;7,7 10,7;6,8 11,8;7,9 6,11;10,9 11,11',
    '个': '6,1 1,6;6,1 11,6;6,4 6,11',
    '连': '5,3 11,3;7,1 5,6 10,6;8,4 8,9;5,8 11,8;1,2 3,4;1,6 3,6 3,9 5,11 11,11;3,9 1,11',
    '成': '2,4 11,4;2,4 2,8 1,11;2,6 5,6 5,9 3,9;7,1 8,6 9,9 11,11 11,9;10,6 8,9 6,11;9,1 11,2',
    '一': '1,6 11,6',
    '线': '3,1 1,5 4,5;4,3 1,8 4,7;1,10 4,9;5,4 11,3;5,7 11,6;7,1 7,6 8,9 10,11 11,9;10,7 5,11;9,1 11,2',
    '我': '2,3 6,1;4,3 4,11 2,10;1,5 11,5;1,8 6,7;7,1 8,7 10,11 11,9;10,6 6,11;9,1 11,3',
    '方': '5,1 7,2;1,4 11,4;6,4 5,8 2,11;6,6 10,6 9,11 7,10',
    '回': '1,1 11,1 11,11 1,11 1,1;4,4 8,4 8,8 4,8 4,4',
    '合': '6,1 1,5;6,1 11,5;4,5 8,5;3,7 9,7 9,11 3,11 3,7',
    '对': '1,3 5,3 4,7 1,10;1,5 5,9;6,4 11,4;9,1 9,11 7,10;6,6 7,8',
    '操': '3,1 3,11 1,10;1,4 5,4;1,8 5,6;7,2 10,2 10,4 7,4 7,2;6,5 8,5 8,7 6,7 6,5;9,5 11,5 11,7 9,7 9,5;6,9 11,9;8,8 8,11;8,9 6,11;8,9 11,11',
    '作': '4,1 1,6;3,4 3,11;7,1 5,5;6,3 11,3;7,3 7,11;7,6 11,6;7,8 11,8',
    '中': '1,3 11,3 11,8 1,8 1,3;6,1 6,11',
    '胜': '1,11 2,8 2,1 5,1 5,11 4,10;2,4 5,4;2,7 5,7;7,2 6,5;7,4 11,4;9,1 9,11;7,7 11,7;6,11 12,11',
    '利': '1,3 6,1;3,3 3,11;1,5 6,5;3,5 1,9;3,6 6,8;8,3 8,8;11,1 11,11 9,10',
    '失': '4,1 2,5;3,3 10,3;1,6 11,6;6,1 6,6 4,9 1,11;6,6 8,9 11,11',
    '败': '1,8 1,2 5,2 5,8;3,4 3,8 1,11;4,8 6,11;8,1 6,5;7,4 11,4;10,4 9,8 6,11;7,5 9,9 11,11',
    '平': '1,2 11,2;3,4 4,6;9,4 8,6;1,7 11,7;6,2 6,11',
    '局': '1,11 2,8 2,1 10,1 10,4 2,4;3,6 11,6 11,11 9,11;4,7 8,7 8,10 4,10 4,7',
    'V': '1,2 6,10 11,2',
    'S': '10,2 3,2 1,4 3,6 9,6 11,8 9,10 2,10',
    'M': '1,10 1,2 6,7 11,2 11,10',
    'P': '2,10 2,2 9,2 11,4 9,6 2,6',
    '?': '2,4 4,2 8,2 10,4 9,6 6,8;6,10 6,11',
    '!': '6,2 6,7;6,10 6,11',
}


class Canvas:
    def __init__(self, width, height):
        self.width, self.height = width, height
        self.scale = math.ceil(384 / min(width, height))
        self.image = Image.new('RGBA', (width * self.scale, height * self.scale))
        self.draw = ImageDraw.Draw(self.image)

    def point(self, x, y):
        return round(x * self.width * self.scale / 100), round(y * self.height * self.scale / 100)

    def pen(self, size):
        return max(1, round(size * min(self.width, self.height) * self.scale / 100))

    def box(self, bounds, color, edge=None, radius=0, stroke=1):
        x, y, r, b = bounds
        self.draw.rounded_rectangle((*self.point(x, y), *self.point(r, b)),
                                    self.pen(radius) if radius else 0, color, edge, self.pen(stroke))

    def poly(self, points, color):
        self.draw.polygon([self.point(x, y) for x, y in points], fill=color)

    def line(self, points, color, width=2):
        self.draw.line([self.point(x, y) for x, y in points], fill=color, width=self.pen(width), joint='curve')

    def disc(self, x, y, radius, color, outline=None, stroke=2):
        xr = radius * min(1, self.height / self.width)
        yr = radius * min(1, self.width / self.height)
        self.draw.ellipse((*self.point(x - xr, y - yr), *self.point(x + xr, y + yr)),
                          color, outline, self.pen(stroke))

    def star(self, x, y, radius, color):
        xr = radius * min(1, self.height / self.width)
        yr = radius * min(1, self.width / self.height)
        points = [(x + xr * scale * math.cos(i * math.pi / 4), y + yr * scale * math.sin(i * math.pi / 4))
                  for i, scale in enumerate([1, .32] * 4)]
        self.poly(points, color)

    def sign(self, text, x, y, width, height, color=PAPER):
        char_width = width / len(text)
        for index, character in enumerate(text):
            origin = x - width / 2 + index * char_width
            for stroke in GLYPHS[character].split(';'):
                points = [tuple(map(int, pos.split(','))) for pos in stroke.split()]
                self.line([(origin + sx * char_width / 12, y + (sy - 6) * height / 12)
                           for sx, sy in points], color, max(1.5, min(3.4, height / 12)))

    def save(self, path):
        self.image.resize((self.width, self.height), Image.Resampling.LANCZOS).save(path, optimize=True)


def board(canvas):
    canvas.box((0, 0, 100, 100), PAPER, radius=2)
    canvas.box((1, 1, 99, 99), '#dfbb7e', '#926840', 1, .5)
    for row in range(2, 99, 3):
        canvas.line([(1, row), (99, row)], '#e4c68d', .3)
    as_percent = 100 / 1204
    for index in range(15):
        offset = index * 1131 / 14
        x, y = (36 + offset) * as_percent, (37 + offset) * as_percent
        pen = .42 if index in (0, 14) else .25
        canvas.line([(x, 37 * as_percent), (x, 1168 * as_percent)], INK, pen)
        canvas.line([(36 * as_percent, y), (1167 * as_percent, y)], INK, pen)
    for col, row in [(3, 3), (11, 3), (7, 7), (3, 11), (11, 11)]:
        canvas.disc((36 + col * 1131 / 14) * as_percent,
                    (37 + row * 1131 / 14) * as_percent, .65, INK)


def backdrop(canvas, opening):
    top, bottom = ((28, 70, 67), (53, 39, 48)) if opening else ((33, 73, 66), (13, 29, 30))
    for y in range(100):
        color = tuple(round(a + (b - a) * y / 100) for a, b in zip(top, bottom))
        canvas.box((0, y, 100, y + 1), color)
    for y in range(6, 101, 10):
        for x in range(8, 101, 12):
            canvas.disc(x + (y // 10 % 2) * 3, y, .31, '#52766c')
    for center_x, center_y in [(4, 15), (100, 68), (19, 97)]:
        for radius in (12, 17, 23, 31):
            canvas.disc(center_x, center_y, radius, None, '#31534f', .35)


def stone(canvas, white):
    canvas.disc(50, 53, 45, '#a48259' if white else '#101d21')
    canvas.disc(50, 47, 43, '#fff3d7' if white else '#243b43', '#d2b48e' if white else '#39535a', 2)
    canvas.disc(43, 40, 29, '#fff8e9' if white else '#2a424a')
    canvas.disc(39, 37, 13, '#fffdf6' if white else '#334d54')


def emblem(canvas, name, color):
    canvas.disc(50, 50, 46, INK, color, 3)
    if 'check' in name or 'victory' in name:
        canvas.line([(29, 52), (44, 67), (72, 36)], color, 7)
    elif 'kick' in name or 'removed' in name or 'defeat' in name:
        canvas.line([(34, 34), (66, 66)], color, 7)
        canvas.line([(34, 66), (66, 34)], color, 7)
    elif 'captain' in name:
        canvas.poly([(36, 29), (72, 40), (37, 56)], color)
        canvas.line([(35, 27), (35, 73)], PAPER, 5)
    elif 'pending' in name:
        canvas.line([(50, 31), (50, 50), (65, 58)], color, 6)
    elif 'retry' in name:
        canvas.line([(68, 32), (43, 30), (30, 46), (33, 63), (49, 70), (65, 66)], color, 6)
        canvas.poly([(69, 27), (70, 48), (49, 37)], color)
    else:
        canvas.star(50, 50, 27, color)


def banner(canvas, name):
    color = RED if 'red' in name else BLUE if 'blue' in name else JADE
    canvas.box((1, 5, 99, 95), INK, color, 16, 2)
    canvas.box((3, 17, 97, 84), DEEP, radius=13)
    for x in (4, 96):
        canvas.disc(x, 50, 5, color)


def button(canvas, name):
    color = GOLD if 'gold' in name or 'cancel' in name else '#6ca9b9' if 'blue' in name else JADE
    if name.endswith('disabled'):
        color = '#748481'
    top = 14 if name.endswith('pressed') else 5
    canvas.box((1, top + 5, 99, 98), INK, radius=20)
    canvas.box((1, top, 99, 90), color, '#d9e8ca', 20, 2)
    canvas.line([(10, top + 8), (90, top + 8)], '#f3edd2', 1.8)


def illustrated_label(canvas, name):
    captions = {
        'rule-caption': ('五个棋子连成一线', 64, 63, JADE),
        'turn-local': ('我方回合', 29, 58, JADE),
        'turn-opponent': ('对方回合', 29, 58, '#a1d3e4'),
        'opponent-operating': ('对方操作中', 36, 58, GOLD),
        'title': ('五子棋', 57, 39, JADE),
        'victory': ('胜利', 49, 45, GOLD),
        'defeat': ('失败', 50, 33, '#e49fa8'),
        'draw-proposed': ('平局', 58, 37, JADE),
        'vs': ('VS', 65, 62, GOLD),
        'vs-lobby': ('VS', 23, 45, JADE),
        'mvp': ('MVP', 23, 30, GOLD),
        'daily-cap-label': ('!', 13, 66, GOLD),
    }
    text, width, height, accent = captions[name]
    if name in ('rule-caption', 'turn-local', 'turn-opponent', 'opponent-operating'):
        canvas.box((4, 10, 96, 90), INK, accent, 28, 2)
    elif name == 'mvp':
        canvas.box((4, 17, 96, 85), INK, GOLD, 17, 2.5)
        canvas.sign(text, 25, 49, width, height, accent)
        canvas.line([(45, 36), (88, 36)], '#826948', 1)
        return
    elif name == 'vs-lobby':
        canvas.line([(23, 50), (33, 50)], accent, 2)
        canvas.line([(67, 50), (77, 50)], accent, 2)
    else:
        canvas.poly([(12, 44), (26, 24), (74, 24), (88, 44), (88, 56),
                     (74, 76), (26, 76), (12, 56)], INK)
        canvas.line([(26, 28), (39, 28), (43, 24), (57, 24), (61, 28), (74, 28)], accent, 2)
        canvas.line([(26, 73), (74, 73)], accent, 1)
        canvas.star(12, 50, 4, accent)
        canvas.star(88, 50, 4, accent)
    canvas.sign(text, 50, 50, width, height, PAPER)


def sprite(key, width, height):
    canvas = Canvas(width, height)
    name = key.split(':', 1)[1]
    if name == 'board-complete':
        board(canvas)
    elif name in ('stone-black', 'stone-white', 'side-black', 'side-white'):
        stone(canvas, name.endswith('white'))
    elif name in ('game-background', 'intro-background', 'phone-grid-background'):
        backdrop(canvas, name == 'intro-background')
    elif name.startswith(('button-', 'confirm-', 'cancel-')):
        button(canvas, name)
    elif name.startswith(('hud-', 'result-')) or name.endswith('-panel') or name == 'dialog-panel-reference':
        banner(canvas, name)
    elif name.startswith('last-on-'):
        canvas.disc(50, 50, 13, GOLD if name.endswith('black') else RED)
    elif name in ('selection', 'win-ring', 'timer-ring', 'avatar-ring', 'mvp-halo', 'rank-up-halo'):
        color = GOLD if name in ('avatar-ring', 'mvp-halo') else JADE
        canvas.disc(50, 50, 43, None, color, 4)
        canvas.disc(50, 50, 36, None, color, 1)
    elif name in ('settings', 'settings-reference'):
        canvas.disc(50, 50, 23, None, PAPER, 9)
        for index in range(6):
            theta = index * math.pi / 3
            canvas.line([(50 + n * math.cos(theta), 50 + n * math.sin(theta)) for n in (25, 38)], PAPER, 9)
    elif name in ('question-reference', 'notice-reference'):
        canvas.sign('?' if name.startswith('question') else '!', 50, 50, 66, 77)
    elif name == 'trophy':
        canvas.poly([(50, 4), (86, 26), (86, 63), (50, 92), (14, 63), (14, 26)], '#ae713a')
        canvas.poly([(50, 10), (81, 29), (81, 60), (50, 83), (19, 60), (19, 29)], GOLD)
        canvas.disc(42, 41, 13, INK)
        canvas.disc(58, 54, 13, PAPER, INK)
    elif name == 'crown-win':
        canvas.poly([(13, 36), (36, 55), (50, 22), (65, 55), (87, 36), (78, 75), (22, 75)], GOLD)
        canvas.line([(23, 81), (77, 81)], PAPER, 5)
    elif name == 'robot':
        canvas.box((13, 27, 87, 82), INK, JADE, 17, 3)
        canvas.line([(50, 11), (50, 28)], JADE, 4)
        for x, y in [(50, 11), (34, 49), (66, 49)]:
            canvas.disc(x, y, 6, JADE)
        canvas.line([(35, 66), (65, 66)], PAPER, 3)
    elif name.startswith('confetti-') or name.endswith('sparkle') or name.startswith('star-'):
        if name.startswith('star-progress'):
            canvas.box((1, 4, 99, 96), JADE if name.endswith('fill') else INK, JADE, 38, 3)
        else:
            color = '#a7dcec' if name.endswith('cyan') else '#e7a6a7' if name.endswith('pink') else GOLD
            canvas.star(50, 50, 42, DEEP if name.endswith('empty') else color)
    elif name == 'three-star-slots':
        for x in (21, 50, 79):
            canvas.star(x, 50, 39, GOLD)
    elif name.startswith(('kick-', 'removed-', 'captain-', 'ready-', 'settlement-', 'sync-')) or name == 'rank-emblem':
        emblem(canvas, name, RED if name.startswith('kick-') else JADE)
    else:
        illustrated_label(canvas, name)
    return canvas


# Pitch, start, duration and peak level of each independently composed note.
CUES = {
    'SFX001': ('interface', [(690, 0, .075, .28), (930, .035, .10, .12)]),
    'SFX002': ('stone commit', [(185, 0, .16, .43), (720, 0, .04, .16)]),
    'SFX003': ('intro', [(220, 0, .35, .20), (330, .10, .36, .19), (495, .21, .50, .25)]),
    'SFX004': ('last countdown seconds', [(1030, 0, .083, .30)]),
    'SFX005': ('five connected', [(400, 0, .26, .22), (535, .11, .36, .22), (675, .21, .48, .26)]),
    'SFX006': ('MVP phase', [(261, 0, .9, .13), (392, .14, 1.02, .14), (523, .36, 1.25, .20), (659, .57, 1.55, .18)]),
    'SFX007': ('local defeat result', [(440, 0, .3, .20), (329, .13, .46, .18), (246, .31, .78, .20)]),
    'SFX008': ('local victory result', [(392, 0, .30, .21), (494, .12, .35, .24), (659, .27, .74, .25)]),
    'SFX009': ('draw result', [(350, 0, .56, .20), (523, .18, .64, .18), (350, .45, .62, .14)]),
    'SFX010': ('selection', [(810, 0, .06, .14)]),
}


def render_sound(notes):
    sample_rate = 44100
    frames = round(max(start + duration for _, start, duration, _ in notes) * sample_rate)
    samples = [0.0] * frames
    for hz, start, duration, level in notes:
        offset = round(start * sample_rate)
        for index in range(min(frames - offset, round(duration * sample_rate))):
            t = index / sample_rate
            envelope = min(1.0, t / .006) * (1 - t / duration) ** 2
            angle = math.tau * hz * t
            samples[offset + index] += level * envelope * (.78 * math.sin(angle) + .22 * math.sin(2 * angle))
    data = io.BytesIO()
    with wave.open(data, 'wb') as output:
        output.setparams((1, 2, sample_rate, 0, 'NONE', 'not compressed'))
        output.writeframes(struct.pack(f'<{frames}h', *(round(sample * 32767) for sample in samples)))
    return data.getvalue(), sample_rate, frames


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    resources = ASSETS / 'resources'
    files = []
    for key, width, height in json.loads((CONFIG / 'sprite-layout.json').read_text()):
        prefix, name = key.split(':', 1)
        relative = f'images/{prefix}-{name}'
        path = resources / f'{relative}.png'
        sprite(key, width, height).save(path)
        files.append(dict(key=key, path=relative, width=width, height=height, source=SOURCE,
                          origin='original-procedural-art', sha256=digest(path)))

    sounds = []
    for key, (trigger, notes) in CUES.items():
        data, sample_rate, frames = render_sound(notes)
        for directory in [resources / 'sound', ASSETS / 'sound']:
            (directory / f'{key}.wav').write_bytes(data)
        sounds.append(dict(key=key, path=f'sound/{key}', source=SOURCE, origin='original-synthesis',
                           trigger=trigger, sampleRate=sample_rate, channels=1,
                           durationSeconds=frames / sample_rate, sha256=hashlib.sha256(data).hexdigest()))
    write_json(CONFIG / 'audio-assets.json', dict(schema=1, files=sounds))
    clip = CONFIG / 'lobby-title.animation.json'
    (resources / 'animations/lobby-title.json').write_bytes(clip.read_bytes())
    write_json(resources / 'asset-provenance.json', dict(schema=1, packs=['gomoku-original'], files=files + sounds,
               animations=[dict(key='gomoku.lobby-title', path='animations/lobby-title',
                                source=str(clip.relative_to(ROOT)), sha256=digest(clip))]))
    print(f'Generated {len(files)} original Gomoku sprites and {len(sounds)} synthesized cues')


if __name__ == '__main__':
    main()
