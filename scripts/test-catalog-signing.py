import base64
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import catalog_signing as signing
from catalog_test_fixture import install_test_identity


class CatalogSigningTests(unittest.TestCase):
    def test_fixed_pair_signs_new_payloads_without_regenerating_keys(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        key = install_test_identity(self, Path(temporary.name))
        before = key.read_bytes()
        identity = signing.identity()
        for revision, channel in [(1, 'runtime-a'), (2, 'runtime-b')]:
            payload = json.dumps(dict(catalogRevision=revision, catalogChannel=channel, runtimeApiVersion=1, games=[])).encode()
            envelope = signing.sign(payload)
            self.assertEqual(identity['keyId'], envelope['keyId'])
            self.assertEqual(payload, base64.b64decode(envelope['payloadBase64']))
            with tempfile.TemporaryDirectory() as d:
                root = Path(d)
                (root/'public.der').write_bytes(base64.b64decode(identity['publicKey']))
                (root/'signature').write_bytes(base64.b64decode(envelope['signatureBase64']))
                (root/'payload').write_bytes(payload)
                subprocess.run(['openssl','pkey','-pubin','-inform','DER','-in',str(root/'public.der'),'-out',str(root/'public.pem')],check=True,capture_output=True)
                subprocess.run(['openssl','dgst','-sha256','-verify',str(root/'public.pem'),'-signature',str(root/'signature'),str(root/'payload')],check=True,capture_output=True)
        self.assertEqual(before, key.read_bytes())

    def test_public_sdk_configuration_never_needs_a_private_key(self):
        with patch.dict(os.environ, {'CONTENT_KEY_FILE': '/missing/private.pem'}):
            self.assertEqual(1, len(signing.trust()))
            self.assertNotIn('PRIVATE KEY', signing.swift_source())
            self.assertEqual('P-256', signing.metadata()['curve'])

    def test_generates_independent_development_key_and_preserves_existing_files(self):
        with tempfile.TemporaryDirectory() as directory:
            key = Path(directory) / 'local.pem'
            config = Path(directory) / 'trust.json'
            identity = signing.generate_development_key(key)
            config.write_text(json.dumps(identity))
            self.assertEqual(0o600, key.stat().st_mode & 0o777)
            with self.assertRaises(FileExistsError):
                signing.generate_development_key(key)
            with patch.object(signing, 'CONFIG', config), patch.dict(os.environ, {'CONTENT_KEY_FILE': str(key)}):
                self.assertEqual(identity['keyId'], signing.sign(b'USB test')['keyId'])

    def test_foreign_private_key_and_invalid_config_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d); foreign = root/'foreign.pem'
            subprocess.run(['openssl','genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',str(foreign)],check=True,capture_output=True)
            foreign.chmod(0o600)
            with patch.dict(os.environ, {'CONTENT_KEY_FILE': str(foreign)}):
                with self.assertRaisesRegex(ValueError, 'does not match'): signing.private_key()
            config = root/'config.json'
            value = signing.identity(); value['algorithm'] = 'ECDSA'
            config.write_text(json.dumps(value))
            with patch.object(signing, 'CONFIG', config):
                with self.assertRaises(ValueError): signing.identity()


if __name__ == '__main__': unittest.main()
