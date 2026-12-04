const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const filename = process.env.BILLIARDS_TEST_WASM ?? path.join(root, 'build/wasm/billiards-core.wasm');
const jsonAsset = process.env.BILLIARDS_TEST_WASM_JSON;
const available = fs.existsSync(jsonAsset ?? filename);
const load = require('./load-ts.cjs')();

async function createCore(now = () => 0) {
    const payload = jsonAsset ? Buffer.from(JSON.parse(fs.readFileSync(jsonAsset, 'utf8')).base64, 'base64') : fs.readFileSync(filename);
    const bytes = Uint8Array.from(payload).buffer;
    const { loadMatch } = load(path.join(root, 'game/assets/scripts/PracticeCore'));
    return loadMatch(async () => bytes, false);
}

module.exports = { available, createCore };
