#!/usr/bin/env python3
"""Hermetic regression for stale computation fingerprints and all generated outputs."""
import contextlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("computation_identity", ROOT / "scripts/generate-simulation-id.py")
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)
OUTPUTS = ("core/simulation-id.json", "core/include/billiards/simulation_id.h",
           "server/internal/simulation/identity.go", "game/assets/scripts/SimulationIdentity.ts")

class ComputationIdentityTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="simulation-identity-")
        self.root = Path(self.scratch.name)
        self.previous = generator.ROOT
        generator.ROOT = self.root
        for name in generator.INPUTS:
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes((ROOT / name).read_bytes())
        self.generate()
    def tearDown(self):
        generator.ROOT = self.previous
        self.scratch.cleanup()
    def generate(self, check=False):
        with contextlib.redirect_stdout(io.StringIO()): generator.generate(check)
    def outputs(self):
        return {name: (self.root / name).read_bytes() for name in OUTPUTS}
    def test_unchanged_generation_is_deterministic(self):
        before = self.outputs()
        self.generate(True)
        self.generate()
        self.assertEqual(before, self.outputs())
    def test_every_input_including_worker_invalidates_all_outputs(self):
        original = self.outputs()
        for name in generator.INPUTS:
            with self.subTest(source=name):
                path = self.root / name
                content = path.read_bytes()
                path.write_bytes(content + b"\n// changed computation input\n")
                with self.assertRaises(SystemExit): self.generate(True)
                self.assertEqual(original, self.outputs(), "--check must not repair stale files")
                self.generate()
                current = self.outputs()
                self.assertTrue(all(current[key] != original[key] for key in OUTPUTS))
                self.generate(True)
                path.write_bytes(content)
                self.generate()
                self.assertEqual(original, self.outputs())
    def test_each_tampered_generated_output_is_rejected_without_repair(self):
        original = self.outputs()
        for name in OUTPUTS:
            with self.subTest(output=name):
                path = self.root / name
                path.write_bytes(b"tampered")
                before = self.outputs()
                with self.assertRaises(SystemExit): self.generate(True)
                self.assertEqual(before, self.outputs())
                self.generate()
                self.assertEqual(original, self.outputs())
    def test_missing_output_is_rejected_and_can_be_regenerated(self):
        for name in OUTPUTS:
            with self.subTest(output=name):
                path = self.root / name
                path.unlink()
                with self.assertRaises(SystemExit): self.generate(True)
                self.assertFalse(path.exists())
                self.generate()
                self.generate(True)

if __name__ == "__main__": unittest.main()
