#!/usr/bin/env python3
"""Audit delivered iOS binaries and source inventory; does not certify device/E2E behavior."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
import ios_signing

from ios_artifact import (FRAMEWORKS, check_metadata, directory, inside, inspect_macho,
                          manifest_identity, read_json, relative_name, require, resource_inventory,
                          validate_bundle, validate_framework, walk_files)


def run(*command):
    return subprocess.check_output(command, text=True, stderr=subprocess.STDOUT).strip()


def validate_host_archive(archive, package, names, identity, reports):
    """Check the actual embedded code/resources; Xcode may remove Headers/Modules."""
    import plistlib
    archive = archive.resolve()
    info = plistlib.loads(inside(archive, 'Info.plist').read_bytes())
    application = info.get('ApplicationProperties', {}).get('ApplicationPath')
    relative = relative_name(application)
    require(len(relative.parts) == 2 and relative.parts[0] == 'Applications' and
                  relative.suffix == '.app', 'Host archive must contain an iOS application')
    app = archive / 'Products' / relative
    directory(app)
    walk_files(app)
    app_info = plistlib.loads(inside(app, 'Info.plist').read_bytes())
    executable = app_info.get('CFBundleExecutable')
    require(app_info.get('CFBundlePackageType') == 'APPL' and isinstance(executable, str) and
                  len(relative_name(executable).parts) == 1, 'Invalid host application bundle')
    inside(app, executable)
    embedded = directory(app / 'Frameworks')
    result = {}
    for name in names:
        framework = embedded / f'{name}.framework'
        directory(framework)
        inside(framework, 'Info.plist')
        binary = inspect_macho(inside(framework, name))
        expected = reports[name]['device']
        for key in ('uuid', 'architecture', 'platform', 'minimumOS', 'installName', 'dependencies'):
            require(binary[key] == expected[key], f'{name}: host embedded {key} differs from SDK')
        metadata = validate_bundle(framework, name, 'device', binary, identity, embedded=True)
        original = package / f'{name}.xcframework/ios-arm64/{name}.framework'
        require(resource_inventory(framework) == resource_inventory(original),
                      f'{name}: host embedded resources differ from SDK')
        run('codesign', '--verify', '--strict', str(framework))
        result[name] = {'uuid': binary['uuid'], 'bundle': metadata, 'signature': 'VERIFIED'}
    run('codesign', '--verify', '--strict', str(app))
    return {'path': str(archive), 'application': str(relative), 'frameworks': result,
            'organizerValidation': 'NOT_PERFORMED_BY_THIS_TOOL'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path, required=True)
    parser.add_argument('--target', choices=['device', 'simulator', 'both'], default='both')
    parser.add_argument('--supplier-team-id', help='Optional expected Apple Team ID; defaults to this package build record')
    parser.add_argument('--error-catalog', action='store_true', help='Require the new compiled error catalog in every platform slice')
    parser.add_argument('--host-archive', type=Path, help='Also verify SDK frameworks actually embedded in a signed device App archive')
    args = parser.parse_args()
    if args.host_archive and args.target == 'simulator':
        parser.error('--host-archive requires a device audit')
    if args.supplier_team_id and not re.fullmatch(r'[A-Z0-9]{10}', args.supplier_team_id):
        parser.error('Invalid Apple Team ID')
    root = args.package.resolve()
    manifest = read_json(root, 'manifest.json')
    if manifest.get('trackedSourceDirty') is not False or manifest.get('platform') != 'ios':
        raise ValueError('Clean iOS distribution manifest required')
    identity = manifest_identity(manifest)
    files = manifest['files']
    if set(walk_files(root)) - {'manifest.json'} != set(files):
        raise ValueError('Artifact inventory differs from package')
    for name, record in files.items():
        check_metadata(inside(root, name), record, name)
    toolchain=read_json(root, 'build-toolchain.json')
    if manifest.get('variant') == 'release' and toolchain.get('buildAction') != 'archive':
        raise ValueError('Release SDK must be built using xcodebuild archive')
    signing=toolchain.get('supplierSignature')
    if manifest.get('variant') == 'release' and not isinstance(signing, dict):
        raise ValueError('Release SDK requires a recorded supplier signature')
    recorded_team=signing.get('teamIdentifier') if isinstance(signing,dict) else None
    if isinstance(signing,dict) and (not isinstance(recorded_team,str) or not re.fullmatch(r'[A-Z0-9]{10}',recorded_team)):
        raise ValueError('Invalid recorded Apple signing Team ID')
    team=args.supplier_team_id or recorded_team
    certificate=signing.get('certificateSHA256') if isinstance(signing,dict) else None
    if manifest.get('variant') == 'release' and certificate is None:
        raise ValueError('Release SDK requires a recorded signing certificate fingerprint')
    if certificate is not None and (not isinstance(certificate,str) or not re.fullmatch(r'[0-9a-f]{64}',certificate)):
        raise ValueError('Invalid recorded Apple signing certificate fingerprint')
    if args.supplier_team_id and recorded_team and args.supplier_team_id!=recorded_team:
        raise ValueError('Package signing team differs from the expected Apple Team ID')
    frameworks = {}
    targets = {'device', 'simulator'} if args.target == 'both' else {args.target}
    names = list(FRAMEWORKS)
    expected_packages = {f'{name}.xcframework' for name in names}
    if {path.name for path in root.glob('*.xcframework')} != expected_packages:
        raise ValueError('The standalone iOS SDK must contain exactly the four V2 XCFrameworks')
    for name in names:
        package = root / f'{name}.xcframework'
        import plistlib
        info = plistlib.loads(inside(package, 'Info.plist').read_bytes())
        found = {}
        for item in info['AvailableLibraries']:
            if item.get('SupportedPlatform') != 'ios' or item.get('SupportedPlatformVariant') not in (None, 'simulator'):
                raise ValueError(f'Unexpected platform in {package}')
            target = 'simulator' if item.get('SupportedPlatformVariant') else 'device'
            if target in found or item.get('SupportedArchitectures') != ['arm64'] or item.get('LibraryPath') != f'{name}.framework':
                raise ValueError(f'Invalid XCFramework slice in {package}')
            identifier = item['LibraryIdentifier']
            if len(relative_name(identifier).parts) != 1:
                raise ValueError('Invalid XCFramework library identifier')
            found[target] = identifier
        if not targets <= set(found):
            raise ValueError(f'Missing {sorted(targets - set(found))} slices in {package}')
        report = {}
        for target in sorted(targets):
            identifier = found[target]
            framework = package / identifier / f'{name}.framework'
            symbols = inside(package, f'{identifier}/dSYMs/{name}.framework.dSYM/Contents/Resources/DWARF/{name}')
            binary = inside(framework, name)
            report[target] = validate_framework(framework, symbols, name, target, identity)
            record = toolchain.get('frameworks', {}).get(name, {}).get(target, {})
            if record.get('uuid') != report[target]['uuid']:
                raise ValueError(f'{name} {target}: archive/build UUID differs from delivered framework')
            if record.get('resources') != report[target]['resources']:
                raise ValueError(f'{name} {target}: archive/build resources differ from delivered framework')
            if name != 'HJGameCore' and re.search(r'__ZN2cc', run('xcrun', 'nm', '-gU', str(binary))):
                raise ValueError(f'Duplicate Cocos engine in {name}')
            report[target]['sha256'] = hashlib.sha256(binary.read_bytes()).hexdigest()
        if team:
            report['supplierSignature'] = ios_signing.verify_xcframework(package, team, certificate)
        frameworks[name] = report
    if args.error_catalog:
        from hjgame.errors import verify_artifact
        verify_artifact(root, 'ios')
    host = validate_host_archive(args.host_archive, root, names, identity, frameworks) if args.host_archive else None
    print(json.dumps({'scope': 'inventory, framework metadata/interfaces/resources, actual Mach-O platform/minimum OS, dSYM UUID, privacy structure, single engine',
                      'sourceCommit': manifest['sourceCommit'], 'target': args.target, 'frameworks': frameworks,
                      'supplierSignature': 'VERIFIED' if team else 'NOT_CHECKED',
                      'dependencyDeploymentTargetGate': 'linker warnings treated as errors' if read_json(root, 'build-toolchain.json').get('linkerWarningsAsErrors') is True else 'NOT_CHECKED; dylib minimum OS alone does not prove static dependency compatibility',
                      'hostArchive': host or 'NOT_CHECKED; pass --host-archive with the final signed App archive',
                      'deviceAcceptance': 'NOT_RUN_BY_AUDIT'}, indent=2))


if __name__ == '__main__':
    main()
