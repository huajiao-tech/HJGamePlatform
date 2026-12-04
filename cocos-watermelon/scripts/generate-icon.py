#!/usr/bin/env python3
"""Rasterize the original mathematical watermelon app icon. No external dependencies."""
from pathlib import Path
import math
import struct
import zlib

output = Path(__file__).resolve().parents[1] / 'native/engine/android/res'

def pixel(x, y):
    color = (255, 245, 222)
    if x*x + y*y < .69:
        color = (67, 131, 98)
    if x*x + (y+.035)**2 < .62:
        color = (109, 175, 124)
        if abs((x + .045*math.sin(y*7) + .34) % .34 - .17) < .033:
            color = (74, 143, 97)
    if ((x+.29)/.14)**2 + ((y+.36)/.075)**2 < 1:
        color = (160, 206, 164)
    for eye_x in [-.21, .21]:
        if (x-eye_x)**2 + (y-.015)**2 < .003:
            color = (53, 64, 47)
    if .09 < math.hypot(x, y-.10) < .12 and y > .13 and abs(x) < .11:
        color = (53, 64, 47)
    return color

def png(size):
    rows = bytearray()
    for row in range(size):
        rows.append(0)
        for col in range(size):
            samples = [pixel((col+(sx+.5)/3)/size*2-1, (row+(sy+.5)/3)/size*2-1) for sy in range(3) for sx in range(3)]
            rows.extend(sum(sample[c] for sample in samples)//9 for c in range(3))
    def chunk(kind, data):
        return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(bytes(rows),9))+chunk(b'IEND',b'')

for density, size in [('mdpi',48),('hdpi',72),('xhdpi',96),('xxhdpi',144),('xxxhdpi',192)]:
    target = output/f'mipmap-{density}/ic_launcher.png'
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_bytes(png(size))
    print(target)
