#!/usr/bin/env python3
"""Regression checks for Gomoku resource wiring and both runtime audio copies."""

import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / 'games/gomoku/assets'
SPEC = importlib.util.spec_from_file_location('assets', ROOT / 'scripts/validate-gomoku-assets.py')
ASSETS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ASSETS)


class AssetsTest(unittest.TestCase):
    def test_checked_in_assets(self):
        self.assertEqual(ASSETS.validate(BUNDLE), (80, 10))

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.bundle = Path(self.temp.name) / 'assets'

    def copy_assets(self):
        shutil.copytree(BUNDLE, self.bundle)
        return self.bundle / 'resources/asset-provenance.json'

    def test_original_source_required(self):
        index = self.copy_assets()
        data = json.loads(index.read_text())
        data['files'][0]['source'] = 'external-image.png'
        index.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'non-local source'):
            ASSETS.validate(self.bundle)

    def test_wrong_or_escaping_sprite_path(self):
        index = self.copy_assets()
        data = json.loads(index.read_text())
        data['files'][0]['path'] = 'images/../../external-image'
        index.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'Invalid sprite entry'):
            ASSETS.validate(self.bundle)

    def test_modified_sprite(self):
        self.copy_assets()
        sprite = self.bundle / 'resources/images/UI001-board-complete.png'
        sprite.write_bytes(sprite.read_bytes() + b'x')
        with self.assertRaisesRegex(ValueError, 'Asset hash mismatch'):
            ASSETS.validate(self.bundle)

    def test_missing_sprite_metadata(self):
        self.copy_assets()
        (self.bundle / 'resources/images/UI001-board-complete.png.meta').unlink()
        with self.assertRaisesRegex(ValueError, 'Missing Cocos metadata'):
            ASSETS.validate(self.bundle)

    def test_missing_sprite_binding(self):
        self.copy_assets()
        (self.bundle / 'scripts/Gomoku.ts').write_text("'UI999:unknown'\n")
        with self.assertRaisesRegex(ValueError, 'UI references missing sprites'):
            ASSETS.validate(self.bundle)

    def test_unlisted_sprite_rejected(self):
        self.copy_assets()
        shutil.copyfile(self.bundle / 'resources/images/UI001-board-complete.png',
                        self.bundle / 'resources/images/extra.png')
        with self.assertRaisesRegex(ValueError, 'Unlisted production sprites'):
            ASSETS.validate(self.bundle)

    def test_native_audio_must_match_web_audio(self):
        self.copy_assets()
        shutil.copyfile(self.bundle / 'sound/SFX008.wav', self.bundle / 'sound/SFX009.wav')
        with self.assertRaisesRegex(ValueError, 'Asset hash mismatch'):
            ASSETS.validate(self.bundle)

    def test_stale_animation_rejected(self):
        self.copy_assets()
        animation = self.bundle / 'resources/animations/lobby-title.json'
        animation.write_bytes(animation.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, 'Asset hash mismatch'):
            ASSETS.validate(self.bundle)


if __name__ == '__main__':
    unittest.main()
