const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'node_modules/typescript'));
function fixture() {
    const voices = [];
    class AudioSource {
        playing = false; starts = 0;
        stop() { this.playing = false; }
        play() { this.playing = true; this.starts++; }
    }
    class Node {
        setParent(parent) { this.parent = parent; }
        addComponent(Type) { const source = new Type(); source.node = this; voices.push(source); return source; }
        destroy() { this.destroyed = true; }
    }
    const mod = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(path.join(root, 'assets/scripts/CocosAudio.ts'), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
    }).outputText;
    vm.runInNewContext('(function(require,module,exports){' + code + '\n})')(() => ({ Node, AudioSource }), mod, mod.exports);
    return { bank: new mod.exports.CocosSoundBank(new Node()), voices };
}
test('Harmony effects obey mute/volume/hide, keep six stoppable voices and never replay late loads', () => {
    const { bank, voices } = fixture();
    bank.load(1, { id: 1 }); assert.equal(bank.play(1), false);
    bank.setAllowed(true); assert.equal(bank.play(2), false);
    bank.load(2, { id: 2 }); assert.equal(voices.some(v => v.playing), false);
    assert.equal(bank.play(1), true); assert.equal(voices[0].volume, .25);
    for (let i = 0; i < 20; i++) bank.play(2);
    assert.equal(voices.length, 6); assert.equal(voices.filter(v => v.playing).length, 6);
    bank.setAllowed(false); assert.equal(voices.some(v => v.playing), false);
    assert.equal(bank.play(1), false); bank.setAllowed(true);
    assert.equal(voices.some(v => v.playing), false);
    bank.setVolume(.4); bank.play(1); assert.equal(voices.find(v => v.playing).volume, .1);
    bank.setVolume(0); assert.equal(voices.some(v => v.playing), false); assert.equal(bank.play(1), false);
    bank.setVolume(1); assert.equal(voices.some(v => v.playing), false);
    bank.play(1); bank.stopAll(); assert.equal(voices.some(v => v.playing), false);
    bank.destroy(); bank.destroy(); bank.load(3, {}); bank.setAllowed(true); bank.setVolume(1);
    assert.equal(bank.play(3), false); assert(voices.every(v => !v.playing && v.node.destroyed));
});
