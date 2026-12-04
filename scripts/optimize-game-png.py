#!/usr/bin/env python3
"""Optimize source PNGs or freshly exported Cocos atlases without changing layout."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops, ImageStat, PngImagePlugin
import PIL

ROOT = Path(__file__).resolve().parents[1]
BACKGROUNDS = {'black': (0, 0, 0), 'white': (255, 255, 255), 'table': (31, 71, 57)}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_png(path):
    data = path.read_bytes()
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError(f'Not a PNG: {path}')
    with Image.open(path) as image:
        if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError(f'Expected a static PNG: {path}')
        image.verify()
    with Image.open(path) as image:
        return data, image.convert('RGBA')


def compare(before, after, *, lossless=False, trim_threshold=None, min_psnr=None):
    if before.size != after.size:
        raise ValueError('Image dimensions changed')
    if lossless and before.tobytes() != after.tobytes():
        raise ValueError('Lossless optimization changed decoded RGBA pixels')
    old_alpha, new_alpha = before.getchannel('A'), after.getchannel('A')
    transparent = old_alpha.point(lambda a: 255 if a == 0 else 0)
    visible = new_alpha.point(lambda a: 255 if a > 0 else 0)
    if ImageChops.multiply(transparent, visible).getbbox():
        raise ValueError('Fully transparent pixels became visible')
    if old_alpha.getextrema() == (255, 255) and new_alpha.getextrema() != (255, 255):
        raise ValueError('Opaque image acquired transparency')
    if trim_threshold is not None:
        mask = lambda a: 255 if a >= max(1, trim_threshold) else 0
        if old_alpha.point(mask).getbbox() != new_alpha.point(mask).getbbox():
            raise ValueError('Sprite automatic trim bounds changed')
    alpha_difference = ImageChops.difference(old_alpha, new_alpha)
    result = {'alphaMeanError': ImageStat.Stat(alpha_difference).mean[0],
              'alphaMaxError': alpha_difference.getextrema()[1], 'psnrDb': {}}
    for name, color in BACKGROUNDS.items():
        background = Image.new('RGBA', before.size, color + (255,))
        old = Image.alpha_composite(background, before).convert('RGB')
        new = Image.alpha_composite(background, after).convert('RGB')
        rms = ImageStat.Stat(ImageChops.difference(old, new)).rms
        mse = sum(value * value for value in rms) / 3
        psnr = 10 * math.log10(255 * 255 / mse) if mse else None
        result['psnrDb'][name] = psnr  # null denotes identical composited pixels.
        if min_psnr is not None and psnr is not None and psnr < min_psnr:
            raise ValueError(f'{name} PSNR {psnr:.2f} dB is below {min_psnr:.2f} dB')
    return result


def run_tool(command, allowed=(0,)):
    result = subprocess.run([str(value) for value in command], capture_output=True, text=True)
    if result.returncode not in allowed:
        raise RuntimeError(f'{Path(command[0]).name} failed ({result.returncode}): '
                           f'{result.stderr.strip()}')
    return result.returncode


def preserve_transparent_pixels(path, before):
    """Keep original transparent holes when quantization dithers alpha near zero."""
    with Image.open(path) as image:
        if image.mode != 'P':
            return 0
        transparency = image.info.get('transparency', b'')
        zero_indices = ([transparency] if isinstance(transparency, int) else
                        [index for index, alpha in enumerate(transparency) if alpha == 0])
        if not zero_indices:
            return 0  # compare() rejects a candidate without the required transparency.
        transparent = before.getchannel('A').point(lambda alpha: 255 if alpha == 0 else 0)
        visible = image.convert('RGBA').getchannel('A').point(lambda alpha: 255 if alpha > 0 else 0)
        changes = ImageChops.multiply(transparent, visible)
        count = int(ImageStat.Stat(changes).sum[0] / 255)
        if count:
            metadata = PngImagePlugin.PngInfo()
            data = path.read_bytes()
            offset = 8
            while offset < len(data):
                size = int.from_bytes(data[offset:offset + 4], 'big')
                kind = data[offset + 4:offset + 8]
                if kind in (b'sRGB', b'gAMA', b'cHRM', b'cICP'):
                    metadata.add(kind, data[offset + 8:offset + 8 + size])
                offset += size + 12
            image.paste(zero_indices[0], mask=changes)
            image.save(path, transparency=transparency, pnginfo=metadata,
                       icc_profile=image.info.get('icc_profile'))
        return count


def optimize(path, *, quantize, pngquant, oxipng, quality='75-75', min_psnr=None,
             trim_threshold=None, dry_run=False, backup=None, original_path=None):
    previous, current = read_png(path)
    input_path = original_path or path
    original, before = read_png(input_path) if original_path else (previous, current)
    if before.size != current.size:
        raise ValueError('Original source dimensions differ from the current asset')
    result = {'path': str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path),
              'beforeBytes': len(original), 'beforeSha256': sha256(original),
              'width': before.width, 'height': before.height,
              'previousBytes': len(previous), 'previousSha256': sha256(previous),
              'quantization': 'not-requested', 'method': 'unchanged'}
    if original_path:
        result['originalPath'] = str(original_path)
    # Every candidate is isolated; tool errors and invalid images leave the input intact.
    with tempfile.TemporaryDirectory(prefix='billiards-png-') as directory:
        directory = Path(directory)
        lossless_path = directory / 'lossless.png'
        run_tool([oxipng, '-o', '4', '--strip', 'safe', '--out', lossless_path, '--', input_path])
        lossless_bytes, lossless_image = read_png(lossless_path)
        metrics = compare(before, lossless_image, lossless=True, trim_threshold=trim_threshold)
        chosen = original
        if len(lossless_bytes) < len(chosen):
            chosen = lossless_bytes
            result['method'] = 'lossless'
        if quantize and original[25] == 3:
            result['quantization'] = 'already-indexed'
        elif quantize:
            quantized_path = directory / 'quantized.png'
            code = run_tool([pngquant, '--quality', quality, '--speed', '1',
                             '--skip-if-larger', '--output', quantized_path, '--', input_path],
                            allowed=(0, 98, 99))
            result['quantization'] = {98: 'not-smaller', 99: 'quality-rejected'}.get(code, 'candidate')
            if code == 0:
                result['transparentPixelsRestored'] = preserve_transparent_pixels(quantized_path, before)
                optimized_path = directory / 'quantized-optimized.png'
                run_tool([oxipng, '-o', '4', '--strip', 'safe', '--out', optimized_path,
                          '--', quantized_path])
                quantized_bytes, quantized_image = read_png(optimized_path)
                try:
                    quantized_metrics = compare(before, quantized_image,
                                                trim_threshold=trim_threshold, min_psnr=min_psnr)
                except ValueError as error:
                    result['quantization'] = 'validation-rejected'
                    result['rejectionReason'] = str(error)
                else:
                    if len(quantized_bytes) < len(chosen):
                        chosen, metrics = quantized_bytes, quantized_metrics
                        result['method'] = 'quantized'
                        result['quantization'] = 'accepted'
                    else:
                        result['quantization'] = 'not-smaller'
        if original_path and len(chosen) >= len(previous):
            # A quality adjustment must not enlarge an already smaller asset.
            metrics = compare(before, current, trim_threshold=trim_threshold, min_psnr=min_psnr)
            chosen = previous
            result['method'] = 'retained-current'
        result.update(metrics)
        result.update({'afterBytes': len(chosen), 'afterSha256': sha256(chosen),
                       'savedBytes': len(original) - len(chosen),
                       'additionalSavedBytes': len(previous) - len(chosen), 'applied': False})
        if not dry_run and chosen != previous:
            if backup:
                backup.parent.mkdir(parents=True, exist_ok=True)
                backup.write_bytes(previous)
            # Rename on the same filesystem, preserving source permissions.
            fd, temporary = tempfile.mkstemp(prefix='.png-candidate-', dir=path.parent)
            try:
                with os.fdopen(fd, 'wb') as handle:
                    handle.write(chosen)
                shutil.copymode(path, temporary)
                os.replace(temporary, path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            result['applied'] = True
    return result


def source_index(source_root):
    atlas_directories = {path.parent for path in source_root.rglob('*.pac')}
    sources = {}
    for path in sorted(source_root.rglob('*.png')):
        meta = json.loads(Path(str(path) + '.meta').read_text())
        frame = meta.get('subMetas', {}).get('f9941', {}).get('userData', {})
        sources[meta['uuid']] = {'path': path,
                                'atlasInput': any(parent in path.parents for parent in atlas_directories),
                                'trimThreshold': frame.get('trimThreshold', 1)
                                if frame.get('trimType') == 'auto' else None}
    return sources


def discover(stage, source_root, export_root):
    sources = source_index(source_root)
    if stage == 'source':
        return [(value['path'], not value['atlasInput'], value['trimThreshold'], uuid,
                 str(value['path'].relative_to(source_root))) for uuid, value in sources.items()]
    native = export_root / 'assets/resources/native'
    if not native.is_dir():
        raise ValueError(f'Exported native resource directory missing: {native}')
    entries = []
    for path in sorted(native.rglob('*.png')):
        # Creator's generated atlas names can change. Source UUIDs identify copied
        # images; only generated images receive quantization after export.
        uuid = path.name.split('.')[0]
        source = sources.get(uuid)
        entries.append((path, source is None, source['trimThreshold'] if source else None,
                        uuid, str(source['path'].relative_to(source_root)) if source else 'generated-atlas'))
    if not entries:
        raise ValueError(f'No exported PNGs found: {native}')
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=('source', 'export'))
    parser.add_argument('--source-root', type=Path, default=ROOT / 'game/assets/resources')
    parser.add_argument('--export-root', type=Path, default=ROOT / 'game/build/android/data')
    parser.add_argument('--original-source-root', type=Path,
                        help='Recompress source assets from matching original PNGs, not current indexed images')
    parser.add_argument('--pngquant', type=Path, default=ROOT / 'work/tools/png-tools/pngquant')
    parser.add_argument('--oxipng', type=Path, default=ROOT / 'work/tools/png-tools/oxipng')
    parser.add_argument('--quality', help='pngquant min-max quality; defaults to toolchain.lock.json')
    parser.add_argument('--min-psnr', type=float, help='Optional composite PSNR rejection threshold')
    parser.add_argument('--dry-run', action='store_true', help='Compute candidates without changing input files')
    parser.add_argument('--report', type=Path)
    parser.add_argument('--backup-dir', type=Path)
    args = parser.parse_args()
    report = {'stage': args.stage, 'dryRun': args.dry_run,
              'sourceCommit': subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip(),
              'parameters': {'quality': args.quality, 'speed': 1, 'minimumPsnrDb': args.min_psnr,
                             'oxipng': ['-o', '4', '--strip', 'safe']},
              'tools': {}, 'images': [], 'errors': []}
    try:
        lock = json.loads((ROOT / 'toolchain.lock.json').read_text())['pngOptimization']
        args.quality = args.quality or lock['quality']
        if args.min_psnr is None:
            args.min_psnr = lock.get('minimumCompositePsnrDb')
        report['parameters'].update({'quality': args.quality, 'minimumPsnrDb': args.min_psnr})
        if args.min_psnr is not None and (not math.isfinite(args.min_psnr) or args.min_psnr < 0):
            raise ValueError('Minimum PSNR must be finite and non-negative')
        if args.original_source_root and args.stage != 'source':
            raise ValueError('--original-source-root is only available for the source stage')
        quality = [int(value) for value in args.quality.split('-')]
        if len(quality) != 2 or not 0 <= quality[0] <= quality[1] <= 100:
            raise ValueError('Quality must be min-max within 0-100')
        for name in ('pngquant', 'oxipng'):
            tool = getattr(args, name).resolve()
            version = subprocess.check_output([str(tool), '--version'], text=True).strip()
            if version.split()[0 if name == 'pngquant' else 1] != lock[name]['version']:
                raise ValueError(f'Unexpected {name} version: {version}')
            report['tools'][name] = {'version': version, 'sha256': sha256(tool.read_bytes())}
        report['tools']['pillow'] = PIL.__version__
        if PIL.__version__ != lock['pillow']['version']:
            raise ValueError(f'Unexpected Pillow version: {PIL.__version__}')
        entries = discover(args.stage, args.source_root.resolve(), args.export_root.resolve())
        for path, quantize, threshold, uuid, source in entries:
            try:
                relative = path.relative_to(args.source_root.resolve() if args.stage == 'source'
                                            else args.export_root.resolve())
                item = optimize(path, quantize=quantize, pngquant=args.pngquant, oxipng=args.oxipng,
                                quality=args.quality, min_psnr=args.min_psnr, trim_threshold=threshold,
                                dry_run=args.dry_run,
                                backup=args.backup_dir / relative if args.backup_dir else None,
                                original_path=args.original_source_root / relative
                                if args.original_source_root else None)
                item.update({'uuid': uuid, 'sourceResource': source})
                report['images'].append(item)
                print(f"{item['method']:10} {item['beforeBytes']:>9} -> {item['afterBytes']:>9} {source}")
            except (OSError, ValueError, RuntimeError) as error:
                report['errors'].append({'path': str(path), 'error': str(error)})
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
        report['errors'].append({'error': str(error)})
    report['totals'] = {key: sum(item[key] for item in report['images'])
                        for key in ('beforeBytes', 'afterBytes', 'savedBytes', 'additionalSavedBytes')}
    report['status'] = 'failed' if report['errors'] else 'passed'
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + '\n')
    for error in report['errors']:
        print(error, file=sys.stderr)
    print(f"PNG optimization {report['status']}: {report['totals']['savedBytes']} bytes saved")
    return 1 if report['errors'] else 0


if __name__ == '__main__':
    sys.exit(main())
