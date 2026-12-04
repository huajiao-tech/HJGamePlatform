"""Build trust metadata and configure isolated signing for local USB development."""
import base64
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / 'content/internal/catalogidentity/catalog-signing.json'


def identity():
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value: raise ValueError('Duplicate catalog signing field')
            value[key] = item
        return value
    value = json.loads(CONFIG.read_text(), object_pairs_hook=unique)
    if set(value) != {'schemaVersion', 'keyId', 'algorithm', 'curve', 'publicKey'} or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1:
        raise ValueError('Invalid fixed catalog signing configuration')
    if value['algorithm'] != 'ECDSA_P256_SHA256' or value['curve'] != 'P-256' or not isinstance(value['keyId'], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', value['keyId']):
        raise ValueError('Invalid fixed catalog signing identity')
    public = base64.b64decode(value['publicKey'], validate=True)
    if base64.b64encode(public).decode() != value['publicKey'] or len(public) != 91 or public[:27].hex() != '3059301306072a8648ce3d020106082a8648ce3d03010703420004':
        raise ValueError('Fixed catalog key must be canonical P-256 SPKI Base64')
    return value


def trust():
    value = identity()
    return {value['keyId']: value['publicKey']}


def private_key():
    value = identity()
    path = os.environ.get('CONTENT_KEY_FILE')
    if not path:
        raise ValueError('Set CONTENT_KEY_FILE to a local USB development private key')
    key = Path(path).expanduser()
    if key.is_symlink() or not key.is_file() or key.stat().st_mode & 0o077:
        raise ValueError('Use a regular local development key readable only by its owner')
    result = subprocess.run(['openssl', 'pkey', '-in', str(key), '-passin', 'pass:', '-pubout', '-outform', 'DER'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode or base64.b64encode(result.stdout).decode() != value['publicKey']:
        raise ValueError('Local development private key does not match the configured public key')
    return key


def sign(payload):
    key = private_key()
    signature = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', str(key)], input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    value = identity()
    return dict(schemaVersion=1, algorithm=value['algorithm'], keyId=value['keyId'],
                payloadBase64=base64.b64encode(payload).decode(), signatureBase64=base64.b64encode(signature).decode())


def metadata():
    value = identity()
    return dict(keyId=value['keyId'], algorithm=value['algorithm'], curve=value['curve'],
                spkiSHA256=hashlib.sha256(base64.b64decode(value['publicKey'])).hexdigest())


def swift_source():
    value = identity()
    return ('import Foundation\ninternal enum EmbeddedCatalogTrust {\n'
            f'    static let keyID = "{value["keyId"]}"\n'
            f'    static let publicKey = Data(base64Encoded: "{value["publicKey"]}")!\n'
            '    static let keys = [keyID: publicKey]\n}\n')


def generate_development_key(path):
    private = subprocess.check_output([
        'openssl', 'genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256',
        '-pkeyopt', 'ec_param_enc:named_curve',
    ])
    public = subprocess.check_output(['openssl', 'pkey', '-pubout', '-outform', 'DER'], input=private)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as key:
        key.write(private)
    return dict(schemaVersion=1, keyId='dev-' + hashlib.sha256(public).hexdigest()[:16],
                algorithm='ECDSA_P256_SHA256', curve='P-256', publicKey=base64.b64encode(public).decode())


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--swift-output', type=Path)
    action.add_argument('--generate-dev-key', type=Path, help='Create a new local private key and print its public configuration')
    args = parser.parse_args()
    if args.swift_output:
        args.swift_output.parent.mkdir(parents=True, exist_ok=True)
        args.swift_output.write_text(swift_source())
    elif args.generate_dev_key:
        print(json.dumps(generate_development_key(args.generate_dev_key), indent=2))
    else:
        print(json.dumps(metadata(), sort_keys=True))
