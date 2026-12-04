#!/usr/bin/env python3
"""Exercise the real Harmony CA collector with mbedTLS 2.28.1 on the host.

Supply a locally built upstream mbedTLS 2.28.1 source directory. Only the
NetworkKit path lookup and Cocos writable-directory boundary are stubbed.
No dependency download or device/system trust-store mutation is performed.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def run(args):
    return subprocess.run([str(x) for x in args], check=True, capture_output=True, text=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mbedtls-root', type=Path, required=True)
    parser.add_argument('--system-cert-dir', type=Path)
    parser.add_argument('--tls-header', type=Path, default=ROOT / 'harmony/har/HarmonyRuntimeTLS.h')
    args = parser.parse_args()
    mbedtls = args.mbedtls_root.resolve()
    version = (mbedtls / 'include/mbedtls/version.h').read_text()
    if '#define MBEDTLS_VERSION_STRING         "2.28.1"' not in version:
        raise ValueError('Use the same mbedTLS 2.28.1 as the Harmony engine')
    compiler = shutil.which('c++')
    openssl = shutil.which('openssl')
    if not compiler or not openssl:
        raise RuntimeError('Host C++ compiler and openssl are required')

    with tempfile.TemporaryDirectory(prefix='harmony-ca-regression-') as temporary:
        work = Path(temporary)
        stubs = work / 'include'
        network = stubs / 'network/netstack/net_ssl'
        network.mkdir(parents=True)
        (network / 'net_ssl_c.h').write_text('''#pragma once
#include <cstdint>
struct NetStack_Certificates { uint32_t length; char** content; };
extern const char* fixtureRoot;
inline int32_t OH_NetStack_GetCertificatesForHostName(const char*, NetStack_Certificates* out) {
    static char* paths[1]; paths[0] = const_cast<char*>(fixtureRoot);
    out->length = 1; out->content = paths; return 0;
}
inline void OH_Netstack_DestroyCertificatesContent(NetStack_Certificates*) {}
''')
        (stubs / 'platform').mkdir()
        (stubs / 'platform/FileUtils.h').write_text('''#pragma once
#include <string>
extern const char* writableRoot;
namespace cc { class FileUtils { public:
    static FileUtils* getInstance() { static FileUtils value; return &value; }
    std::string getWritablePath() { return writableRoot; }
}; }
''')
        source = work / 'probe.cpp'
        source.write_text('''#include <mbedtls/x509_crt.h>
#include <cstdio>
#include "HarmonyRuntimeTLS.h"
const char* fixtureRoot = nullptr;
const char* writableRoot = nullptr;
int main(int argc, char** argv) {
    if (argc != 3) return 2;
    fixtureRoot = argv[1]; writableRoot = argv[2];
    const auto path = hjHarmonyCreateCAFile("ca-regression.test");
    if (path.empty()) { puts("empty"); return 0; }
    mbedtls_x509_crt chain; mbedtls_x509_crt_init(&chain);
    const int code = mbedtls_x509_crt_parse_file(&chain, path.c_str());
    int count = 0;
    for (auto* item = &chain; item && item->raw.p; item = item->next) ++count;
    printf("%d %d\\n%s\\n", code, count, path.c_str());
    mbedtls_x509_crt_free(&chain);
}
''')
        binary = work / 'probe'
        run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Werror',
             '-I', stubs, '-I', args.tls_header.resolve().parent, '-I', mbedtls / 'include',
             source, mbedtls / 'library/libmbedx509.a',
             mbedtls / 'library/libmbedcrypto.a', '-o', binary])
        pem_path = work / 'root.pem'
        run([openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
             '-subj', '/CN=Harmony CA regression', '-days', '1',
             '-keyout', work / 'key.pem', '-out', pem_path])
        pem = pem_path.read_bytes()
        der_path = work / 'root.der'
        run([openssl, 'x509', '-in', pem_path, '-outform', 'DER', '-out', der_path])
        results = []

        def check(name, files, expected_count, valid=True):
            directory = work / name
            directory.mkdir()
            for filename, value in files.items():
                (directory / filename).write_bytes(value)
            lines = run([binary, directory, work]).stdout.splitlines()
            if expected_count == 0:
                assert lines == ['empty'], (name, lines)
            else:
                code, count = map(int, lines[0].split())
                assert (code == 0) == valid, (name, code, count)
                assert count == expected_count, (name, code, count)
                # No supported system root is silently discarded by normalization.
                output = Path(lines[1]).read_bytes()
                expected_blocks = sum(value.count(b'-----BEGIN CERTIFICATE-----') or 1 for value in files.values())
                assert output.count(b'-----BEGIN CERTIFICATE-----') == expected_blocks, name
                Path(lines[1]).unlink()
            results.append(name)

        check('plain-pem', {'a.pem': pem}, 1)
        check('subject-issuer-preamble', {'a.pem': b'Subject: CN=fixture\nIssuer: CN=fixture\n' + pem}, 1)
        check('bom-and-whitespace', {'a.pem': b'\xef\xbb\xbf \r\n' + pem}, 1)
        check('crlf-pem', {'a.pem': pem.replace(b'\n', b'\r\n')}, 1)
        check('chained-pem', {'a.pem': pem + pem}, 2)
        check('der', {'a.der': der_path.read_bytes()}, 1)
        check('mixed-system-bundle', {'a.pem': pem, 'b.pem': b'Subject: fixture\n' + pem,
                                     'c.der': der_path.read_bytes()}, 3)
        check('malformed-ca-rejects-whole-import', {'a.pem': pem,
              'b.pem': b'-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'}, 1, False)
        check('empty-directory-fails-closed', {}, 0)
        if args.system_cert_dir:
            corpus = args.system_cert_dir.resolve()
            files = sorted(p for p in corpus.rglob('*') if p.is_file())
            lines = run([binary, corpus, work]).stdout.splitlines()
            code, count = map(int, lines[0].split())
            expected = sum(p.read_bytes().count(b'-----BEGIN CERTIFICATE-----') or 1 for p in files)
            assert code == 0 and count == expected, ('device-system-ca-corpus', code, count, expected)
            Path(lines[1]).unlink()
            results.append('device-system-ca-corpus')
            print(json.dumps({'systemCAFiles': len(files), 'parsedCertificates': count,
                'corpusSHA256': hashlib.sha256(b''.join(p.read_bytes() for p in files)).hexdigest()}))
        print(json.dumps({'passed': len(results), 'cases': results}))


if __name__ == '__main__':
    main()
