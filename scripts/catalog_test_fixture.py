# SPDX-FileCopyrightText: 2026 Game Platform contributors
# SPDX-License-Identifier: LGPL-2.1-only
"""Create an ephemeral catalog signing identity for offline tests."""

import base64
import json
import os
import subprocess
from unittest.mock import patch

import catalog_signing


def install_test_identity(test, directory):
    key = directory / 'test-catalog.pem'
    subprocess.run([
        'openssl', 'genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256',
        '-pkeyopt', 'ec_param_enc:named_curve', '-out', str(key),
    ], check=True)
    key.chmod(0o600)
    public = subprocess.check_output(['openssl', 'pkey', '-in', str(key), '-pubout', '-outform', 'DER'])
    identity = directory / 'test-catalog-identity.json'
    identity.write_text(json.dumps(dict(schemaVersion=1, keyId='test-catalog',
        algorithm='ECDSA_P256_SHA256', curve='P-256', publicKey=base64.b64encode(public).decode())))
    for override in (patch.object(catalog_signing, 'CONFIG', identity),
                     patch.dict(os.environ, {'CONTENT_KEY_FILE': str(key)})):
        override.start()
        test.addCleanup(override.stop)
    return key
