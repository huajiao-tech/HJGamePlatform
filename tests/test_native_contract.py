"""Offline regression: a current billiards game must never target c07 Native."""
from pathlib import Path
import sys
import unittest
import tempfile
import json
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from hjgame import native_contract, runtime


class NativeContractTests(unittest.TestCase):
    def setUp(self):
        self.read = lambda name: (ROOT / name).read_bytes()
        self.contract = native_contract.describe(self.read)
        self.game = ROOT / 'game'

    def test_actual_source_declares_prediction_commands_and_identity(self):
        self.assertTrue(set(range(34, 39)).issubset(self.contract['commands']))
        native_contract.verify_game(self.game, {'adapter': 'billiards-v1'}, self.contract)

    def test_c07_missing_metadata_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Native contract'):
            native_contract.verify_game(self.game, {'adapter': 'billiards-v1'}, None)

    def test_missing_command_or_wrong_simulation_is_rejected(self):
        for update in ({'commands': [34]}, {'simulationId': 'sim-' + '0' * 64}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                native_contract.verify_game(self.game, {'adapter': 'billiards-v1'}, dict(self.contract, **update))

    def test_core_only_template_does_not_require_billiards(self):
        native_contract.verify_game(ROOT / 'templates/game-v1', {}, None)

    def test_metadata_cannot_claim_commands_absent_from_native_source(self):
        def read(name):
            data = self.read(name)
            return data.replace(b'command==35', b'command==135') if name.endswith('EmbeddedGame.cpp') else data
        actual = native_contract.describe(read)
        self.assertNotIn(35, actual['commands'])
        with self.assertRaises(ValueError):
            native_contract.verify_game(self.game, {'adapter': 'billiards-v1'}, actual)

    def test_binary_must_contain_exact_computation_identity(self):
        native_contract.verify_binary(b'ELF' + self.contract['simulationId'].encode(), self.contract)
        with self.assertRaises(ValueError): native_contract.verify_binary(b'old-native', self.contract)

    def test_export_rejects_old_sdk_before_writing_any_creator_project(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); sdk = root / ('a' * 40) / 'android/debug'; sdk.mkdir(parents=True)
            lock = self.read('toolchain.lock.json')
            manifest = dict(sourceCommit='a' * 40, trackedSourceDirty=False, platform='android', variant='debug',
                engineBuildId=runtime.legacy.engine_identity('a' * 40, 'android', 'debug', json.loads(lock)),
                runtimeCompatibility=dict(schemaVersion=1, sourceInputs={'immutable': True}))
            (sdk / 'manifest.json').write_text(json.dumps(manifest))
            definition = dict(runtimeSourceCommit='a' * 40, adapter='billiards-v1')
            with patch.object(runtime.project, 'load', return_value=definition), patch.object(runtime, 'git_blob', return_value=lock), patch.object(runtime, 'source_inputs', return_value={'immutable': True}), patch.object(runtime, 'game_inputs') as export:
                with self.assertRaisesRegex(ValueError, 'Native contract'):
                    runtime.prepare(self.game / 'game.config.json', 'android', sdk_root=root)
                export.assert_not_called()


if __name__ == '__main__': unittest.main()
