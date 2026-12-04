import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('demo_delivery', ROOT / 'scripts/demo-delivery-sdk.py')
demo = importlib.util.module_from_spec(spec); spec.loader.exec_module(demo)


class CandidateTests(unittest.TestCase):
    def test_native_exception_allows_only_exact_pause_backing_field_fix(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); name = demo.PAUSE_BRIDGE; file = root / name; file.parent.mkdir(parents=True)
            original = b'requireMain();if(self.closing || self.paused==paused)return;self.paused=paused;'
            file.write_bytes(original.replace(b'return;self.paused=paused;', b'return;_paused=paused;'))
            def git(args, **kwargs): return name + '\n' if args[1] == 'ls-tree' else original
            with patch.object(demo, 'ROOT', root), patch.object(demo.subprocess, 'check_output', side_effect=git):
                self.assertIn(name, demo.source_proof('a' * 40))
                file.write_bytes(file.read_bytes() + b'other native change')
                with self.assertRaisesRegex(ValueError, 'beyond reviewed'): demo.source_proof('a' * 40)
    def fixtures(self, directory):
        original, candidate = directory / 'original', directory / 'candidate'
        for variant in ('debug', 'release'):
            baseline = original / variant; target = candidate / variant
            baseline.mkdir(parents=True); target.mkdir(parents=True)
            value = dict(sourceCommit='a' * 40, platform='ios', variant=variant, engineBuildId='verified-native-' + variant, runtimeCompatibility={'sourceInputs': 'fixed'})
            (baseline / 'manifest.json').write_text(json.dumps(value))
            value.update(distributionKind='demo-delivery-candidate', trackedSourceDirty=True, baselineDirectory=str(original),
                         baselineManifestSha256=demo.digest((baseline / 'manifest.json').read_bytes()), deliverySourceFiles={'reviewed': 'hash'}, files={})
            (target / 'manifest.json').write_text(json.dumps(value))
        return candidate
    def test_candidate_checks_immutable_baseline_and_patch_hashes(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(demo.subprocess, 'run') as run, patch.object(demo, 'source_proof', return_value={'reviewed': 'hash'}):
            candidate = self.fixtures(Path(temp)); demo.verify(candidate, 'ios')
            self.assertEqual(run.call_count, 2)
    def test_changed_patch_requires_rebuild(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(demo.subprocess, 'run'), patch.object(demo, 'source_proof', return_value={'reviewed': 'changed'}):
            with self.assertRaisesRegex(ValueError, 'sources changed'): demo.verify(self.fixtures(Path(temp)), 'ios')
    def test_extra_or_changed_artifacts_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(demo.subprocess, 'run'), patch.object(demo, 'source_proof', return_value={'reviewed': 'hash'}):
            candidate = self.fixtures(Path(temp)); (candidate / 'debug/extra.bin').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'bytes differ'): demo.verify(candidate, 'ios')
    def test_native_identity_cannot_be_overridden(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(demo.subprocess, 'run'), patch.object(demo, 'source_proof', return_value={'reviewed': 'hash'}):
            candidate = self.fixtures(Path(temp)); path = candidate / 'debug/manifest.json'
            value = json.loads(path.read_bytes()); value['engineBuildId'] = 'fake'; path.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, 'Native baseline'): demo.verify(candidate, 'ios')
    def test_formal_sdk_stays_on_original_strict_verifier(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(demo.subprocess, 'run') as run:
            candidate = self.fixtures(Path(temp)); path = candidate / 'debug/manifest.json'
            value = json.loads(path.read_bytes()); value.pop('distributionKind'); path.write_text(json.dumps(value))
            demo.verify(candidate, 'ios'); self.assertIn('verify-development-runtime.py', str(run.call_args))


if __name__ == '__main__': unittest.main()
