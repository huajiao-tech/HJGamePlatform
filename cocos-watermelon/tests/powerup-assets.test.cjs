const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const orchard = require('../docs/orchard-art-manifest.json');
const praise = require('../docs/audio-praise-manifest.json');

const root = path.resolve(__dirname, '..');
const garden = 'assets/resources/appearance/garden';

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('orchard art and launcher icons match their manifest, keeping the open bin and collider padding', async () => {
  const expectedGarden = [
    'background.png', 'frame.png',
    ...Array.from({ length: 11 }, (_, level) => `fruit-${level}.png`),
  ];
  assert.deepEqual(
    fs.readdirSync(path.join(root, garden)).filter(file => file.endsWith('.png')).sort(),
    [...expectedGarden, 'fruits-atlas.png'].sort()
  );
  assert.deepEqual(
    orchard.assets.filter(item => item.file.startsWith(garden)).map(item => path.basename(item.file)).sort(),
    expectedGarden.sort()
  );
  assert.equal(orchard.assets.length, 18);
  assert.equal(new Set(orchard.assets.map(item => item.file)).size, 18);
  for (const { file, width, height, sha256 } of orchard.assets) {
    const bytes = fs.readFileSync(path.join(root, file));
    assert.equal(hash(bytes), sha256, file);
    const image = await loadImage(bytes);
    const name = path.basename(file);
    const expectedSize = name.startsWith('fruit-') ? [384, 384] : name === 'background.png' ? [720, 1280] :
      name === 'frame.png' ? [650, 808] : [width, height];
    assert.deepEqual([image.width, image.height], expectedSize, file);
    if (name.startsWith('fruit-')) {
      const context = createCanvas(384, 384).getContext('2d');
      context.drawImage(image, 0, 0);
      assert.ok(context.getImageData(0, 189, 3, 6).data.every(value => value === 0), file);
      assert.equal(context.getImageData(192, 192, 1, 1).data[3], 255, file);
    }
  }

  const frame = await loadImage(path.join(root, garden, 'frame.png'));
  const context = createCanvas(650, 808).getContext('2d');
  context.drawImage(frame, 0, 0);
  const alpha = (x, y) => context.getImageData(x, y, 1, 1).data[3];
  assert.equal(alpha(325, 100), 0);
  assert.equal(alpha(325, 156), 0);
  assert.ok(alpha(325, 158) > 0);
  assert.equal(alpha(0, 400), 0);
  assert.ok(alpha(34, 400) > 0);
  assert.ok(alpha(325, 790) > 0);
});

test('bitmap atlas contains distinct icons, praise words and score glyphs with alpha padding', async () => {
  const image = await loadImage(path.join(root, 'assets/resources/ui/powerup-atlas.png'));
  assert.deepEqual([image.width, image.height], [1024, 1024]);
  const context = createCanvas(1024, 1024).getContext('2d');
  context.drawImage(image, 0, 0);
  const cells = [
    [0, 0, 160, 160], [164, 0, 160, 160],
    [0, 168, 504, 168], [512, 168, 504, 168], [0, 344, 504, 168], [512, 344, 504, 168],
    ...Array.from({ length: 11 }, (_, index) => [index * 88, 530, 88, 120]),
  ];
  const tiles = new Set();
  for (const [x, y, width, height] of cells) {
    const { data } = context.getImageData(x, y, width, height);
    let painted = 0;
    for (let index = 3; index < data.length; index += 4) painted += data[index] > 0;
    assert.ok(painted > 100);
    assert.equal(data[3], 0);
    tiles.add(hash(data));
  }
  assert.equal(tiles.size, cells.length);
});

test('all four praise clips are distinct audible PCM cues under their existing resource names', () => {
  const cues = ['cool', 'sweet', 'delicious', 'fantastic'];
  assert.deepEqual(praise.assets.map(item => item.file), cues.map(name => `praise_${name}.wav`));
  assert.equal(new Set(praise.assets.map(item => item.sha256)).size, cues.length);
  for (const asset of praise.assets) {
    const file = fs.readFileSync(path.join(root, 'assets/resources/audio', asset.file));
    assert.equal(hash(file), asset.sha256);
    assert.equal(file.toString('ascii', 0, 4), 'RIFF');
    assert.equal(file.readUInt16LE(20), 1); // PCM
    assert.equal(file.readUInt16LE(22), 1); // Mono
    assert.equal(file.readUInt32LE(24), 22050);
    assert.equal(file.readUInt16LE(34), 16);
    assert.ok(asset.duration > 0.3 && asset.duration < 1.4 && asset.rms > 0.05);
  }
});
