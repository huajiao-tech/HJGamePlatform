"""Pinned Cocos sound effects inside a host-owned RTC audio session."""
import fcntl
import hashlib
import json
from pathlib import Path

from public_license_metadata import split_cocos_file_header

ROOT = Path(__file__).resolve().parents[1]


def audio_engine(text):
    needle = '        if (!isEnabled()) {'
    if text.count(needle) != 1:
        raise ValueError('Pinned AudioEngine play gate changed')
    text = _replace_once(text, 'void AudioEngine::end() {\n    stopAll();',
        'void AudioEngine::end() {\n    stopAll();\n    // Drain caches while queued decoder jobs can still acknowledge cancellation.\n    uncacheAll();')
    text = _replace_once(text, '''    if (!isEnabled()) {
        callback(false);
        return;
    }

    lazyInit();''', '''    if (!isEnabled() || !lazyInit()) {
        // Every preload must complete, including backend initialization failure.
        if (callback) callback(false);
        return;
    }''')
    return ('extern "C" bool HJGameCocosAudioPermitted();\n' + text.replace(needle, '        if (!HJGameCocosAudioPermitted() || !isEnabled()) {')
            .replace('sAudioEngineImpl->play2d(filePath, loop, volume);', 'sAudioEngineImpl->play2d(filePath, loop, volume * sVolumeFactor);'))


def apple_audio(text):
    start = '        BOOL success = [[AVAudioSession sharedInstance]\n'
    end = '            ALOGE("Fail to set audio session.");'
    begin = text.index(start)
    finish = text.index(end, begin) + len(end)
    text = text[:begin] + '        // The embedding host owns AVAudioSession category and activation.' + text[finish:]
    begin = text.index('        NSError *error = nil;', text.index('- (void)reactiveAudio {'))
    finish = text.index('        if (!alcMakeContextCurrent(s_ALContext))', begin)
    text = text[:begin] + '        // Restore only our OpenAL context after the host resumes audio.\n' + text[finish:]
    if 'setCategory:' in text or 'setActive:' in text:
        raise ValueError('Unexpected AVAudioSession mutation')
    text = _replace_once(text, '''    if (s_ALContext) {
        alDeleteSources''', '''    if (s_ALContext) {
        // An interruption clears the current context. Clean up only our context.
        if (!alcMakeContextCurrent(s_ALContext)) alcMakeContextCurrent(nullptr);
        alDeleteSources''')
    text = _replace_once(text, '        alcDestroyContext(s_ALContext);',
        '        alcDestroyContext(s_ALContext);\n        s_ALContext = nullptr;')
    text = _replace_once(text, '        alcCloseDevice(s_ALDevice);',
        '        alcCloseDevice(s_ALDevice);\n        s_ALDevice = nullptr;')
    text = _replace_once(text, '    [s_AudioEngineSessionHandler release];',
        '    [s_AudioEngineSessionHandler release];\n    s_AudioEngineSessionHandler = nil;')
    text = _replace_once(text, '''            s_ALContext = alcCreateContext(s_ALDevice, nullptr);
            alcMakeContextCurrent(s_ALContext);

            alGenSources''', '''            s_ALContext = alcCreateContext(s_ALDevice, nullptr);
            if (!s_ALContext || !alcMakeContextCurrent(s_ALContext)) {
                ALOGE("Failed to create the SDK OpenAL context");
                break;
            }
            // Discard errors from interrupted context teardown, then check only
            // the following source allocation. Never alter the host audio session.
            (void)alGetError();
            alGenSources''')
    text = _replace_once(text, '''        if (!alcMakeContextCurrent(s_ALContext)) {
            ALOGE("audio context is invalid, need to recreate!");''', '''        if (!s_ALContext || !alcMakeContextCurrent(s_ALContext)) {
            self.needReactiveContext = true;
            ALOGE("audio context is invalid, need to recreate!");''')
    return text.replace('#include "AudioDecoder.h"', '#include "audio/apple/AudioDecoder.h"')


def stage(engine, output, apple=False):
    locks = json.loads((ROOT / 'config/cocos-audio-inputs.json').read_text())
    records = []
    for relative, transform in [('cocos/audio/AudioEngine.cpp', audio_engine)] + ([('cocos/audio/apple/AudioEngine-inl.mm', apple_audio)] if apple else []):
        source = engine / relative
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if digest != locks[relative]:
            raise ValueError('Pinned Cocos audio source changed: ' + relative)
        target = output / source.name
        target.parent.mkdir(parents=True, exist_ok=True)
        _, result = split_cocos_file_header(transform(source.read_text()).encode())
        if not target.exists() or target.read_bytes() != result:
            target.write_bytes(result)
        records.append({'source': relative, 'sha256': digest, 'adaptedSha256': hashlib.sha256(result).hexdigest()})
    return records


def _replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Pinned Cocos audio script layout changed: ' + old[:80])
    return text.replace(old, new)


def native_player(text):
    helper = '''// SDK-private playback intent; a closed gate permanently invalidates older requests.
function hjGameAudioToken (): number {
    const query = (globalThis as any).hjGameCocosAudioState;
    return typeof query === 'function' ? query() : 0;
}
function hjGameCaptureAudioPlay (_target: unknown, _key: string, descriptor: PropertyDescriptor): void {
    const queuedPlay = descriptor.value;
    descriptor.value = function (): Promise<void> {
        const token = hjGameAudioToken();
        if (token <= 0) return Promise.resolve();
        return queuedPlay.call(this, token);
    };
}

'''
    text = _replace_once(text, 'const audioEngine = jsb.AudioEngine;', helper + 'const audioEngine = jsb.AudioEngine;')
    text = _replace_once(text, '    private _onPlayCb?: () => void;',
        '    private _hjEpoch: number;\n    private _onPlayCb?: () => void;')
    text = _replace_once(text, '    private constructor (url: string, volume: number)  {',
        '    private constructor (url: string, volume: number, hjEpoch: number)  {\n        this._hjEpoch = hjEpoch;')
    text = _replace_once(text, '    public play (): void {',
        '    public play (): void {\n        if (this._hjEpoch <= 0 || this._hjEpoch !== hjGameAudioToken()) return;')
    text = _replace_once(text, '        jsb.AudioEngine.setFinishCallback(this._id, () => {',
        '        if (this._id === INVALID_AUDIO_ID) return;\n        jsb.AudioEngine.setFinishCallback(this._id, () => {')
    text = _replace_once(text, '    static loadOneShotAudio (url: string, volume: number, opts?: AudioLoadOptions): Promise<OneShotAudio> {',
        '    static loadOneShotAudio (url: string, volume: number, opts?: AudioLoadOptions): Promise<OneShotAudio> {\n        const hjEpoch = hjGameAudioToken();')
    text = _replace_once(text, 'resolve(new (OneShotAudio as any)(url, volume));',
        'resolve(new (OneShotAudio as any)(url, volume, hjEpoch));')
    text = _replace_once(text, '''        return this._id !== INVALID_AUDIO_ID;
''', '''        if (this._id !== INVALID_AUDIO_ID && audioEngine.getState(this._id) === -1) {
            this._id = INVALID_AUDIO_ID;
            this._state = AudioState.STOPPED;
            this._cachedState.currentTime = 0;
        }
        return this._id !== INVALID_AUDIO_ID;
''')
    text = _replace_once(text, '''    get state (): AudioState {
        return this._state;
''', '''    get state (): AudioState {
        if (this._id !== INVALID_AUDIO_ID && !this._isValid) return AudioState.STOPPED;
        return this._state;
''')
    text = _replace_once(text, '''            this.pause().then(() => {
                this._state = AudioState.INTERRUPTED;''', '''            this.stop().then(() => {
                // SDK hides/interruptions discard sounds; resume never replays them.''')
    text = _replace_once(text, '''    @enqueueOperation
    play (): Promise<void> {
        return new Promise((resolve) => {
''', '''    @hjGameCaptureAudioPlay
    @enqueueOperation
    play (hjEpoch?: number): Promise<void> {
        return new Promise((resolve) => {
            if (hjEpoch === undefined || hjEpoch <= 0 || hjEpoch !== hjGameAudioToken()) { resolve(); return; }
''')
    text = _replace_once(text, '            this._state = AudioState.PLAYING;', '            this._state = this._isValid ? AudioState.PLAYING : AudioState.STOPPED;')
    return text


def audio_source(text):
    import re
    match = re.search(r"import \{([^}]+)\} from 'internal:constants';", text)
    if not match:
        text = _replace_once(text, "import { AudioPlayer, OneShotAudio } from 'pal/audio';",
            "import { NATIVE } from 'internal:constants';\nimport { AudioPlayer, OneShotAudio } from 'pal/audio';")
    elif 'NATIVE' not in [value.strip() for value in match.group(1).split(',')]:
        old = match.group(0)
        text = text.replace(old, old.replace('{', '{ NATIVE,', 1), 1)
    helper = '''// The SDK Native gate is private; web/editor playback keeps its original behavior.
function hjGameAudioToken (): number {
    if (!NATIVE) return 1;
    const query = (globalThis as any).hjGameCocosAudioState;
    return typeof query === 'function' ? query() : 0;
}

'''
    text = _replace_once(text, "const _LOADED_EVENT = 'audiosource-loaded';", helper + "const _LOADED_EVENT = 'audiosource-loaded';")
    text = _replace_once(text, '''    public play (): void {
''', '''    public play (): void {
        const hjEpoch = hjGameAudioToken();
        if (hjEpoch <= 0) return;
''')
    text = _replace_once(text, '{ op: AudioOperationType.PLAY, params: null }', '{ op: AudioOperationType.PLAY, params: [hjEpoch] }')
    text = _replace_once(text, '''            player.play().then(() => {
                this.node?.emit(AudioSourceEventType.STARTED, this);''', '''            player.play().then(() => {
                if (hjEpoch === hjGameAudioToken() && this._player === player) this.node?.emit(AudioSourceEventType.STARTED, this);''')
    text = _replace_once(text, '''    public playOneShot (clip: AudioClip, volumeScale = 1): void {
''', '''    public playOneShot (clip: AudioClip, volumeScale = 1): void {
        const hjEpoch = hjGameAudioToken();
        if (hjEpoch <= 0) return;
''')
    text = _replace_once(text, '''        }).then((oneShotAudio) => {
            player = oneShotAudio;''', '''        }).then((oneShotAudio) => {
            if (hjEpoch !== hjGameAudioToken()) return;
            player = oneShotAudio;''')
    text = _replace_once(text, '''                } else {
                    this[opInfo.op]?.();''', '''                } else {
                    if (opInfo.op === AudioOperationType.PLAY && opInfo.params?.[0] !== hjGameAudioToken()) return;
                    this[opInfo.op]?.();''')
    return text


def stage_engine_scripts(engine):
    """Patch only a workspace-owned Creator copy; never rewrite installed/shared tools."""
    engine = Path(engine).resolve()
    if not engine.is_relative_to((ROOT / 'work').resolve()):
        raise ValueError('Audio SDK export requires an isolated Creator under this SDK work directory')
    lock = ROOT / 'build/audio-script-inputs/stage.lock'
    lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open('a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        return _stage_engine_scripts(engine)


def _stage_engine_scripts(engine):
    locks = json.loads((ROOT / 'config/cocos-audio-inputs.json').read_text())
    staged = []
    for relative, transform in [('pal/audio/native/player.ts', native_player), ('cocos/audio/audio-source.ts', audio_source)]:
        source = engine / relative
        expected = locks[relative]
        backup = ROOT / 'build/audio-script-inputs' / expected / source.name
        raw = source.read_bytes()
        if hashlib.sha256(raw).hexdigest() == expected:
            original = raw
        elif backup.is_file() and hashlib.sha256(backup.read_bytes()).hexdigest() == expected:
            original = backup.read_bytes()
        else:
            raise ValueError('Pinned Cocos audio script source changed: ' + relative)
        result = transform(original.decode()).encode()
        if raw != original and raw != result:
            raise ValueError('Unexpected Cocos audio script adaptation: ' + relative)
        staged.append((source, backup, original, result, {'source': relative, 'sha256': expected,
            'adaptedSha256': hashlib.sha256(result).hexdigest()}))
    for source, backup, original, result, _ in staged:
        backup.parent.mkdir(parents=True, exist_ok=True)
        if not backup.exists(): backup.write_bytes(original)
        if source.read_bytes() != result: source.write_bytes(result)
    return [record for _, _, _, _, record in staged]
