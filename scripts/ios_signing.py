"""Discover and use this Mac's valid Apple code-signing identities.

Only public certificates and signatures are read. Private keys remain in the
keychain and are used by codesign. Nothing is imported or exported as a key.
"""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

APPLE_IDENTITIES = ('Apple Development:', 'Apple Distribution:',
                    'iPhone Developer:', 'iPhone Distribution:',
                    'iOS Development:', 'iOS Distribution:')


def run(command, *, input=None, log=None):
    result = subprocess.run([str(item) for item in command], input=input, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if log is not None:
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(result.stdout + result.stderr)
    if result.returncode:
        raise ValueError(f'{command[0]} failed: {(result.stderr or result.stdout).strip()}')
    return result.stdout + result.stderr


def certificate_details(pem, fingerprint, name):
    body = re.fullmatch(r'-----BEGIN CERTIFICATE-----\s+([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----\s*', pem)
    if body is None:
        raise ValueError('Invalid public signing certificate')
    der = base64.b64decode(re.sub(r'\s+', '', body[1]), validate=True)
    if hashlib.sha1(der).hexdigest().upper() != fingerprint:
        return None
    details = run(['/usr/bin/openssl', 'x509', '-noout', '-subject', '-startdate', '-enddate',
                   '-nameopt', 'RFC2253'], input=pem)
    subject = next((line.split('=', 1)[1].strip() for line in details.splitlines() if line.startswith('subject=')), '')
    team = re.search(r'(?:^|,)OU=([A-Z0-9]{10})(?:,|$)', subject)
    dates = {}
    for field in ('notBefore', 'notAfter'):
        match = re.search(r'^' + field + r'=(.+)$', details, re.M)
        if match is None:
            raise ValueError(f'Signing certificate lacks {field}')
        dates[field] = datetime.strptime(match[1], '%b %d %H:%M:%S %Y GMT').replace(tzinfo=timezone.utc)
    now = datetime.now(timezone.utc)
    if team is None or not dates['notBefore'] <= now < dates['notAfter']:
        return None
    return {'identitySHA1': fingerprint, 'identityName': name, 'teamIdentifier': team[1],
            'certificateSHA256': hashlib.sha256(der).hexdigest(),
            'certificateNotAfter': dates['notAfter'].isoformat()}


def discover_identities():
    text = run(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'])
    found = {}
    for line in text.splitlines():
        match = re.fullmatch(r'\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"]+)"\s*', line)
        if match is None or not match[2].startswith(APPLE_IDENTITIES):
            continue
        fingerprint, name = match[1].upper(), match[2]
        if fingerprint in found:
            continue
        certificates = run(['/usr/bin/security', 'find-certificate', '-a', '-p', '-c', name])
        for pem in re.findall(r'-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----\s*', certificates, re.S):
            record = certificate_details(pem, fingerprint, name)
            if record is not None:
                found[fingerprint] = record
                break
    return list(found.values())


def select_identity(identities, variant, identity=None, team=None):
    candidates = identities
    if identity:
        candidates = [item for item in candidates if identity.upper() == item['identitySHA1'] or identity == item['identityName']]
    if team:
        candidates = [item for item in candidates if item['teamIdentifier'] == team]
    if not candidates:
        raise ValueError('No matching valid Apple signing identity. Check security find-identity -v -p codesigning, '
                         'the keychain search list, and keychain access/unlock permissions.')
    teams = sorted({item['teamIdentifier'] for item in candidates})
    if len(teams) != 1:
        raise ValueError('Multiple Apple signing teams are available: ' + ', '.join(teams) +
                         '. Select a team for this invocation with --ios-signing-team-id, '
                         'or select a certificate with --ios-signing-identity.')
    def rank(item):
        distribution = 'Distribution:' in item['identityName']
        preferred = distribution if variant == 'release' else not distribution
        return preferred, item['certificateNotAfter'], item['identitySHA1']
    selected = dict(max(candidates, key=rank))
    selected['selection'] = 'explicit-keychain' if identity or team else 'automatic-keychain'
    return selected


def resolve_identity(variant, identity=None, team=None):
    if team and not re.fullmatch(r'[A-Z0-9]{10}', team):
        raise ValueError('Invalid Apple Team ID')
    return select_identity(discover_identities(), variant, identity, team)


def verify_xcframework(package, team, certificate_sha256=None, log=None):
    run(['/usr/bin/codesign', '--verify', '--strict', package], log=log)
    detail = run(['/usr/bin/codesign', '--display', '--verbose=4', package])
    if f'TeamIdentifier={team}' not in detail.splitlines() or 'Signature=adhoc' in detail.splitlines():
        raise ValueError(f'Unexpected supplier XCFramework signing team: {package}')
    with tempfile.TemporaryDirectory(prefix='hj-sdk-public-certificate-') as scratch:
        prefix = Path(scratch) / 'certificate-'
        run(['/usr/bin/codesign', '--display', f'--extract-certificates={prefix}', package])
        leaf = Path(str(prefix) + '0')
        if not leaf.is_file():
            raise ValueError('Cannot extract the public signing certificate; check system keychain/trust access')
        fingerprint = hashlib.sha256(leaf.read_bytes()).hexdigest()
    if certificate_sha256 and fingerprint != certificate_sha256:
        raise ValueError(f'XCFramework signing certificate differs from the selected identity: {package}')
    return {'teamIdentifier': team, 'certificateSHA256': fingerprint,
            'verification': 'codesign --verify --strict'}


def sign_xcframework(package, identity, logs):
    name = package.stem
    run(['/usr/bin/codesign', '--timestamp', '--sign', identity['identitySHA1'], package],
        log=logs / (name + '.codesign.log'))
    return verify_xcframework(package, identity['teamIdentifier'], identity['certificateSHA256'],
                              log=logs / (name + '.codesign-verify.log'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--variant', choices=['debug', 'release'], default='release')
    parser.add_argument('--ios-signing-identity', help='Optional certificate name or SHA-1 for this machine')
    parser.add_argument('--ios-signing-team-id', help='Optional Team ID filter for this invocation')
    args = parser.parse_args()
    try:
        identity = resolve_identity(args.variant, args.ios_signing_identity, args.ios_signing_team_id)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(identity, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
