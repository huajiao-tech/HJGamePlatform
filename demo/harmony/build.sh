#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: demo/harmony/build.sh --har FILE [--origin HTTPS_ORIGIN]
                             [--demo-ca PEM_CERTIFICATE] [--out NEW_DIRECTORY]

Assemble an unsigned Harmony demo HAP and print its path.
Run with Python 3, devecocli, and a DevEco Studio API 26 SDK. Set DEVECO_HOME
to the DevEco Studio Contents directory if it differs from the macOS default.
USAGE
}

har=''
origin='https://127.0.0.1:8443'
demo_ca=''
output=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --har|--origin|--demo-ca|--out)
      if [[ $# -lt 2 || -z "$2" ]]; then usage >&2; exit 2; fi
      case "$1" in
        --har) har="$2" ;;
        --origin) origin="$2" ;;
        --demo-ca) demo_ca="$2" ;;
        --out) output="$2" ;;
      esac
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
if [[ ! -f "$har" ]]; then usage >&2; exit 2; fi
if ! command -v devecocli >/dev/null; then
  echo 'devecocli is required' >&2; exit 2
fi

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workspace="$(cd "$source_dir/../.." && pwd)"
if [[ -z "$output" ]]; then
  mkdir -p "$workspace/work"
  output="$workspace/work/harmony-demo-$(date +%Y%m%d-%H%M%S)-$$"
fi
deveco_home="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-$deveco_home/sdk}"
export PATH="$deveco_home/tools/node/bin:$deveco_home/tools/ohpm/bin:$PATH"
if ! command -v ohpm >/dev/null || [[ ! -d "$DEVECO_SDK_HOME" ]]; then
  echo 'Set DEVECO_HOME and DEVECO_SDK_HOME to the installed DevEco toolchain.' >&2
  exit 2
fi

output="$(python3 - "$source_dir" "$har" "$origin" "$output" "$demo_ca" <<'PY'
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path
from urllib.parse import urlsplit

source, har, origin, out, demo_ca = sys.argv[1:]
source, har, out = (Path(path).resolve() for path in (source, har, out))
try:
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.path not in ("", "/")
            or parsed.username is not None or parsed.password is not None
            or parsed.query or parsed.fragment or "?" in origin or "#" in origin):
        raise ValueError("Expected an HTTPS origin, such as https://demo.example.org")
    if parsed.port is not None and parsed.port < 1:
        raise ValueError("Invalid HTTPS port")
    origin = "https://" + parsed.netloc
    with tarfile.open(har, "r:gz") as archive:
        member = archive.extractfile("package/src/main/resources/rawfile/Resources/sdk-manifest.json")
        manifest = json.load(member)
        if (manifest.get("platform") != "harmony" or manifest.get("hostContract") != 2
                or manifest.get("compileOnly") is not False or not manifest.get("engineBuildId")):
            raise ValueError("Expected a runnable Harmony V2 SDK HAR")
    certificate = None
    if demo_ca:
        ca = Path(demo_ca)
        if not ca.is_file() or ca.stat().st_size > 65536:
            raise ValueError("Expected a PEM CA certificate under 64 KiB")
        certificate = ca.read_bytes().strip()
        if not re.fullmatch(rb"-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+"
                            rb"-----END CERTIFICATE-----", certificate):
            raise ValueError("Expected one public PEM CA certificate")
        inspected = subprocess.run(["openssl", "x509", "-noout", "-text"],
                                   input=certificate + b"\n", capture_output=True)
        if inspected.returncode or b"CA:TRUE" not in inspected.stdout:
            raise ValueError("Expected a CA certificate")
    if out.exists() or source in out.parents:
        raise ValueError("Expected a new build directory outside the demo source")
except (ValueError, KeyError, OSError, tarfile.TarError) as error:
    raise SystemExit(str(error)) from error

out.mkdir(parents=True)
for name in ("AppScope", "entry", "hvigor"):
    shutil.copytree(source / name, out / name,
                    ignore=shutil.ignore_patterns(".idea", ".hvigor", "build", "libs", "oh_modules",
                                                  "oh-package-lock.json5"))
for name in ("build-profile.json5", "oh-package.json5", "hvigorfile.ts"):
    shutil.copy2(source / name, out / name)
libs = out / "entry/libs"
libs.mkdir()
shutil.copy2(har, libs / "game-platform-v2.har")
(out / "entry/src/main/resources/rawfile/demo-config.json").write_text(
    json.dumps({"origin": origin}, indent=2) + "\n", encoding="utf-8")
if certificate:
    resources = out / "entry/src/main/resources"
    cert_dir = resources / "resfile/demo-ca"
    cert_dir.mkdir(parents=True)
    (cert_dir / "ca.crt").write_bytes(certificate + b"\n")
    network = {"network-security-config": {"domain-config": [{
        "domains": [{"name": parsed.hostname, "include-subdomains": False}],
        "trust-anchors": [{"certificates": "/data/storage/el1/bundle/entry/resources/resfile/demo-ca"}],
    }]}}
    (resources / "base/profile/network_config.json").write_text(
        json.dumps(network, indent=2) + "\n", encoding="utf-8")
with har.open("rb") as stream:
    sha256 = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        sha256.update(block)
    digest = sha256.hexdigest()
(out / "demo-sdk.json").write_text(json.dumps({
    "harSHA256": digest, "sdkVersion": manifest.get("sdkVersion"),
    "engineBuildId": manifest["engineBuildId"],
}, indent=2) + "\n", encoding="utf-8")
print(out)
PY
)"

cd "$output"
devecocli build --modules entry@default
hap="$output/entry/build/default/outputs/default/entry-default-unsigned.hap"
if [[ ! -f "$hap" ]]; then
  echo 'DevEco did not produce the expected unsigned HAP.' >&2
  exit 1
fi
printf 'DevEco project %s\nUnsigned HAP %s\n' "$output" "$hap"
shasum -a 256 "$hap"
