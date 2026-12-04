#!/usr/bin/env node
/**
 * Bake the real ball-surface.effect fragment shader into still HUD sprites.
 * Usage: node scripts/bake-ball-surface.mjs
 * Optional: CHROME_BIN=/absolute/path/to/Chrome node scripts/bake-ball-surface.mjs
 *
 * WebGL2 executes the shipped Cocos fragment program verbatim; only the
 * required GLSL version, output and main() wrapper are added. The number is
 * composed separately, following EmbeddingProbe's runtime Cocos Label layer.
 * slot-empty.png is intentionally left as the existing artwork.
 */
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'game/assets/resources/hud-balls');
const contact = join(root, 'work/ball-surface-bake/contact-sheet.png');
const effectPath = join(root, 'game/assets/resources/ball-surface.effect');
const surfacePath = join(root, 'game/assets/scripts/BallSurface.ts');
const chrome = process.env.CHROME_BIN ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function effectFragment(effect) {
    const marker = 'CCProgram ball-fs %{';
    const start = effect.indexOf(marker);
    const end = effect.indexOf('\n}%', start + marker.length);
    if (start < 0 || end < 0) throw new Error('ball-fs program not found in ball-surface.effect');
    const shader = effect.slice(start + marker.length, end).trim();
    if (!shader.includes('vec4 frag ()') || !shader.includes('uniform BallUniforms')) {
        throw new Error('ball-fs shader signature changed; update the bake harness');
    }
    return shader;
}

function ballColors(source) {
    const match = source.match(/export const BALL_COLORS\s*=\s*(\[[^\]]+\])\s*as const/);
    if (!match) throw new Error('BALL_COLORS export not found in BallSurface.ts');
    const colors = [...match[1].matchAll(/'([0-9a-fA-F]{6})'/g)].map((m) => m[1]);
    if (colors.length !== 9) throw new Error('Expected 9 canonical pigments in BALL_COLORS');
    return colors;
}

async function waitForPort(profile, child) {
    const portFile = join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 120; attempt++) {
        if (child.exitCode !== null) throw new Error('Chrome exited early: ' + child.exitCode);
        try {
            const [port] = (await readFile(portFile, 'utf8')).split('\n');
            if (Number(port) > 0) return Number(port);
        } catch { /* Chrome has not finished booting. */ }
        await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error('Chrome DevTools did not start within 12 seconds');
}

async function connectCDP(url) {
    const ws = new WebSocket(url);
    await new Promise((done, fail) => {
        ws.addEventListener('open', done, { once: true });
        ws.addEventListener('error', fail, { once: true });
    });
    const pending = new Map();
    let nextId = 0;
    ws.addEventListener('message', (event) => {
        const response = JSON.parse(event.data);
        if (!response.id) return;
        const request = pending.get(response.id);
        if (!request) return;
        pending.delete(response.id);
        response.error ? request.reject(new Error(response.error.message)) : request.resolve(response.result);
    });
    return {
        command(method, params = {}) {
            const id = ++nextId;
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                ws.send(JSON.stringify({ id, method, params }));
            });
        },
        close() { ws.close(); },
    };
}

// Serialized into Chrome. Sphere math, white stripe, patch, gloss and shadow
// come exclusively from the Cocos effect source passed in as fragment.
function renderInBrowser(fragment, colors) {
    // 240 preserves twelve source pixels per 20-unit HUD ball. It also lets
    // all 16 auto-trimmed frames fit one 1024² Cocos Auto Atlas with padding.
    const size = 240;
    const glCanvas = document.createElement('canvas');
    glCanvas.width = glCanvas.height = size;
    const gl = glCanvas.getContext('webgl2', {
        alpha: true, antialias: false, premultipliedAlpha: false,
        preserveDrawingBuffer: true, depth: false, stencil: false,
    });
    if (!gl) throw new Error('WebGL2 unavailable; no approximate fallback is allowed');
    const vertex = '#version 300 es\n' +
        'precision highp float;\n' +
        'layout(location = 0) in vec2 position;\n' +
        'out vec2 ballUV;\n' +
        'void main() {\n' +
        '  ballUV = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);\n' +
        '  gl_Position = vec4(position, 0.0, 1.0);\n' +
        '}\n';
    const pixel = '#version 300 es\n' + fragment +
        '\nout vec4 finalColor;\nvoid main() { finalColor = frag(); }\n';
    function compile(kind, source) {
        const shader = gl.createShader(kind);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(shader));
        }
        return shader;
    }
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, pixel));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error('Shader link failed: ' + gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const blockIndex = gl.getUniformBlockIndex(program, 'BallUniforms');
    if (blockIndex === gl.INVALID_INDEX) throw new Error('BallUniforms block not linked');
    gl.uniformBlockBinding(program, blockIndex, 0);
    const uniforms = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, uniforms);
    gl.bufferData(gl.UNIFORM_BUFFER, 64, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, uniforms);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.BLEND); // Keep shader RGBA straight for PNG transparency.

    const output = document.createElement('canvas');
    output.width = output.height = size;
    const ctx = output.getContext('2d', { alpha: true });
    const sheet = document.createElement('canvas');
    sheet.width = 5 * 192;
    sheet.height = 3 * 206;
    const page = sheet.getContext('2d');
    page.fillStyle = '#102735';
    page.fillRect(0, 0, sheet.width, sheet.height);
    const ballRadius = size / 2.4;
    const balls = [];
    for (let id = 1; id <= 15; id++) {
        const hex = colors[id > 8 ? id - 8 : id];
        const rgb = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
        const values = new Float32Array([
            ...rgb, 1,                   // ballColor
            id > 8 ? 1 : 0, 1, 0, 0,    // ballFlags: stripe, number patch
            0, 0, 0, 1,                 // ballRotation: upright front
            1, 0, 0, 0,                 // ballOpacity
        ]);
        gl.bindBuffer(gl.UNIFORM_BUFFER, uniforms);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, values);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.finish();
        const error = gl.getError();
        if (error !== gl.NO_ERROR) throw new Error('WebGL error for ball ' + id + ': ' + error);
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(glCanvas, 0, 0);
        // Match EmbeddingProbe's Cocos Label fontsize and center over the
        // effect's ivory number patch in identity orientation.
        const fontSize = ballRadius * (id >= 10 ? 0.74 : 0.92);
        ctx.fillStyle = '#191B20';
        ctx.font = 'bold ' + fontSize + 'px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(id), size / 2, size / 2 + fontSize * 0.045);
        balls.push(output.toDataURL('image/png'));

        const x = ((id - 1) % 5) * 192, y = Math.floor((id - 1) / 5) * 206;
        page.fillStyle = '#183E49';
        page.fillRect(x + 4, y + 4, 184, 196);
        page.drawImage(output, x + 18, y + 10, 156, 156);
        page.fillStyle = '#DCE9EC';
        page.font = '14px Arial';
        page.textAlign = 'center';
        page.fillText('球 ' + id, x + 96, y + 181);
    }
    return { balls, contact: sheet.toDataURL('image/png'),
        renderer: gl.getParameter(gl.RENDERER) };
}

function decode(dataUrl) {
    const prefix = 'data:image/png;base64,';
    if (!dataUrl.startsWith(prefix)) throw new Error('Expected PNG data URL');
    return Buffer.from(dataUrl.slice(prefix.length), 'base64');
}

async function main() {
    const [effect, source] = await Promise.all([
        readFile(effectPath, 'utf8'), readFile(surfacePath, 'utf8'),
    ]);
    const fragment = effectFragment(effect);
    const colors = ballColors(source);
    const profile = await mkdtemp(join(tmpdir(), 'ball-surface-bake-'));
    const child = spawn(chrome, [
        '--headless=new', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-extensions', '--disable-sync',
        '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
    ], { stdio: 'ignore' });
    let cdp;
    try {
        const port = await waitForPort(profile, child);
        const response = await fetch('http://127.0.0.1:' + port + '/json/new?about:blank',
            { method: 'PUT' });
        if (!response.ok) throw new Error('Chrome target creation: HTTP ' + response.status);
        const target = await response.json();
        cdp = await connectCDP(target.webSocketDebuggerUrl);
        await cdp.command('Runtime.enable');
        const expression = '(' + renderInBrowser.toString() + ')(' +
            JSON.stringify(fragment) + ',' + JSON.stringify(colors) + ')';
        const result = await cdp.command('Runtime.evaluate',
            { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) {
            throw new Error(result.exceptionDetails.text +
                (result.exceptionDetails.exception?.description || ''));
        }
        const baked = result.result.value;
        if (!baked || baked.balls?.length !== 15) throw new Error('Unexpected sprite count');
        await mkdir(out, { recursive: true });
        await mkdir(dirname(contact), { recursive: true });
        for (let index = 0; index < 15; index++) {
            await writeFile(join(out, 'ball-' + String(index + 1).padStart(2, '0') + '.png'),
                decode(baked.balls[index]));
        }
        await writeFile(contact, decode(baked.contact));
        console.log('Baked 15 × 240px PNG from ' + effectPath);
        console.log('WebGL renderer: ' + baked.renderer);
        console.log('Contact sheet: ' + contact);
    } finally {
        cdp?.close();
        child.kill();
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
