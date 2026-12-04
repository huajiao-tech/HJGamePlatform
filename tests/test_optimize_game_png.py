"""Candidate safety checks for the PNG compression pipeline."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('png_optimizer', ROOT / 'scripts/optimize-game-png.py')
optimizer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(optimizer)


class CandidateSafety(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'image.png'
        image = Image.new('RGBA', (32, 32), (55, 125, 77, 255))
        image.putpixel((16, 16), (150, 20, 88, 255))
        image.save(self.path, compress_level=0)
        self.original = self.path.read_bytes()
        self.original_pixels = image.tobytes()
        self.options = {'quantize': True, 'pngquant': ROOT / 'work/tools/png-tools/pngquant',
                        'oxipng': ROOT / 'work/tools/png-tools/oxipng', 'min_psnr': 40.0}

    def test_quality_rejection_preserves_pixels_with_lossless_result(self):
        real_runner = optimizer.run_tool
        def reject(command, allowed=(0,)):
            return 99 if Path(command[0]).name == 'pngquant' else real_runner(command, allowed)
        with patch.object(optimizer, 'run_tool', side_effect=reject):
            result = optimizer.optimize(self.path, **self.options)
        self.assertEqual(result['quantization'], 'quality-rejected')
        self.assertEqual(optimizer.read_png(self.path)[1].tobytes(), self.original_pixels)
        self.assertEqual(optimizer.read_png(self.path)[1].getpixel((16, 16)), (150, 20, 88, 255))

    def test_bad_visual_candidate_is_rejected(self):
        real_runner = optimizer.run_tool
        def bad_image(command, allowed=(0,)):
            if Path(command[0]).name == 'pngquant':
                Image.new('RGBA', (32, 32), (250, 0, 0, 255)).save(command[command.index('--output') + 1])
                return 0
            return real_runner(command, allowed)
        with patch.object(optimizer, 'run_tool', side_effect=bad_image):
            result = optimizer.optimize(self.path, **self.options)
        self.assertEqual(result['quantization'], 'validation-rejected')
        self.assertEqual(optimizer.read_png(self.path)[1].getpixel((0, 0)), (55, 125, 77, 255))

    def test_larger_candidates_do_not_replace_input(self):
        def larger(command, allowed=(0,)):
            if Path(command[0]).name == 'pngquant':
                return 98
            destination = command[command.index('--out') + 1]
            Path(destination).write_bytes(self.original + b'extra-data')
            return 0
        with patch.object(optimizer, 'run_tool', side_effect=larger):
            result = optimizer.optimize(self.path, **self.options)
        self.assertFalse(result['applied'])
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_corrupt_input_and_tool_failure_never_overwrite(self):
        self.path.write_bytes(b'not a png')
        with self.assertRaises(ValueError):
            optimizer.optimize(self.path, **self.options)
        self.assertEqual(self.path.read_bytes(), b'not a png')
        self.path.write_bytes(self.original)
        with patch.object(optimizer, 'run_tool', side_effect=RuntimeError('tool failed')):
            with self.assertRaises(RuntimeError):
                optimizer.optimize(self.path, **self.options)
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_dry_run_and_repeat_do_not_requantize(self):
        result = optimizer.optimize(self.path, dry_run=True, **self.options)
        self.assertFalse(result['applied'])
        self.assertEqual(self.path.read_bytes(), self.original)
        optimizer.optimize(self.path, **self.options)
        first = self.path.read_bytes()
        second = optimizer.optimize(self.path, **self.options)
        self.assertEqual(second['quantization'], 'already-indexed')
        self.assertEqual(self.path.read_bytes(), first)

    def test_transparency_dimensions_and_trim_guard(self):
        before = Image.new('RGBA', (8, 8), (0, 0, 0, 0))
        before.putpixel((4, 4), (200, 200, 200, 255))
        after = before.copy()
        after.putpixel((0, 0), (0, 0, 0, 1))
        with self.assertRaisesRegex(ValueError, 'transparent'):
            optimizer.compare(before, after)
        after = before.copy()
        after.putpixel((4, 4), (0, 0, 0, 0))
        with self.assertRaisesRegex(ValueError, 'trim'):
            optimizer.compare(before, after, trim_threshold=1)
        with self.assertRaisesRegex(ValueError, 'dimensions'):
            optimizer.compare(before, before.resize((4, 4)))

    def test_alpha_dithering_repair_keeps_palette_and_transparent_holes(self):
        before = Image.new('RGBA', (2, 2), (0, 0, 0, 0))
        before.putpixel((1, 1), (0, 0, 0, 255))
        candidate = Image.new('P', (2, 2), 1)
        candidate.putpalette([0, 0, 0, 0, 0, 0])
        candidate.save(self.path, transparency=bytes((0, 255)))
        self.assertEqual(optimizer.preserve_transparent_pixels(self.path, before), 3)
        with Image.open(self.path) as repaired:
            self.assertEqual(repaired.mode, 'P')
            self.assertEqual(repaired.convert('RGBA').tobytes(), before.tobytes())

    def test_export_discovery_uses_source_uuid_instead_of_atlas_filename(self):
        source = Path(self.directory.name) / 'sources'
        source.mkdir()
        self.path.rename(source / 'crest.png')
        (source / 'crest.png.meta').write_text('{"uuid":"crest-uuid"}')
        export = Path(self.directory.name) / 'export'
        native = export / 'assets/resources/native/random-prefix'
        native.mkdir(parents=True)
        (native / 'crest-uuid.png').write_bytes(self.original)
        (native / 'new-generated-name.png').write_bytes(self.original)
        entries = optimizer.discover('export', source, export)
        self.assertEqual({entry[3]: entry[1] for entry in entries},
                         {'crest-uuid': False, 'new-generated-name': True})

    def test_quality_adjustment_uses_original_instead_of_current_indexed_image(self):
        original_path = Path(self.directory.name) / 'original.png'
        original_path.write_bytes(self.original)
        optimizer.optimize(self.path, **self.options)
        previous = self.path.read_bytes()
        self.assertEqual(previous[25], 3)
        real_runner = optimizer.run_tool
        inputs = []
        def record_original(command, allowed=(0,)):
            if Path(command[0]).name == 'pngquant':
                inputs.append(command[-1])
                return 99
            return real_runner(command, allowed)
        with patch.object(optimizer, 'run_tool', side_effect=record_original):
            result = optimizer.optimize(self.path, original_path=original_path, **self.options)
        self.assertEqual(inputs, [original_path])
        self.assertEqual(result['beforeSha256'], optimizer.sha256(self.original))
        self.assertEqual(result['previousSha256'], optimizer.sha256(previous))
        self.assertEqual(self.path.read_bytes(), previous)

    def test_psnr_is_recorded_without_overriding_the_requested_tool_quality(self):
        before = Image.new('RGBA', (8, 8), (50, 50, 50, 255))
        after = Image.new('RGBA', (8, 8), (56, 56, 56, 255))
        metrics = optimizer.compare(before, after)
        self.assertLess(metrics['psnrDb']['black'], 40)
        with self.assertRaisesRegex(ValueError, 'PSNR'):
            optimizer.compare(before, after, min_psnr=40)


if __name__ == '__main__':
    unittest.main()
