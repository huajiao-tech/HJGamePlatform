"""Versioned game definitions and an SDK-neutral Creator starter project."""
import json
from pathlib import Path
import re
import shutil
import uuid
from sdk_versions import parse as parse_sdk_version

ROOT = Path(__file__).resolve().parents[2]
RESERVED = {'main', 'resources', 'internal', 'launcher', 'start-scene'}
CORE_CAPABILITIES = {'cocos.lifecycle': 1, 'cocos.audio': 1}
ADAPTERS = {'core': CORE_CAPABILITIES, 'billiards-v1': {**CORE_CAPABILITIES, 'game.billiards.core': 1},
            'billiards-ts-v1': CORE_CAPABILITIES, 'billiards-wasm-v1': CORE_CAPABILITIES,
            'gomoku-v1': {**CORE_CAPABILITIES, 'game.gomoku.session': 1}}


def strict_json(raw):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value: raise ValueError('Duplicate JSON field: ' + key)
            value[key] = item
        return value
    try:
        if isinstance(raw, bytes): raw = raw.decode('utf-8', errors='strict')
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(ValueError('Non-finite JSON number')))
    except (UnicodeError, json.JSONDecodeError, RecursionError) as error:
        raise ValueError('Invalid UTF-8 JSON') from error


def game_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', value) or value in RESERVED:
        raise ValueError('Use a non-reserved lowercase gameId (letters, digits and hyphens)')
    return value


def relative_file(root, value):
    if not isinstance(value, str) or not value or '\\' in value or Path(value).is_absolute() or any(p in ('', '.', '..') for p in value.split('/')):
        raise ValueError('Expected a safe project-relative path')
    path = root / value
    if any(p.is_symlink() for p in (path, *path.parents)) or not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError('Project file is missing, symlinked or outside the project: ' + value)
    return path


INDEPENDENT_FIELDS = {'gameId', 'version', 'entryScene', 'minSdkVersion'}


def is_independent(definition):
    # The serialized profile, not its version floor, selects the export chain.
    # A historical full config with minSdkVersion=0.4.1 remains historical.
    return (isinstance(definition, dict) and INDEPENDENT_FIELDS <= set(definition)
            and set(definition) <= INDEPENDENT_FIELDS | {'packageFormat'})


def load(filename):
    filename = Path(filename).resolve(strict=True)
    if filename.stat().st_size > 64 * 1024: raise ValueError('Game definition exceeds 64 KiB')
    definition = strict_json(filename.read_bytes())
    if isinstance(definition, dict) and not ({'schemaVersion', 'templateVersion', 'runtimeSourceCommit'} & set(definition)):
        if set(definition) != INDEPENDENT_FIELDS:
            raise ValueError('Independent Bundle configuration requires exactly gameId, version, entryScene and minSdkVersion')
        game_id(definition['gameId'])
        if not isinstance(definition['version'], str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', definition['version']):
            raise ValueError('Game version must be an explicit SemVer')
        if parse_sdk_version(definition['minSdkVersion']) < (0, 4, 1):
            raise ValueError('Independent Bundle requires minSdkVersion >= 0.4.1; use a pinned legacy profile for 0.3.5')
        scene = relative_file(filename.parent, definition['entryScene'])
        if not definition['entryScene'].startswith('assets/') or scene.suffix != '.scene' or (not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', scene.stem) or scene.stem in ('.','..')):
            raise ValueError('Entry scene must be a named .scene inside assets/')
        package = strict_json(relative_file(filename.parent, 'package.json').read_bytes())
        if package.get('creator', {}).get('version') != '3.8.8':
            raise ValueError('The independent Bundle consumer range currently supports Creator 3.8.8 only')
        return definition
    expected = {'schemaVersion', 'templateVersion', 'gameId', 'version', 'entryScene', 'runtimeSourceCommit'}
    if not isinstance(definition, dict) or set(definition) - {'adapter', 'requiredCapabilities', 'minSdkVersion', 'packageFormat', 'targets'} != expected:
        raise ValueError('Game definition fields differ from schema version 1')
    adapter = definition.get('adapter', 'core')
    if not isinstance(adapter, str) or adapter not in ADAPTERS: raise ValueError('Unknown reviewed game adapter')
    if adapter in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1') and definition['gameId'] != 'billiards':
        raise ValueError('The reviewed billiards adapter is restricted to billiards')
    if adapter == 'gomoku-v1' and definition['gameId'] != 'gomoku':
        raise ValueError('The reviewed gomoku adapter is restricted to gomoku')
    if type(definition['schemaVersion']) is not int or definition['schemaVersion'] != 1 or type(definition['templateVersion']) is not int or definition['templateVersion'] != 1:
        raise ValueError('Unsupported game/template schema version')
    game_id(definition['gameId'])
    if not isinstance(definition['version'], str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', definition['version']):
        raise ValueError('Game version must be an explicit SemVer')
    if not isinstance(definition['runtimeSourceCommit'], str) or not re.fullmatch('[a-f0-9]{40}', definition['runtimeSourceCommit']):
        raise ValueError('Pin an exact published Runtime source commit')
    if 'minSdkVersion' in definition: parse_sdk_version(definition['minSdkVersion'])
    if definition.get('packageFormat', 'legacy') not in ('legacy', 'sdk-versioned'):
        raise ValueError('Unknown resource package format')
    targets = definition.get('targets', {})
    if not isinstance(targets, dict) or set(targets) - {'android', 'ios', 'harmony'}:
        raise ValueError('Unknown resource target')
    for platform, target in targets.items():
        if not isinstance(target, dict) or set(target) != {'runtimeSourceCommit'} or not isinstance(target['runtimeSourceCommit'], str) or not re.fullmatch('[a-f0-9]{40}', target['runtimeSourceCommit']):
            raise ValueError('Target overrides may only pin an exact Runtime source commit')
    scene = relative_file(filename.parent, definition['entryScene'])
    if not definition['entryScene'].startswith('assets/') or scene.suffix != '.scene': raise ValueError('Entry scene must be inside assets/')
    # Legacy Apple packaging metadata; Android never uses these for admission.
    capabilities = definition.get('requiredCapabilities', [{'id': k, 'apiVersion': v} for k, v in ADAPTERS[adapter].items()])
    if not isinstance(capabilities, list) or not capabilities: raise ValueError('Declare required capabilities')
    seen = set()
    for item in capabilities:
        if not isinstance(item, dict) or set(item) != {'id', 'apiVersion'} or not isinstance(item['id'],str) or item['id'] in seen or type(item['apiVersion']) is not int:
            raise ValueError('Invalid or duplicate capability')
        if ADAPTERS[adapter].get(item['id']) != item['apiVersion']:
            raise ValueError('This starter supports Core capabilities only; Native games require an explicit reviewed adapter')
        seen.add(item['id'])
    if 'cocos.lifecycle' not in seen: raise ValueError('Lifecycle capability is mandatory')
    if adapter in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1'):
        if seen != set(ADAPTERS[adapter]) or definition['entryScene'] != 'assets/scenes/EmbeddingProbe.scene':
            raise ValueError('Billiards requires its reviewed scene and exact capability set')
        relative_file(filename.parent, 'assets/scripts/DynamicGameHost.ts')
    if adapter == 'gomoku-v1':
        if seen != set(ADAPTERS[adapter]) or definition['entryScene'] != 'assets/scenes/Gomoku.scene':
            raise ValueError('Gomoku requires its reviewed scene and exact capability set')
        relative_file(filename.parent, 'assets/scripts/Host.ts')
    package = strict_json(relative_file(filename.parent, 'package.json').read_bytes())
    if package.get('creator', {}).get('version') != '3.8.8': raise ValueError('Creator must match the published Runtime (3.8.8)')
    return definition


def for_platform(definition, platform):
    if platform not in ('android', 'ios', 'harmony'): raise ValueError('Unsupported SDK target')
    result = dict(definition)
    targets = result.pop('targets', {})
    result.update(targets.get(platform, {}))
    return result


def initialize(directory, identity, runtime_commit=None, minimum=None):
    game_id(identity)
    independent = minimum is not None and parse_sdk_version(minimum) >= (0, 4, 1)
    if minimum is not None and not independent and minimum != '0.3.5':
        raise ValueError('Choose the supported historical floor 0.3.5 or a new SDK >= 0.4.1')
    if independent and runtime_commit is not None:
        raise ValueError('Independent Bundle initialization does not take --runtime')
    if not independent and (not isinstance(runtime_commit, str) or not re.fullmatch('[a-f0-9]{40}', runtime_commit)):
        raise ValueError('The 0.3.5 legacy profile requires an exact published Runtime commit; choose --min-sdk-version explicitly')
    directory = Path(directory)
    if directory.exists(): raise ValueError('Refusing to overwrite an existing game project')
    directory.parent.mkdir(parents=True, exist_ok=True)
    directory.mkdir()
    template = ROOT / 'templates/game-v1'
    shutil.copytree(template, directory, dirs_exist_ok=True)
    (directory / 'hjgame').chmod(0o755)
    definition = dict(schemaVersion=1, templateVersion=1, gameId=identity, version='0.1.0',
                      entryScene='assets/scenes/Main.scene', minSdkVersion='0.4.1', packageFormat='legacy',
                      runtimeSourceCommit=runtime_commit)
    if independent:
        definition = dict(gameId=identity, version='0.1.0', entryScene='assets/scenes/Main.scene', minSdkVersion=minimum)
    elif minimum == '0.3.5':
        definition.pop('minSdkVersion')
    config = directory / 'game.config.json'
    config.write_text(json.dumps(definition, ensure_ascii=False, indent=2) + '\n')
    package = dict(name=identity, version='0.1.0', private=True, uuid=str(uuid.uuid4()), creator={'version': '3.8.8'},
                   scripts={'test': 'node --test tests/*.test.cjs'}, devDependencies={'typescript': '5.9.3'})
    (directory / 'package.json').write_text(json.dumps(package, indent=2) + '\n')
    lock = strict_json((directory / 'package-lock.json').read_bytes())
    lock['name'] = identity; lock['packages']['']['name'] = identity
    (directory / 'package-lock.json').write_text(json.dumps(lock, indent=2) + '\n')
    return config
