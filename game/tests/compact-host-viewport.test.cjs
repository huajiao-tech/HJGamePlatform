// Real viewport dispatch, layout and input transforms; Cocos rendering is isolated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(os) {
    let handler, initializing = true;
    const resolutions = [], modules = {};
    const boundary = new Error('render boundary');
    const cc = {
        sys: {isNative: true, os}, Component: class {},
        _decorator: {ccclass: () => type => type},
        Vec3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}},
        director: {tick() {}}, ResolutionPolicy: {SHOW_ALL: 1, FIXED_WIDTH: 2},
        view: {setDesignResolutionSize(...args) {
            if (initializing) throw boundary;
            resolutions.push(args);
        }},
    };
    const sandbox = vm.createContext({console, cocosGameRuntime: {}});
    function load(name) {
        if (modules[name]) return modules[name];
        const source = fs.readFileSync(path.join(__dirname, '../assets/scripts', name + '.ts'), 'utf8');
        const code = ts.transpileModule(source, {compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
        }}).outputText;
        const module = {exports: {}};
        const run = vm.runInContext(`(function(require, module, exports) { ${code}\n})`, sandbox);
        run(id => id === 'cc' ? cc : id === './GameLayout' ? load('GameLayout') :
            id === './DynamicGameHost' ? {bindDynamicGame(fn) {handler = fn; return () => {};}} :
            id === './NativeHost' ? {callNativeHost() {return '';}} : {}, module, module.exports);
        return modules[name] = module.exports;
    }
    const c = Object.create(load('EmbeddingProbe').EmbeddingProbe.prototype);
    Object.assign(c, {embeddedSDK: true, platformBridge: {dispatch() {}}, sdkViewportWidth: 0, sdkViewportHeight: 0,
        tableGeometry: [3], held: new Set(), releasedBeforeReuse: new Set(), queueRedraw() {},
        network: {marker: 'same-session'}});
    assert.throws(() => c.onLoad(), error => error === boundary);
    initializing = false;
    return {c, dispatch: event => handler(event), resolutions, layout: load('GameLayout')};
}

test('iOS V2 full-container layout matches Android through resize and input mapping', () => {
    for (const [width, height] of [[390, 844], [428, 926], [376, 812]]) {
        const ios = fixture('iOS'), android = fixture('Android');
        for (const f of [ios, android]) f.dispatch({type: 'viewport', width, height});
        assert.deepEqual(JSON.parse(JSON.stringify(ios.c.layout)), JSON.parse(JSON.stringify(android.c.layout)));
        const {c, resolutions} = ios, network = c.network;
        const designHeight = 390 * height / width;
        assert.deepEqual(resolutions.at(-1), [390, designHeight, 2]);
        assert.equal(c.sdkViewport, undefined, 'full-container view uses the compact host coordinate system');
        const outerHeight = c.layout.tableWidth * (2 + 2 * ios.layout.tableRailRatio(3));
        assert(designHeight / 2 - c.tableY - outerHeight / 2 > 100, 'table leaves room above for host controls');
        c.node = {getComponent() {return {convertToNodeSpaceAR: p => ({x: p.x - 195, y: p.y - designHeight / 2})};}};
        for (const [x, y] of [[-.45,-.92],[.45,-.92],[-.45,.92],[.45,.92]]) {
            const p = c.local({getUILocation: () => ({x: 195 + x * c.scale,
                y: designHeight / 2 + c.tableY + y * c.scale})});
            assert(c.insideTable(p), 'visible table corners accept input');
            c.place(p);
            assert(Math.abs(c.placement.x - x) < 1e-9 && Math.abs(c.placement.y - y) < 1e-9);
        }
        c.charging = true; c.touchId = 7;
        ios.dispatch({type: 'viewport', width, height: height - 20});
        assert.equal(c.charging, false); assert.equal(c.touchId, null);
        assert.equal(c.network, network, 'resize preserves the session');
        assert.equal(resolutions.at(-1)[1], 390 * (height - 20) / width);
    }
});

test('an explicit iOS playable region retains its anchor and owns subsequent viewport updates', () => {
    const f = fixture('iOS');
    f.dispatch({type: 'viewport', width: 376, height: 812});
    f.dispatch({type: 'platform', event: 'sdk', payload: {method: 'Viewport', args: [376, 812, 0, 220, 376, 360]}});
    assert.equal(f.c.compactHostPresentation, false);
    assert.equal(f.c.sdkViewport.offsetY, 9);
    assert.equal(f.c.layout.tableWidth, f.layout.embeddedViewport(376, 360, 3).layout.tableWidth);
    const count = f.resolutions.length;
    f.dispatch({type: 'viewport', width: 376, height: 900});
    assert.equal(f.resolutions.length, count, 'automatic viewport does not override the explicit playable region');
});
