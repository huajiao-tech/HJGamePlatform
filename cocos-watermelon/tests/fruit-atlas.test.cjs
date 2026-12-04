const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { decodeRGBA8, packFruitAtlas } = require('../scripts/export-fruit-atlas.cjs');
const folder = path.join(__dirname, '../assets/resources/appearance/garden');

test('generated fruit atlas preserves every original RGBA pixel and transparent gutter', async () => {
  const sources = Array.from({ length: 11 }, (_, level) => fs.readFileSync(path.join(folder, `fruit-${level}.png`)));
  const packed = packFruitAtlas(sources), file = fs.readFileSync(path.join(folder, 'fruits-atlas.png'));
  assert.deepEqual(file, packed.png, 'checked-in atlas must be reproducible from the original fruit PNGs');
  const atlas = decodeRGBA8(file), occupied = new Uint8Array(atlas.width * atlas.height);
  const image = await loadImage(file), canvas = createCanvas(atlas.width, atlas.height), context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  for (let level = 0; level < sources.length; level++) {
    const source = decodeRGBA8(sources[level]), [x, y, width, height] = packed.rects[level];
    for (let row = 0; row < height; row++) {
      const at = (y + row) * atlas.width + x;
      assert.deepEqual(atlas.pixels.subarray(at * 4, (at + width) * 4), source.pixels.subarray(row * width * 4, (row + 1) * width * 4));
      for (let column = 0; column < width; column++) { assert.equal(occupied[at + column], 0); occupied[at + column] = 1; }
    }
    // Independent PNG decoding/color conversion verifies the packer, including color metadata.
    const original = createCanvas(width, height), drawing = original.getContext('2d');
    drawing.drawImage(await loadImage(sources[level]), 0, 0);
    assert.deepEqual(context.getImageData(x, y, width, height).data, drawing.getImageData(0, 0, width, height).data);
  }
  for (let pixel = 0; pixel < occupied.length; pixel++) if (!occupied[pixel])
    assert.equal(atlas.pixels.readUInt32BE(pixel * 4), 0, 'gutters and unused cell must remain transparent black');
});
