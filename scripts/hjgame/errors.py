"""Compile-time error definitions. Runtime code never reads this file or the catalog."""
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'contracts/game-platform-v2/error-catalog.json'
OUTPUTS = {
    'android': 'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/ErrorCatalogGenerated.kt',
    'ios': 'ios/sdk/Platform/ErrorCatalogGenerated.inc',
    'harmony': 'harmony/har/ErrorCatalogGenerated.ets',
}


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate catalog field: ' + key)
        result[key] = value
    return result


def load(path=CATALOG):
    raw = Path(path).read_bytes()
    value = json.loads(raw, object_pairs_hook=_object)
    if not isinstance(value, dict) or set(value) != {'schemaVersion', 'errors'} or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1:
        raise ValueError('Unsupported error catalog')
    seen, bindings = set(), set()
    if not isinstance(value['errors'], list) or not value['errors']:
        raise ValueError('Empty error catalog')
    for entry in value['errors']:
        if not isinstance(entry, dict) or set(entry) != {'key', 'category', 'message', 'description', 'troubleshooting', 'bindings'}:
            raise ValueError('Invalid error entry fields')
        key = entry['key']
        if not isinstance(key, str) or not re.fullmatch(r'[A-Z][A-Z0-9_]{0,63}', key) or key in seen:
            raise ValueError('Invalid or duplicate error key')
        seen.add(key)
        for field in ('category', 'message', 'description', 'troubleshooting'):
            if not isinstance(entry[field], str) or not entry[field].strip():
                raise ValueError('Empty error ' + field)
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', entry['category']) or len(entry['message']) > 512 or any(ord(c) < 32 or ord(c) == 127 for c in entry['message']):
            raise ValueError('Invalid report category/message')
        if not isinstance(entry['bindings'], list):
            raise ValueError('Invalid bindings')
        for binding in entry['bindings']:
            if not isinstance(binding, dict) or set(binding) != {'platform', 'source', 'code', 'legacyCode'} or binding['platform'] not in OUTPUTS:
                raise ValueError('Invalid binding fields')
            if any(not isinstance(binding[x], str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]*', binding[x]) for x in ('source', 'code')):
                raise ValueError('Invalid source identifier')
            if type(binding['legacyCode']) is not int or binding['legacyCode'] not in range(2001, 2020) and binding['legacyCode'] not in range(2101, 2105):
                raise ValueError('Invalid legacy error code')
            identity = (binding['platform'], binding['source'], binding['code'])
            if identity in bindings:
                raise ValueError('Ambiguous error binding: ' + ':'.join(identity))
            bindings.add(identity)
    if 'UNKNOWN' not in seen:
        raise ValueError('Missing UNKNOWN entry')
    return value, hashlib.sha256(raw).hexdigest()


def _failure_bindings(source):
    """Read constructor arguments across line breaks without a JS runtime dependency."""
    for match in re.finditer(r"new\s+GPFailure\s*\(", source):
        arguments, begin, depth, quote, escaped = [], match.end(), 1, None, False
        for index in range(begin, len(source)):
            char = source[index]
            if quote:
                if escaped: escaped = False
                elif char == chr(92): escaped = True
                elif char == quote: quote = None
                continue
            if char in ("'", '"', chr(96)):
                quote = char
            elif char in '([{':
                depth += 1
            elif char in ')]}':
                depth -= 1
                if depth == 0:
                    arguments.append(source[begin:index].strip())
                    break
            elif char == ',' and depth == 1:
                arguments.append(source[begin:index].strip()); begin = index + 1
        else:
            raise ValueError('Cannot inspect unterminated GPFailure')
        if not 2 <= len(arguments) <= 4 or not re.fullmatch(r'\d+', arguments[0]):
            raise ValueError('GPFailure requires an explicit numeric code and fixed source')
        token = arguments[2] if len(arguments) >= 3 else arguments[1]
        reason = re.fullmatch(r"""['"]([a-z][a-z0-9_]*)['"]""", token)
        if reason is None:
            raise ValueError('GPFailure requires a fixed source identifier')
        yield int(arguments[0]), reason[1]


def validate_sources(catalog, root=ROOT):
    """A changed Core enum / Harmony content source cannot silently escape registration."""
    bindings = {(b['platform'], b['source'], b['code']): b['legacyCode'] for e in catalog['errors'] for b in e['bindings']}
    android = (root / 'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/SdkError.kt').read_text(encoding='utf-8')
    body = re.search(r'enum class Code\s*\{(.*?)\n\s*\}', android, re.S)
    if body is None:
        raise ValueError('Cannot inspect Android Core error definition')
    expected = set(re.findall(r'\b[A-Z][A-Z_]+\b', re.sub(r'//[^\n]*', '', body[1])))
    ios = set(re.findall(r'"([A-Z][A-Z_]+)"', (root / 'ios/sdk/Core/Sources/HJGameCore/HJGameError.swift').read_text(encoding='utf-8')))
    if expected != ios:
        raise ValueError('Android/iOS Core error definitions differ')
    facade = {
        'android': (root / 'android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java').read_text(encoding='utf-8'),
        'ios': (root / 'ios/sdk/Platform/GamePlatformV2.mm').read_text(encoding='utf-8'),
        'harmony': (root / 'harmony/har/GamePlatformV2.ets').read_text(encoding='utf-8'),
    }
    numbers = {
        'android': dict(re.findall(r'\b([A-Z][A-Z_]+)\s*=\s*(\d+)', facade['android'])),
        'ios': dict(re.findall(r'\b(GPClientError\w+)\s*=\s*(\d+)', (root / 'ios/sdk/Platform/GamePlatformV2.h').read_text(encoding='utf-8'))),
    }
    for platform, symbol in (('android', 'RUNTIME_ERROR'), ('ios', 'GPClientErrorRuntime')):
        actual = {code for p, source, code in bindings if p == platform and source == 'core'}
        if symbol not in numbers[platform] or actual != expected or any(bindings[(platform, 'core', code)] != int(numbers[platform][symbol]) for code in actual):
            raise ValueError('Core binding coverage or legacy aggregation differs: ' + platform)
    requirements = []
    for platform, pattern in (
        ('android', r'\bfail\s*\(\s*([A-Z_]+)\s*,\s*"([a-z][a-z0-9_]*)"\s*\)'),
        ('ios', r'\bfail\s*:\s*(GPClientError\w+)\s+message\s*:\s*@"([a-z][a-z0-9_]*)"'),
        ('harmony', r"\bthis\s*\.\s*fail\s*\(\s*(\d+)\s*,\s*'([a-z][a-z0-9_]*)'"),
    ):
        for number, code in re.findall(pattern, facade[platform]):
            if platform != 'harmony':
                if number not in numbers[platform]:
                    raise ValueError('Unknown platform numeric error definition: ' + number)
                number = numbers[platform][number]
            requirements.append((platform, 'platform', code, int(number)))
    for name in ('PlatformContent.ets', 'PlatformZip.ets'):
        source = (root / 'harmony/har' / name).read_text(encoding='utf-8')
        requirements.extend(('harmony', 'content', code, number) for number, code in _failure_bindings(source))
    for platform, source, code, number in requirements:
        if bindings.get((platform, source, code)) != number:
            raise ValueError('Unregistered source or legacy code mismatch: ' + ':'.join((platform, source, code)))


def _quoted(value):
    return json.dumps(value, ensure_ascii=False)


def _render(catalog, digest, platform):
    rows = []
    unknown = next(e for e in catalog['errors'] if e['key'] == 'UNKNOWN')
    for entry in sorted(catalog['errors'], key=lambda e: e['key']):
        for binding in sorted(entry['bindings'], key=lambda b: (b['platform'], b['source'], b['code'])):
            if binding['platform'] == platform:
                rows.append((':'.join((binding['source'], binding['code'], str(binding['legacyCode']))), [entry['key'], entry['category'], entry['message']]))
    header = '// Generated by hjgame errors generate. Do not edit. Runtime requires no JSON file.\n'
    if platform == 'android':
        q = lambda s: _quoted(s).replace('$', r'\$')
        cases = '\n'.join('            '+q(k)+' -> arrayOf('+', '.join(q(v) for v in vals)+')' for k, vals in rows)
        return header + """package dev.gameplatform.sdk.internal

import org.json.JSONObject

/** SDK-internal AAR boundary; existing host APIs do not depend on this class. */
object ErrorCatalogGenerated {
    const val SHA256 = "__CATALOG_SHA256__"
    @JvmStatic fun report(source: String, code: String, legacyCode: Int, phase: String, sourceRetryable: Boolean?): JSONObject {
        val entry = when ("$source:$code:$legacyCode") {
"""+cases+"""
            else -> arrayOf("""+', '.join(q(unknown[k]) for k in ('key','category','message'))+""")
        }
        return JSONObject().put("schemaVersion", 1).put("key", entry[0]).put("category", entry[1])
            .put("message", entry[2]).put("phase", phase).put("catalogSha256", SHA256).also {
                if (sourceRetryable != null) it.put("sourceRetryable", sourceRetryable)
            }
    }
}
"""
    if platform == 'ios':
        q = lambda s: '@'+_quoted(s)
        cases = '\n'.join('            '+q(k)+': @['+', '.join(q(v) for v in vals)+'],' for k, vals in rows)
        return header + """static NSString *const GPErrorCatalogSHA256 = @"__CATALOG_SHA256__";
static NSDictionary *GPErrorReport(NSString *source, NSString *code, NSInteger legacyCode, NSString *phase, NSNumber *sourceRetryable) {
    static NSDictionary *rows;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        rows = @{
"""+cases+"""
        };
    });
    NSString *binding = [NSString stringWithFormat:@"%@:%@:%ld", source, code, (long)legacyCode];
    NSArray *entry = rows[binding] ?: @["""+', '.join(q(unknown[k]) for k in ('key','category','message'))+"""];
    NSMutableDictionary *report = [@{@"schemaVersion":@1, @"key":entry[0], @"category":entry[1],
        @"message":entry[2], @"phase":phase, @"catalogSha256":GPErrorCatalogSHA256} mutableCopy];
    if (sourceRetryable) report[@"sourceRetryable"] = sourceRetryable;
    return report;
}
"""
    if platform != 'harmony':
        raise ValueError('Unsupported platform')
    q = _quoted
    cases = '\n'.join('      case '+q(k)+': key = '+q(v[0])+'; category = '+q(v[1])+'; message = '+q(v[2])+'; break;' for k,v in rows)
    return header + """export interface GPErrorReport {
  schemaVersion: number; key: string; category: string; message: string;
  phase: string; catalogSha256: string; sourceRetryable?: boolean;
}
export class ErrorCatalogGenerated {
  static readonly SHA256: string = "__CATALOG_SHA256__";
  static report(source: string, code: string, legacyCode: number, phase: string, sourceRetryable?: boolean): GPErrorReport {
    let key: string = """+q(unknown['key'])+""";
    let category: string = """+q(unknown['category'])+""";
    let message: string = """+q(unknown['message'])+""";
    switch (`${source}:${code}:${legacyCode}`) {
"""+cases+"""
    }
    const report: GPErrorReport = { schemaVersion: 1, key: key, category: category, message: message,
      phase: phase, catalogSha256: ErrorCatalogGenerated.SHA256 };
    if (sourceRetryable !== undefined) report.sourceRetryable = sourceRetryable;
    return report;
  }
}
"""


def render(catalog, digest, platform):
    return _render(catalog, digest, platform).replace("__CATALOG_SHA256__", digest)


def check(root=ROOT):
    catalog, digest = load(root / CATALOG.relative_to(ROOT))
    validate_sources(catalog, root)
    stale = [p for platform, p in OUTPUTS.items() if not (root / p).is_file() or (root / p).read_text(encoding='utf-8') != render(catalog, digest, platform)]
    if stale:
        raise ValueError('Error catalog sources missing/stale; run hjgame errors generate: ' + ', '.join(stale))
    return {'catalogSha256': digest, 'entries': len(catalog['errors']), 'checkedPlatforms': list(OUTPUTS)}


def configure_parser(parser):
    commands = parser.add_subparsers(dest='error_operation', required=True)
    for operation in ('generate', 'check', 'list'):
        command = commands.add_parser(operation)
        if operation == 'check':
            command.add_argument('--baseline-catalog', type=Path, help='Exact catalog from the previously released SDK')
    show = commands.add_parser('show'); show.add_argument('key')
    find = commands.add_parser('find')
    find.add_argument('--platform', choices=tuple(OUTPUTS), required=True)
    find.add_argument('--legacy-code', type=int, required=True)


def main(argv=None):
    import argparse
    import sys
    parser = argparse.ArgumentParser(prog='hjgame errors', description=__doc__)
    configure_parser(parser)
    try:
        result = command(parser.parse_args(argv))
    except (ValueError, OSError) as error:
        print(str(error), file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def command(args):
    catalog, digest = load()
    if args.error_operation == 'generate':
        validate_sources(catalog)
        for platform, relative in OUTPUTS.items():
            (ROOT / relative).write_text(render(catalog, digest, platform), encoding='utf-8')
        return check()
    if args.error_operation == 'check':
        if args.baseline_catalog:
            previous, _ = load(args.baseline_catalog)
            current = {e['key']: e for e in catalog['errors']}
            for old in previous['errors']:
                if old['key'] not in current or current[old['key']]['category'] != old['category']:
                    raise ValueError('Published error key removed/reclassified: ' + old['key'])
                for binding in old['bindings']:
                    if binding not in current[old['key']]['bindings']:
                        raise ValueError('Published source binding changed: ' + old['key'])
        return check()
    entries = catalog['errors']
    if args.error_operation == 'show':
        entries = [e for e in entries if e['key'] == args.key]
        if not entries:
            raise ValueError('Unknown error key: ' + args.key)
    elif args.error_operation == 'find':
        entries = [e for e in entries if any(b['platform'] == args.platform and b['legacyCode'] == args.legacy_code for b in e['bindings'])]
    return {'catalogSha256': digest, 'errors': entries}


def verify_artifact(path, platform):
    """Inspect delivered bytes, not the source tree. Runtime checks remain separate."""
    import io
    import tarfile
    import zipfile
    path = Path(path)
    catalog, digest = load()
    check()
    if platform == 'android':
        def single_aar(pattern):
            matches = sorted(path.glob(pattern))
            if len(matches) != 1: raise ValueError('Expected one same-batch AAR: ' + pattern)
            return matches[0]
        core = single_aar('cocos-core-*.aar') if path.is_dir() else path
        with zipfile.ZipFile(core) as aar:
            with zipfile.ZipFile(io.BytesIO(aar.read('classes.jar'))) as jar:
                raw = jar.read('dev/gameplatform/sdk/internal/ErrorCatalogGenerated.class')
                if digest.encode() not in raw or b'schemaVersion' not in raw: raise ValueError('Compiled Android error catalog missing/stale')
        if path.is_dir():
            facade = single_aar('platform-client-*.aar')
            with zipfile.ZipFile(facade) as aar:
                with zipfile.ZipFile(io.BytesIO(aar.read('classes.jar'))) as jar:
                    raw = jar.read('dev/billiards/sdk/GamePlatformV2$GameController.class')
                    if b'dev/gameplatform/sdk/internal/ErrorCatalogGenerated' not in raw: raise ValueError('Platform facade does not call compiled catalog')
    elif platform == 'ios':
        binaries = [p for p in path.rglob('GamePlatformV2.framework/GamePlatformV2') if p.is_file()]
        if not binaries: raise ValueError('Missing platform Framework binary')
        for binary in binaries:
            raw = binary.read_bytes()
            if digest.encode() not in raw or b'error_report' not in raw: raise ValueError('Framework error catalog missing/stale: '+str(binary))
    elif platform == 'harmony':
        with tarfile.open(path, 'r:gz') as har:
            raw = har.extractfile('package/src/main/ets/ErrorCatalogGenerated.ets').read()
            if raw.decode() != render(catalog,digest,'harmony'): raise ValueError('HAR error catalog missing/stale')
            facade = har.extractfile('package/src/main/ets/GamePlatformV2.ets').read()
            if b'ErrorCatalogGenerated.report' not in facade: raise ValueError('HAR facade does not reference the catalog')
    else: raise ValueError('Unsupported artifact platform')
    return {'platform':platform,'scope':'compiled-error-implementation-only','catalogSha256':digest,'artifactInspected':str(path),'staticChecks':'passed','runtimeValidated':False}
