"""Small explicit entry point; local development never invokes release operations."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from . import project, runtime, workspace
from .creator import executable as creator_executable


def default_demo_host(platform):
    if platform == 'harmony':
        return 'dev.gameplatform.demo.harmony'
    if platform == 'ios':
        return 'dev.gameplatform.demo'
    return 'example.hjgame.host'


def parser():
    root = argparse.ArgumentParser(prog='hjgame', description='HJGame legacy 0.3.5 / independent Cocos Bundle builds and USB-only local development')
    root.add_argument('--project', type=Path, help=argparse.SUPPRESS)
    commands = root.add_subparsers(dest='operation', required=True)
    usb = commands.add_parser('usb', help='V2 fixed-path, multi-game USB resources; no server writes')
    usb_commands = usb.add_subparsers(dest='usb_operation', required=True)
    for operation in ('push', 'list', 'mode'):
        target = usb_commands.add_parser(operation)
        target.add_argument('--device', required=True, help='Explicit android:serial, ios:UDID or harmony:serial')
        target.add_argument('--app', choices=('demo',), default='demo')
        target.add_argument('--application-id')
        if operation == 'push': target.add_argument('--package', type=Path, action='append', required=True, help='Repeat once per distinct gameId')
        if operation == 'mode': target.add_argument('--set', choices=('usb', 'network'), dest='usb_mode')
    errors = commands.add_parser('errors', help='Generate, verify or query compiled Native error definitions')
    from .errors import configure_parser
    configure_parser(errors)
    init = commands.add_parser('init', help='Create a new project without overwriting an existing directory')
    init.add_argument('--directory', type=Path, required=True); init.add_argument('--game-id', required=True)
    init.add_argument('--runtime', help='Exact published Runtime source commit for the legacy 0.3.5 export chain')
    init.add_argument('--min-sdk-version', help='Explicit minimum: 0.3.5 generates a pinned legacy profile; >=0.4.1 generates an independent Bundle profile')
    kit = commands.add_parser('kit', help='Produce a verified offline tool/SDK distribution from clean source')
    kit.add_argument('--profile', choices=('legacy','independent'), default='legacy')
    kit.add_argument('--runtime', help='Required only for legacy tool/SDK capsules')
    kit.add_argument('--sdk-root', type=Path)
    kit.add_argument('--output', type=Path, required=True)
    kit.add_argument('--platform', choices=('android', 'ios', 'harmony', 'all'), default='all',
                     help='all preserves the Android/iOS distribution; Harmony is an explicit target')
    for operation in ('doctor', 'build', 'dev', 'release'):
        command = commands.add_parser(operation)
        command.add_argument('--config', type=Path, default=Path('game.config.json'))
        if operation in ('doctor', 'build'):
            command.add_argument('--platform', choices=('android', 'ios', 'harmony', 'all', 'all-native'), default='all')
        if operation == 'build':
            command.add_argument('--package-format', choices=('legacy', 'sdk-versioned'), help='Legacy profiles keep their format; four-field independent profiles select sdk-versioned')
        if operation in ('doctor', 'build', 'dev'):
            command.add_argument('--variant', choices=('debug', 'release'), default='debug',
                                 help='Legacy: match the target SDK; independent: Creator Bundle compiler variant')
        if operation in ('doctor', 'build', 'dev'):
            command.add_argument('--sdk-root', type=Path, help='Exact SDK artifact cache root, never an alternate engine ID')
        if operation == 'dev':
            command.add_argument('--device', help='One android:serial, ios:UDID or harmony:serial; interactive use may choose and remember one')
            command.add_argument('--app', choices=('demo',), default='demo')
            command.add_argument('--application-id', help='Explicit installed Debug app identity')
            command.add_argument('--no-transfer', action='store_true', help='Build and verify a snapshot without touching a device')
            command.add_argument('--disable-local', action='store_true', help='Disable the selected app local mode without clearing shared caches; restart that app afterwards')
        if operation == 'release':
            command.add_argument('--env', choices=('test',), required=True)
            command.add_argument('--intent', type=Path, help='Resume an existing immutable local release plan')
            command.add_argument('--confirm', action='store_true', help='Explicitly allow test upload and publication after device evidence verifies')
            command.add_argument('--control', type=Path, help='Operator-controlled test executor policy')
            command.add_argument('--gate', type=Path, help='Controlled verifier signed exact Android/iOS evidence')
    return root


def main(argv=None):
    args = parser().parse_args(argv)
    if args.project and hasattr(args, 'config') and args.config == Path('game.config.json'):
        args.config = args.project / 'game.config.json'
    try:
        if args.operation in ('doctor', 'dev', 'release') and not getattr(args, 'disable_local', False):
            creator_executable()
        if args.operation == 'usb':
            from . import usb, targets
            platform, device = targets.select(args.device, Path('game.config.json'), args.app)
            app = args.application_id or default_demo_host(platform)
            cache = Path(tempfile.gettempdir()) / ('hjgame-device-locks-' + str(os.getuid()))
            with workspace.device_lock(cache, platform, device, str(project.ROOT)):
                if args.usb_operation == 'push': result = usb.push(args.package,platform,device,app,root=args.project or Path.cwd())
                elif args.usb_operation == 'mode': result = usb.mode(platform,device,app,args.usb_mode)
                else: result = usb.listing(platform,device,app)
            print(json.dumps(result,ensure_ascii=False,indent=2))
            return 0 if result.get('complete',True) else 2
        elif args.operation == 'errors':
            from .errors import command
            result = command(args)
        elif args.operation == 'init':
            result = {'config': str(project.initialize(args.directory, args.game_id, args.runtime, args.min_sdk_version).resolve())}
        elif args.operation == 'kit':
            from .kit import build
            platforms = ('android', 'ios') if args.platform == 'all' else (args.platform,)
            result = build(args.output, args.runtime, args.sdk_root, platforms, profile=args.profile)
        elif args.operation == 'doctor':
            definition = project.load(args.config)
            platforms = ('android', 'ios', 'harmony') if args.platform == 'all-native' else ('android', 'ios') if args.platform == 'all' else (args.platform,)
            targets = {}
            if project.is_independent(definition):
                if args.sdk_root is not None: raise ValueError('Independent Bundle does not consume --sdk-root')
                targets = {p: {'profile': 'independent', 'minSdkVersion': definition['minSdkVersion']} for p in platforms}
            else:
                for platform in platforms:
                    filename, sdk = runtime.sdk_manifest(definition, platform, args.variant, args.sdk_root, args.config.resolve().parent)
                    targets[platform] = {'manifest': str(filename), 'engineBuildId': sdk['engineBuildId']}
            from .doctor import inspect
            checks = inspect(args.config, platforms)
            if project.is_independent(definition):
                from . import independent
                for platform in platforms:
                    try: targets[platform]['nativeExport'] = independent.native_options(args.config.resolve(), platform)
                    except ValueError as error: checks['issues'].append(str(error))
            result = {'gameId': definition['gameId'], 'targets': targets, **checks, 'deviceChecks': 'not-performed', 'database': 'not-accessed'}
            if checks['issues']:
                print(json.dumps(result, ensure_ascii=False, indent=2))
                return 2
        elif args.operation == 'build':
            platforms = ('android', 'ios', 'harmony') if args.platform == 'all-native' else ('android', 'ios') if args.platform == 'all' else (args.platform,)
            options = {'package_format': args.package_format} if args.package_format is not None else {}
            result = runtime.export_packages(args.config,[runtime.build(args.config,p,args.variant,False,args.sdk_root,**options) for p in platforms],args.variant)
        elif args.operation == 'dev':
            from . import targets, usb
            platform, device = targets.select(args.device, args.config, args.app)
            app = args.application_id or default_demo_host(platform)
            if args.disable_local and args.no_transfer:
                raise ValueError('Disabling requires an explicit device operation, not --no-transfer')
            if not args.disable_local and not project.is_independent(project.load(args.config)):
                raise ValueError('USB development requires an independent V2 game configuration')
            cache = Path(tempfile.gettempdir()) / ('hjgame-device-locks-' + str(os.getuid()))
            with workspace.device_lock(cache, platform, device, str(args.config.resolve())):
                if args.disable_local:
                    usb.mode(platform, device, app, 'network')
                    result = {'localMode': 'disabled', 'restartRequired': False, 'nextGameEntryRequired': True, 'sharedTrustedCache': 'unchanged'}
                else:
                    record = runtime.build(args.config, platform, args.variant, True, args.sdk_root)
                    usb.inspect_package(record['package'], platform)
                    result = {'packages': [record], 'transferred': False, 'runtimeReady': 'not-verified', 'database': 'not-accessed'}
                    if not args.no_transfer:
                        result.update(usb.push([Path(record['package'])], platform, device, app, root=args.config.resolve().parent), transferred=True)
                        targets.remember(args.config, args.app, platform, device)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0 if result.get('complete', True) else 2
        else:
            from .release import trigger
            result = trigger(args.config, args.intent, args.env, confirm=args.confirm,
                control=args.control or os.environ.get('HJGAME_TEST_RELEASE_CONTROL'), gate=args.gate)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (ValueError, OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        # Command stderr may contain credentials. Report only a bounded typed failure.
        message = str(error) if isinstance(error, ValueError) else type(error).__name__ + ': operation failed; inspect the task-local diagnostic'
        print('hjgame: ' + message, file=sys.stderr)
        return 2
