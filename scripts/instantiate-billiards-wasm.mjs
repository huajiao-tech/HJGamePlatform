import { readFileSync } from 'node:fs';
import { WASI } from 'node:wasi';

export function instantiateBilliardsWasm() {
    const module = new WebAssembly.Module(readFileSync(new URL('../build/wasm/billiards-core.wasm', import.meta.url)));
    const wasi = new WASI({ version: 'preview1' });
    const instance = new WebAssembly.Instance(module, wasi.getImportObject());
    wasi.initialize(instance);
    return instance.exports;
}
