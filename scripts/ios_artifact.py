"""Portable Mach-O checks for the repository's thin arm64 iOS frameworks.

Reads binary load commands, never trusts XCFramework labels as platform proof.
Signature authenticity remains a separate codesign check on macOS.
"""
import json
import plistlib
import stat
import struct
import uuid
import re
import hashlib
from pathlib import PurePosixPath


FRAMEWORK_IDENTIFIERS = {
    'HJGameCore': 'dev.gameplatform.core',
    'HJBilliardsCapability': 'dev.gameplatform.billiards',
    'HJGomokuCapability': 'dev.gameplatform.gomoku',
    'GamePlatformV2': 'dev.gameplatform.platform',
}
FRAMEWORKS = tuple(FRAMEWORK_IDENTIFIERS)
SWIFT_FRAMEWORKS = frozenset(('HJGameCore',))
RESOURCE_BUNDLES = {'HJGameCore': 'HJGameLauncher.bundle'}
SHA256 = re.compile(r'[0-9a-f]{64}\Z')
SDK_VERSION = re.compile(r'(?:0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,2})\Z')


def sdk_identity(release, distribution):
    require(isinstance(release, str) and SDK_VERSION.fullmatch(release), 'Invalid SDK version')
    require(isinstance(distribution, str) and
            re.fullmatch(re.escape(release) + r'-[1-9][0-9]*', distribution),
            'SDK distribution version must extend VERSION with a positive candidate')
    return {'sdkVersion': release, 'sdkDistributionVersion': distribution,
            'bundleVersion': distribution[len(release) + 1:]}


def manifest_identity(manifest):
    identity = sdk_identity(manifest.get('sdkVersion'), manifest.get('sdkDistributionVersion'))
    require(manifest.get('bundleVersion') == identity['bundleVersion'],
            'SDK manifest bundleVersion differs from distribution candidate')
    return identity


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f'Duplicate JSON key: {key}')
        result[key] = value
    return result


def parse_json(data, label):
    try:
        return json.loads(data, object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f'Invalid JSON in {label}: {error}') from error


def relative_name(value):
    require(isinstance(value, str) and value and '\\' not in value and '\0' not in value,
            f'Unsafe relative path: {value!r}')
    path = PurePosixPath(value)
    require(not path.is_absolute() and value == str(path) and all(part not in ('', '.', '..') for part in value.split('/')),
            f'Unsafe relative path: {value!r}')
    return path


def regular_file(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError as error:
        raise ValueError(f'Missing file: {path}') from error
    require(stat.S_ISREG(mode), f'Not a regular file (symlink forbidden): {path}')
    return path


def directory(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError as error:
        raise ValueError(f'Missing directory: {path}') from error
    require(stat.S_ISDIR(mode), f'Not a directory (symlink forbidden): {path}')
    return path


def inside(root, name):
    relative = relative_name(name)
    current = directory(root)
    for part in relative.parts[:-1]:
        current = directory(current / part)
    return regular_file(current / relative.parts[-1])


def walk_files(root):
    directory(root)
    result = []
    def visit(folder):
        for child in sorted(folder.iterdir()):
            mode = child.lstat().st_mode
            if stat.S_ISDIR(mode):
                visit(child)
            elif stat.S_ISREG(mode):
                result.append(child.relative_to(root).as_posix())
            else:
                raise ValueError(f'Symlink or special file forbidden: {child}')
    visit(root)
    return result


def metadata(path):
    digest = hashlib.sha256()
    size = 0
    with regular_file(path).open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            size += len(block)
            digest.update(block)
    return {'bytes': size, 'sha256': digest.hexdigest()}


def check_metadata(path, record, label):
    require(isinstance(record, dict) and set(record) == {'bytes', 'sha256'} and
            type(record['bytes']) is int and record['bytes'] >= 0 and
            isinstance(record['sha256'], str) and SHA256.fullmatch(record['sha256']),
            f'Invalid hash record for {label}')
    require(metadata(path) == record, f'Hash or size mismatch for {label}')


def read_json(root, name):
    return parse_json(inside(root, name).read_bytes(), name)


def version(value):
    return (value >> 16, (value >> 8) & 255, value & 255)


def inspect_macho(path, *, symbols=False):
    require(path.is_file(), f'Missing file: {path}')
    with path.open('rb') as source:
        header = source.read(32)
        require(len(header) == 32, f'Truncated Mach-O: {path}')
        magic, cpu, _, kind, count, size, _, _ = struct.unpack('<8I', header)
        require(magic == 0xFEEDFACF and cpu == 0x0100000C,
                f'Thin arm64 Mach-O required: {path}')
        require(kind == (10 if symbols else 6), f'Unexpected Mach-O type: {path}')
        require(0 < count <= 4096 and count * 8 <= size <= 4 * 1024 * 1024,
                f'Invalid Mach-O load command table: {path}')
        commands = source.read(size)
    require(len(commands) == size, f'Truncated Mach-O load commands: {path}')
    result = {'architecture': 'arm64', 'type': 'dSYM' if symbols else 'dynamic',
              'uuid': None, 'platform': None, 'minimumOS': None,
              'sdk': None, 'installName': None, 'dependencies': [], 'hasCodeSignature': False}
    cursor = 0
    for _ in range(count):
        require(cursor + 8 <= size, f'Truncated Mach-O command: {path}')
        command, length = struct.unpack_from('<2I', commands, cursor)
        require(length >= 8 and length % 8 == 0 and cursor + length <= size,
                f'Invalid Mach-O command size: {path}')
        data = commands[cursor:cursor + length]
        if command == 0x1B:  # LC_UUID
            require(length == 24 and result['uuid'] is None, f'Invalid Mach-O UUID: {path}')
            result['uuid'] = str(uuid.UUID(bytes=data[8:24])).upper()
        elif command == 0x32:  # LC_BUILD_VERSION
            require(length >= 24 and result['platform'] is None, f'Invalid build version: {path}')
            platform, minimum, sdk, tools = struct.unpack_from('<4I', data, 8)
            require(24 + tools * 8 <= length, f'Invalid build tools: {path}')
            result.update(platform=platform, minimumOS=version(minimum), sdk=version(sdk))
        elif command == 0x25:  # LC_VERSION_MIN_IPHONEOS (legacy device binary)
            require(length == 16 and result['platform'] is None, f'Invalid minimum OS: {path}')
            minimum, sdk = struct.unpack_from('<2I', data, 8)
            result.update(platform=2, minimumOS=version(minimum), sdk=version(sdk))
        elif command in (0xD, 0xC, 0x80000018, 0x8000001F, 0x80000023):
            require(length >= 24, f'Invalid dylib command: {path}')
            offset = struct.unpack_from('<I', data, 8)[0]
            require(24 <= offset < length and b'\0' in data[offset:], f'Invalid dylib path: {path}')
            name = data[offset:].split(b'\0', 1)[0].decode('utf-8')
            if command == 0xD:
                require(result['installName'] is None, f'Duplicate install name: {path}')
                result['installName'] = name
            else:
                result['dependencies'].append(name)
        elif command == 0x1D:
            require(length == 16, f'Invalid code signature command: {path}')
            result['hasCodeSignature'] = True
        cursor += length
    require(cursor == size and result['uuid'], f'Invalid Mach-O UUID/table: {path}')
    if not symbols:
        require(result['platform'] is not None and result['minimumOS'] is not None,
                f'Missing Mach-O deployment target: {path}')
    return result


def validate_bundle(framework, name, target, binary, identity=None, *, embedded=False):
    info = plistlib.loads((framework / 'Info.plist').read_bytes())
    require(isinstance(info, dict), f'{name} {target}: invalid framework plist')
    for key in ('CFBundleIdentifier', 'CFBundleName', 'CFBundleExecutable', 'CFBundlePackageType',
                'CFBundleDevelopmentRegion', 'CFBundleInfoDictionaryVersion',
                'CFBundleShortVersionString', 'CFBundleVersion', 'MinimumOSVersion',
                'DTPlatformName', 'DTPlatformVersion', 'DTPlatformBuild', 'DTSDKName', 'DTSDKBuild',
                'DTXcode', 'DTXcodeBuild', 'DTCompiler', 'BuildMachineOSBuild'):
        value = info.get(key)
        require(isinstance(value, str) and value.strip() and '$(' not in value and '${' not in value,
                f'{name} {target}: missing or invalid plist key {key}')
    require(info['CFBundleExecutable'] == name and info['CFBundleName'] == name and
            info['CFBundlePackageType'] == 'FMWK' and info['CFBundleInfoDictionaryVersion'] == '6.0',
            f'{name} {target}: invalid framework bundle')
    require(re.fullmatch(r'[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+', info['CFBundleIdentifier']),
            f'{name} {target}: invalid bundle identifier')
    if name in FRAMEWORK_IDENTIFIERS:
        require(info['CFBundleIdentifier'] == FRAMEWORK_IDENTIFIERS[name],
                f'{name} {target}: unexpected bundle identifier')
    require(SDK_VERSION.fullmatch(info['CFBundleShortVersionString']),
            f'{name} {target}: invalid CFBundleShortVersionString')
    require(re.fullmatch(r'[1-9][0-9]*', info['CFBundleVersion']),
            f'{name} {target}: invalid CFBundleVersion')
    if identity is not None:
        require(info['CFBundleShortVersionString'] == identity['sdkVersion'] and
                info['CFBundleVersion'] == identity['bundleVersion'],
                f'{name} {target}: bundle versions differ from SDK manifest')
    platform, sdk = {'device': ('iPhoneOS', 'iphoneos'),
                     'simulator': ('iPhoneSimulator', 'iphonesimulator')}[target]
    require(info.get('CFBundleSupportedPlatforms') == [platform] and info['DTPlatformName'] == sdk and
            info['DTSDKName'] == sdk + info['DTPlatformVersion'],
            f'{name} {target}: plist platform differs from binary')
    require(re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,2}', info['MinimumOSVersion']),
            f'{name} {target}: invalid MinimumOSVersion')
    minimum = tuple(int(part) for part in info['MinimumOSVersion'].split('.'))
    require((minimum + (0, 0))[:3] == binary['minimumOS'],
            f'{name} {target}: plist minimum OS differs from binary')
    sdk_version = tuple(int(part) for part in info['DTPlatformVersion'].split('.'))
    require((sdk_version + (0, 0))[:3] == binary['sdk'],
            f'{name} {target}: plist SDK version differs from binary')
    if not embedded:
        headers = [f'{name}.h']
        for header in headers:
            require((framework / 'Headers' / header).is_file(), f'{name} {target}: missing public header {header}')
        modulemap = framework / 'Modules/module.modulemap'
        require(modulemap.is_file() and re.search(r'framework\s+module\s+' + re.escape(name) + r'\s*\{',
                                                modulemap.read_text()),
                f'{name} {target}: missing or invalid module.modulemap')
        if name in SWIFT_FRAMEWORKS:
            triple = 'arm64-apple-ios' + ('-simulator' if target == 'simulator' else '')
            modules = framework / 'Modules' / f'{name}.swiftmodule'
            require((modules / f'{triple}.swiftinterface').is_file() and
                    (framework / 'Headers' / f'{name}-Swift.h').is_file(),
                    f'{name} {target}: missing Swift distribution interface/header')
    require((framework / 'PrivacyInfo.xcprivacy').is_file(), f'Missing file: {framework}/PrivacyInfo.xcprivacy')
    validate_privacy(framework / 'PrivacyInfo.xcprivacy')
    bundle = RESOURCE_BUNDLES.get(name)
    if bundle:
        required = ['main.js']
        for relative in required:
            require((framework / bundle / relative).is_file(), f'Missing file: {framework}/{bundle}/{relative}')
    return {key: info[key] for key in ('CFBundleIdentifier', 'CFBundleName', 'CFBundleShortVersionString',
                                      'CFBundleVersion', 'MinimumOSVersion', 'DTSDKName', 'DTXcodeBuild')}


def resource_inventory(framework):
    files = [framework / 'PrivacyInfo.xcprivacy']
    for bundle in framework.glob('*.bundle'):
        files.extend(sorted(path for path in bundle.rglob('*') if path.is_file()))
    return {str(path.relative_to(framework)): hashlib.sha256(path.read_bytes()).hexdigest() for path in files}


def validate_framework(framework, symbols, name, target, identity=None):
    binary = inspect_macho(framework / name)
    require(binary['platform'] == {'device': 2, 'simulator': 7}[target],
            f'{name} {target}: binary platform differs from XCFramework metadata')
    require((0, 0, 0) < binary['minimumOS'] <= (15, 0, 0),
            f'{name} {target}: binary requires iOS {binary["minimumOS"]}, expected <= 15.0')
    require(binary['installName'] == f'@rpath/{name}.framework/{name}',
            f'{name} {target}: nonportable install name')
    sdk_dependencies = {f'@rpath/{framework}.framework/{framework}' for framework in FRAMEWORKS}
    for dependency in binary['dependencies']:
        require(dependency.startswith(('/System/Library/', '/usr/lib/')) or
                dependency in sdk_dependencies or
                re.fullmatch(r'@rpath/libswift[A-Za-z0-9_]+\.dylib', dependency),
                f'{name} {target}: dependency outside the standalone SDK: {dependency}')
    symbol = inspect_macho(symbols, symbols=True)
    require(symbol['uuid'] == binary['uuid'], f'{name} {target}: dSYM UUID mismatch')
    symbol_info = symbols.parents[2] / 'Info.plist'
    require(symbol_info.is_file(), f'Missing file: {symbol_info}')
    symbol_bundle = plistlib.loads(symbol_info.read_bytes())
    require(symbol_bundle.get('CFBundlePackageType') == 'dSYM', f'{name} {target}: invalid dSYM bundle')
    if identity is not None:
        require(symbol_bundle.get('CFBundleIdentifier') == 'com.apple.xcode.dsym.' + FRAMEWORK_IDENTIFIERS[name] and
                symbol_bundle.get('CFBundleShortVersionString') == identity['sdkVersion'] and
                symbol_bundle.get('CFBundleVersion') == identity['bundleVersion'],
                f'{name} {target}: dSYM bundle identity differs from SDK manifest')
    binary['bundle'] = validate_bundle(framework, name, target, binary, identity)
    binary['resources'] = resource_inventory(framework)
    return binary


def validate_privacy(path):
    value = plistlib.loads(path.read_bytes())
    require(isinstance(value, dict) and value.get('NSPrivacyTracking') is False and
            value.get('NSPrivacyTrackingDomains') == [], f'Invalid SDK tracking declaration: {path}')
    accessed = value.get('NSPrivacyAccessedAPITypes')
    collected = value.get('NSPrivacyCollectedDataTypes')
    require(isinstance(accessed, list) and isinstance(collected, list), f'Incomplete privacy manifest: {path}')
    seen = set()
    for item in accessed:
        require(isinstance(item, dict), f'Invalid accessed API declaration: {path}')
        category = item.get('NSPrivacyAccessedAPIType')
        reasons = item.get('NSPrivacyAccessedAPITypeReasons')
        require(isinstance(category, str) and category.startswith('NSPrivacyAccessedAPICategory') and
                category not in seen and isinstance(reasons, list) and reasons and
                all(isinstance(reason, str) and re.fullmatch(r'[A-F0-9]{4}\.\d+', reason) for reason in reasons),
                f'Invalid accessed API reasons: {path}')
        seen.add(category)
    seen = set()
    for item in collected:
        require(isinstance(item, dict), f'Invalid collected data declaration: {path}')
        category = item.get('NSPrivacyCollectedDataType')
        purposes = item.get('NSPrivacyCollectedDataTypePurposes')
        require(isinstance(category, str) and category.startswith('NSPrivacyCollectedDataType') and category not in seen and
                type(item.get('NSPrivacyCollectedDataTypeLinked')) is bool and item.get('NSPrivacyCollectedDataTypeTracking') is False and
                isinstance(purposes, list) and purposes and all(isinstance(purpose, str) and purpose.startswith('NSPrivacyCollectedDataTypePurpose') for purpose in purposes),
                f'Invalid collected data purposes: {path}')
        seen.add(category)
    return value
