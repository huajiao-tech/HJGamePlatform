'use strict';

// Creator 3.8.8 project-local build hook. Never change the installed editor.
const fs = require('fs');
const path = require('path');
const {createHash} = require('crypto');

exports.throwError = true;
const configured = Symbol('hjgame-release-script-policy');

function configure(options, scripts, manager, definition, receipt) {
    // This temporary adapter deliberately pins Creator's private script builder.
    // A changed API must fail, never silently re-enable minification.
    if (!scripts || typeof scripts.buildBundleScript !== 'function' || scripts[configured] ||
        !manager || typeof manager.kill !== 'function' || !manager.taskMap || options.debug !== false) {
        throw new Error('Unsupported Creator 3.8.8 Release script builder');
    }
    scripts[configured] = true;
    const original = scripts.buildBundleScript;
    scripts.buildBundleScript = async function (bundles) {
        const selected = bundles.filter(bundle => bundle.name === definition.gameId);
        if (options.debug !== false || selected.length !== 1 || !selected[0].output ||
            !this._scriptOptions || this._scriptOptions.debug !== false || this._scriptOptions.bundleCommonChunk !== false) {
            throw new Error('Expected independent Release game Bundle and unchanged Release compiler flags');
        }
        const previous = this._scriptOptions;
        const kill = manager.kill;
        let closed;
        manager.kill = function(name) {
            if (name === 'build-script') {
                const child = this.taskMap[name] && this.taskMap[name]._handleProcess;
                if (!child || typeof child.once !== 'function') throw new Error('Creator script process has no explicit close event');
                closed = new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('Creator script process close timed out')), 10000);
                    child.once('close', () => { clearTimeout(timer); resolve(); });
                });
                closed.catch(() => {}); // The original compile can fail first; do not leak a rejected cleanup promise.
            }
            return kill.apply(this, arguments);
        };
        const compile = async bundles => {
            closed = undefined;
            const built = await original.call(this, bundles);
            if (!closed) throw new Error('Creator did not explicitly release the script compiler');
            await closed;
            if (!built || !Array.isArray(built.scriptPackages)) throw new Error('Unexpected Creator script result');
            return built;
        };
        try {
            // Preserve the normal Release Launcher/common chunks and their
            // preload references. Only the second pass supplies final game JS.
            const baseline = await compile(bundles);
            // Keep projectOptions.ccEnvConstants / buildScriptParam.flags intact.
            // Only the final game-script compression option changes.
            this._scriptOptions = {...previous, debug: true};
            const built = await compile(selected);
            const raw = fs.readFileSync(selected[0].scriptDest);
            fs.writeFileSync(receipt, JSON.stringify({schemaVersion: 1, gameId: definition.gameId,
                platform: options.platform, runtimeDebug: false, gameScriptMinified: false,
                scriptSha256: createHash('sha256').update(raw).digest('hex')}));
            console.log('[HJGame script policy]', JSON.stringify({gameId: definition.gameId, runtimeDebug: options.debug, gameScriptMinified: false}));
            return {...baseline, ...built,
                scriptPackages: [...new Set([...(baseline.scriptPackages || []), ...(built.scriptPackages || [])])],
                importMappings: {...baseline.importMappings, ...built.importMappings}};
        } finally {
            this._scriptOptions = previous;
            manager.kill = kill;
        }
    };
}

exports.configure = configure;
exports.onBeforeBuildAssets = function (options, result) {
    const definition = JSON.parse(fs.readFileSync(path.join(__dirname, 'policy.json'), 'utf8'));
    const modules = Object.values(require.cache).filter(item => item.filename.includes('/worker-pools/sub-process-manager.'));
    if (modules.length !== 1) throw new Error('Unsupported Creator script process manager');
    configure(options, result && result.__task && result.__task.bundleManager && result.__task.bundleManager.scriptBuilder,
        modules[0].exports.workerManager, definition, path.resolve(__dirname, '../../hjgame-script-policy.json'));
};
