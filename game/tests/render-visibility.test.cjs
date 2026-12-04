const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {verify} = require('../../scripts/check-game-render-visibility.cjs');

test('table visibility preserves local and authoritative-room states', () => {
    const source = fs.readFileSync(path.join(__dirname, '../assets/scripts/EmbeddingProbe.ts'), 'utf8');
    assert.equal(verify(source).casesPassed, 9);
});

test('the checker rejects malformed syntax even when visibility is valid', () => {
    const source = fs.readFileSync(path.join(__dirname, '../assets/scripts/EmbeddingProbe.ts'), 'utf8');
    assert.throws(() => verify(source + '\nconst = ;'), /Expected valid TypeScript\/JavaScript/);
});

test('the checker rejects the actual broken Release 1.3.6 predicate', () => {
    const broken = 'class Game { redraw(){ var a; const lt=!(this.unsupported||this.networkConfig&&(this.displayedRoom??(null==(a=this.network)||!a.room)));this.tableRoot.active=lt; } }';
    assert.throws(() => verify(broken), /online-displayed-room/);
});

test('artifact verification fails closed if the render assignment changes shape', () => {
    assert.throws(() => verify('class Game { redraw(){} }'), /exactly one/);
    assert.throws(() => verify('class Game { redraw(){ this.tableRoot.active=true; } }'), /local condition/);
});


test('the checker parses generic TypeScript members without losing redraw ancestry', () => {
    const source = 'class Game { private identity = <T>(value: T): T => value; redraw(){ const visible = !this.unsupported && (!this.networkConfig || !!this.displayedRoom || !!this.network?.room); this.tableRoot.active = visible; } }';
    assert.equal(verify(source).casesPassed, 9);
    assert.throws(() => verify('class Game { redraw( {'), /valid TypeScript/);
});
