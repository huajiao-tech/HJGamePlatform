"""Build metadata for reviewed Native contracts; not a new wire protocol.

The SDK builder derives this from its pinned sources, verifies the compiled
Capability contains the computation identity, and records contracts beside artifact hashes.
Game tooling also compares metadata to the immutable target source proof.
"""
import hashlib
import json
import re

BRIDGE = 'android/runtime/src/main/cpp/EmbeddedGame.cpp'
REQUIRED_COMMANDS = frozenset(range(34, 39))


def describe_websocket(read, platform):
    """Source-bound SDK build metadata, never a client wire capability."""
    cmake = 'android/cocos-core/CMakeLists.txt' if platform == 'android' else 'ios/sdk/Dynamic/CMakeLists.txt'
    sources = [cmake]
    if b'Core requires Cocos WebSocket' not in read(cmake):
        raise ValueError('Runtime lacks standard Cocos WebSocket; build and pin a new SDK before updating game resources')
    if platform == 'ios':
        sources += ['scripts/prepare-ios-dynamic.py', 'ios/sdk/Dynamic/engine-inputs.json']
    else:
        sources += ['scripts/prepare-embedded-adapter.py', 'toolchain.lock.json']
    return dict(schemaVersion=1, apiVersion=1, sources={name: hashlib.sha256(read(name)).hexdigest() for name in sources})


def verify_websocket(read, platform, contract):
    if not isinstance(contract, dict) or contract.get('apiVersion') != 1:
        raise ValueError('Game resources require standard Cocos WebSocket; build and pin a new SDK before updating resources')
    if contract != describe_websocket(read, platform):
        raise ValueError('WebSocket contract differs from the immutable Runtime source')


def describe(read):
    identity = json.loads(read('core/simulation-id.json'))
    value = identity.get('simulationId', '')
    if not re.fullmatch(r'sim-[a-f0-9]{64}', value): raise ValueError('Invalid Native computation identity')
    digest = hashlib.sha256()
    for name in identity['inputs']:
        digest.update(name.encode() + b'\0' + read(name) + b'\0')
    if value != 'sim-' + digest.hexdigest(): raise ValueError('Stale Native computation identity')
    bridge = read(BRIDGE)
    return dict(schemaVersion=1, simulationId=value, bridgeSourceSha256=hashlib.sha256(bridge).hexdigest(),
                commands=sorted({int(number) for number in re.findall(rb'command\s*==\s*(\d+)', bridge)}))


def verify_binary(data, contract):
    if contract['simulationId'].encode() not in data:
        raise ValueError('Compiled Capability does not contain its declared computation identity')


def verify_game(directory, definition, contract):
    if definition.get('adapter') != 'billiards-v1': return
    if not isinstance(contract, dict) or contract.get('schemaVersion') != 1:
        raise ValueError('Billiards Native contract missing; c07 cannot run the current game. Build a matching SDK first')
    commands = contract.get('commands')
    if not isinstance(commands, list) or any(type(number) is not int for number in commands) or not REQUIRED_COMMANDS.issubset(commands):
        raise ValueError('Billiards Native contract lacks prediction commands 34–38; build a matching SDK')
    source = (directory / 'assets/scripts/SimulationIdentity.ts').read_text()
    match = re.search(r'export const SIMULATION_ID = "(sim-[a-f0-9]{64})";', source)
    if match is None or match.group(1) != contract.get('simulationId'):
        raise ValueError('Game and Native computation identities differ; do not publish this combination')
