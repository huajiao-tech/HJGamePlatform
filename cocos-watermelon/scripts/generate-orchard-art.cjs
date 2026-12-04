// Original orchard artwork drawn from code without input images, textures or fonts.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createCanvas, Path2D } = require('@napi-rs/canvas');

const root = path.resolve(__dirname, '..');
const fruitPalette = [
  ['#ffafaa', '#cc5173', '#793e5a'], // Cherry
  ['#ffc291', '#ed736e', '#9a3e55'], // Strawberry
  ['#e0c5fc', '#9767bf', '#59366d'], // Grape
  ['#ffd68c', '#ee9b57', '#a74938'], // Mandarin
  ['#fff1a3', '#f7b840', '#a86a27'], // Orange
  ['#ffa882', '#d95e4d', '#823e4e'], // Apple
  ['#e9eea7', '#a3ba5e', '#55754b'], // Pear
  ['#ffddac', '#ef9a9c', '#a95368'], // Peach
  ['#fff0a1', '#d7b747', '#7f5937'], // Pineapple
  ['#dfefb5', '#86c5a1', '#45796e'], // Melon
  ['#bbe4a4', '#54ad85', '#346f69'], // Watermelon
];
const leaf = '#487e67';
const pale = '#fff2c5';

function fillPath(ctx, coordinates, color) {
  ctx.fillStyle = color;
  ctx.fill(new Path2D(coordinates));
}

function strokePath(ctx, coordinates, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(coordinates));
}

function oval(ctx, x, y, rx, ry, color, tilt = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, tilt, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

function paintFruit(ctx, level) {
  const center = 192;
  const [highlight, base, ink] = fruitPalette[level];
  const skin = ctx.createLinearGradient(84, 35, 282, 362);
  skin.addColorStop(0, highlight);
  skin.addColorStop(1, base);
  oval(ctx, center, center, 189, 189, ink);
  oval(ctx, center, center, 177, 177, skin);
  ctx.save();
  ctx.beginPath();
  ctx.arc(center, center, 177, 0, 2 * Math.PI);
  ctx.clip();
  oval(ctx, 112, 108, 32, 14, '#fff8db8c', -.6);

  switch (level) {
    case 0:
      strokePath(ctx, 'M175 184Q155 140 185 100Q209 137 245 145', ink, 11);
      oval(ctx, 148, 211, 38, 42, '#ed6681', -.35);
      oval(ctx, 237, 213, 42, 44, ink, .2);
      oval(ctx, 226, 199, 22, 14, '#f88991', -.4);
      break;
    case 1:
      fillPath(ctx, 'M135 102Q153 84 192 113Q230 83 254 105Q240 126 210 132L193 156L177 132Q150 136 135 102Z', leaf);
      for (const [x, y] of [[127, 169], [196, 174], [262, 177], [151, 227], [232, 236], [190, 283]]) {
        oval(ctx, x, y, 7, 13, pale, .2);
      }
      break;
    case 2:
      fillPath(ctx, 'M161 125Q160 86 212 80Q211 124 175 137Z', leaf);
      for (const [x, y, radius] of [[145, 161, 38], [211, 157, 38], [180, 216, 40], [238, 215, 33], [200, 266, 34]]) {
        oval(ctx, x, y, radius, radius, ink);
        oval(ctx, x - 6, y - 8, radius - 8, radius - 9, base);
      }
      break;
    case 3:
      fillPath(ctx, 'M164 129Q171 89 230 90Q228 124 182 141Z', leaf);
      for (const [x, y] of [[148, 207], [218, 177], [245, 231], [168, 256], [201, 242], [207, 284]]) {
        oval(ctx, x, y, 7, 7, '#bb5d474f');
      }
      break;
    case 4:
      oval(ctx, center, center, 117, 117, pale);
      oval(ctx, center, center, 103, 103, '#f6ad46');
      ctx.save();
      ctx.translate(center, center);
      for (let segment = 0; segment < 8; segment++) {
        strokePath(ctx, 'M0 0L0 110', pale, 7);
        ctx.rotate(Math.PI / 4);
      }
      ctx.restore();
      oval(ctx, center, center, 15, 15, pale);
      break;
    case 5:
      strokePath(ctx, 'M194 145Q188 113 207 98', ink, 13);
      fillPath(ctx, 'M201 120Q233 81 268 106Q242 141 201 120Z', leaf);
      strokePath(ctx, 'M164 152Q193 168 222 152M144 240Q150 266 177 279', ink, 9);
      break;
    case 6:
      fillPath(ctx, 'M188 135Q176 102 220 90Q231 125 188 135Z', leaf);
      strokePath(ctx, 'M182 143Q175 122 179 109', ink, 9);
      for (const [x, y] of [[131, 219], [149, 244], [169, 214], [197, 258], [229, 233], [176, 292]]) {
        oval(ctx, x, y, 6, 6, '#55754b75');
      }
      break;
    case 7:
      fillPath(ctx, 'M190 104Q202 71 245 88Q233 122 190 104Z', leaf);
      strokePath(ctx, 'M190 111C239 135 142 252 189 312', '#c76b70', 10);
      break;
    case 8:
      fillPath(ctx, 'M182 112L125 68Q161 53 180 85L182 49Q210 61 208 84L252 62Q252 94 208 114Z', leaf);
      for (const offset of [0, 45, 90, 135]) {
        strokePath(ctx, `M66 ${103 + offset}l220 158M318 ${103 + offset}l-220 158`, '#94693996', 6);
      }
      break;
    case 9:
      strokePath(ctx, 'M89 136Q194 98 296 136M70 201Q192 162 314 201M97 268Q193 233 284 268', pale, 10);
      strokePath(ctx, 'M124 92Q89 198 138 293M191 79Q154 199 209 305M257 104Q224 202 272 275', '#b6e8c8', 12);
      break;
    case 10:
      for (const offset of [-103, -40, 26, 92]) {
        strokePath(ctx, `M${192 + offset} 21q-54 87 -8 152t-11 184`, '#337862', 27);
      }
      break;
  }
  ctx.restore();
}

function paintBackground(ctx) {
  const sky = ctx.createLinearGradient(0, 0, 0, 1280);
  sky.addColorStop(0, '#ffefd3');
  sky.addColorStop(.56, '#f8ddbc');
  sky.addColorStop(1, '#f5cbb2');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 720, 1280);
  fillPath(ctx, 'M0 880Q175 730 352 876T720 835V1280H0Z', '#eebba6');
  fillPath(ctx, 'M0 1160Q175 1060 380 1128T720 1086V1280H0Z', '#e4b2a2');
  // The center stays quiet for the HUD and board; border accents remain behind gameplay.
  for (const [x, y, w, h, tilt] of [[19, 221, 57, 15, -.7], [692, 562, 57, 15, .65],
    [9, 845, 68, 18, .7], [706, 306, 65, 18, -.9], [688, 1009, 53, 15, -.5]]) {
    oval(ctx, x, y, w, h, '#fff4d98f', tilt);
  }
}

function paintFrame(ctx) {
  // The apron starts on the exact rim row. Its inner walls and floor stay on the
  // present collision geometry, while the render can rotate/lift the full texture.
  fillPath(ctx, 'M34 157H616V777H34Z', '#fff9df63');
  fillPath(ctx, 'M10 157H34V777H616V157H640V788Q640 806 620 806H30Q10 806 10 788Z', '#8e5b59');
  fillPath(ctx, 'M16 164H29V785H621V164H634V787Q634 799 621 799H29Q16 799 16 787Z', '#d89275');
  fillPath(ctx, 'M10 157H34V172H10ZM616 157H640V172H616ZM31 777H619V785H31Z', '#f6c68e');
  strokePath(ctx, 'M49 795H601', '#a66863', 3);
}

function raster(width, height, paint) {
  const canvas = createCanvas(width, height);
  paint(canvas.getContext('2d'));
  return canvas.toBuffer('image/png');
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const orchard = 'assets/resources/appearance/garden';
const android = 'native/engine/android/res';
const sources = [
  ...fruitPalette.map((_, level) => [`${orchard}/fruit-${level}.png`, 384, 384, ctx => paintFruit(ctx, level)]),
  [`${orchard}/background.png`, 720, 1280, paintBackground],
  [`${orchard}/frame.png`, 650, 808, paintFrame],
];
const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [dpi, size] of Object.entries(densities)) {
  sources.push([`${android}/mipmap-${dpi}/ic_launcher.png`, size, size, ctx => {
    ctx.scale(size / 384, size / 384);
    oval(ctx, 192, 192, 186, 186, '#fff4d8');
    ctx.translate(45, 45);
    ctx.scale(294 / 384, 294 / 384);
    paintFruit(ctx, 10);
  }]);
}

const assets = sources.map(([file, width, height, paint]) => {
  const png = raster(width, height, paint);
  fs.writeFileSync(path.join(root, file), png);
  return { file, width, height, sha256: digest(png) };
});
const manifest = { generator: 'scripts/generate-orchard-art.cjs', assets };
fs.writeFileSync(path.join(root, 'docs/orchard-art-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
