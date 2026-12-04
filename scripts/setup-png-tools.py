#!/usr/bin/env python3
"""Install locked PNG tooling into work/; never install into the system Python."""
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    if (platform.system(), platform.machine()) != ('Darwin', 'arm64'):
        raise SystemExit('The locked downloads target macOS arm64. Install the same versions '
                         'for your platform and pass --pngquant/--oxipng to the optimizer.')
    lock = json.loads((ROOT / 'toolchain.lock.json').read_text())['pngOptimization']
    tools = ROOT / 'work/tools/png-tools'
    tools.mkdir(parents=True, exist_ok=True)
    for name in ('pngquant', 'oxipng'):
        entry = lock[name]
        target = tools / name
        if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == entry['binarySha256']:
            continue
        archive = tools / f"{name}-{entry['version']}.tar"
        subprocess.run(['curl', '--fail', '--location', '--proto', '=https', '--silent',
                        '--show-error', '--retry', '2', entry['macArm64Url'], '-o', str(archive)], check=True)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != entry['archiveSha256']:
            raise SystemExit(f'{name} archive checksum differs from toolchain.lock.json')
        with tarfile.open(archive) as tar:
            tar.extractall(tools / f'{name}-distribution', filter='data')
        directory = tools / f'{name}-distribution'
        executable = next(path for path in directory.rglob(name) if path.is_file())
        if hashlib.sha256(executable.read_bytes()).hexdigest() != entry['binarySha256']:
            raise SystemExit(f'{name} binary checksum differs from toolchain.lock.json')
        shutil.copy2(executable, target)
        target.chmod(0o755)
    python_directory = ROOT / 'work/tools/png-python'
    python = python_directory / 'bin/python3'
    if not python.exists():
        subprocess.run([sys.executable, '-m', 'venv', str(python_directory)], check=True)
    command = [str(python), '-m', 'pip', 'install', '--no-cache-dir', f"Pillow=={lock['pillow']['version']}"]
    certificate = Path(os.environ.get('PIP_CERT', '/etc/ssl/cert.pem'))
    if certificate.exists():
        command.extend(['--cert', str(certificate)])
    subprocess.run(command, check=True)
    print('Locked PNG tools ready in work/tools/.')


if __name__ == '__main__':
    main()
