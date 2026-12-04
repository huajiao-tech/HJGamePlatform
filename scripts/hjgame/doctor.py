"""Read-only prerequisites. Never installs or upgrades a machine tool."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
from . import project
from .creator import executable as creator_executable
from .devices import hdc_executable


def inspect(config, platforms):
    creator = creator_executable()
    directory = Path(config).resolve().parent
    issues, tools = [], {}
    node = os.environ.get('HJGAME_NODE', shutil.which('node') or '')
    if node:
        version = subprocess.check_output([node, '--version'], text=True).strip()
        tools['node'] = {'path': node, 'version': version}
        if not version.startswith('v20.'): issues.append('Use locked Node 20 (HJGAME_NODE); system defaults are not changed')
    else: issues.append('Node 20 is missing')
    info = creator.parents[1] / 'Info.plist'
    version = plistlib.loads(info.read_bytes()).get('CFBundleShortVersionString') if info.is_file() else None
    tools['creator'] = {'path': str(creator), 'version': version}
    if version != '3.8.8': issues.append('Creator must be exactly 3.8.8')
    package = directory / 'node_modules/typescript/package.json'
    if not package.is_file() or project.strict_json(package.read_bytes()).get('version') != '5.9.3':
        issues.append('Run npm ci --ignore-scripts in the game project (TypeScript 5.9.3)')
    for platform, executable in [('android', 'adb'), ('ios', 'xcrun'), ('harmony', 'hdc')]:
        if platform in platforms:
            path = hdc_executable() if platform == 'harmony' else shutil.which(executable)
            if platform == 'harmony' and path and not Path(path).is_file(): path = None
            tools[executable] = path
            if not path: issues.append('Missing platform tool: ' + executable)
    return {'tools': tools, 'issues': issues, 'automaticInstall': False}
