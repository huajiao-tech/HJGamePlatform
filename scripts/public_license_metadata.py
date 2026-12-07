#!/usr/bin/env python3
"""Stage the scoped project license and dependency notices for a public artifact."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
PROJECT_LICENSE = "LGPL-2.1-only"
BILLIARDS_LICENSE = "GPL-3.0-only"
SCOPE = "The projectLicense applies to the LGPL-marked files. See LICENSE-SCOPE.md for the file and artifact scope, third-party terms, and pending permissions."
MANIFEST_PATH = "licenses/manifest.json"
PRIVATE_INPUT = "server/internal/auth/company_environment.go"
PROJECT_LICENSE_FILE = f"LICENSES/{PROJECT_LICENSE}.txt"
BILLIARDS_LICENSE_FILE = f"LICENSES/{BILLIARDS_LICENSE}.txt"
BILLIARDS_FILES = (BILLIARDS_LICENSE_FILE, "third_party/licenses/three-r158-MIT.txt")
BILLIARDS_ARTIFACTS = {
    "android-sdk", "ios-sdk", "harmony-sdk", "web-billiards",
    "standalone-app-image", "worker-image",
}
CREATOR_NATIVE_TERMS = "LICENSES/LicenseRef-Cocos-Creator-Native-Template.txt"
PROJECT_FILES = ("LICENSE", "NOTICE", "LICENSE-SCOPE.md", "REUSE.toml", PROJECT_LICENSE_FILE)
COCOS_FILES = (
    "third_party/licenses/cocos-engine-MIT.txt",
    "third_party/licenses/cocos-external/sources/box2d/LICENSE",
    "third_party/licenses/cocos-external/sources/tinydir/COPYING",
    "third_party/licenses/cocos-external/sources/tremolo/NOTICE",
    "third_party/licenses/cocos-external/sources/tremolo/Tremolo/COPYING",
)
WEBSOCKET_FILE = "third_party/licenses/gorilla-websocket-BSD-2-Clause.txt"
NDK_FILE = "android/sdk/licenses/LICENSE-Android-NDK-Toolchain.txt"
APACHE_LICENSE = "LICENSES/Apache-2.0.txt"
ANDROID_NOTICES = (
    APACHE_LICENSE,
    "LICENSES/MPL-2.0.txt",
    "third_party/licenses/android/NOTICE.txt",
    "third_party/licenses/android/android-gamesdk-APACHE-2.0.txt",
)
IOS_NOTICES = (
    "third_party/licenses/ios/socketrocket/LICENSE",
    "third_party/licenses/ios/socketrocket/NOTICE.txt",
    "LICENSES/LicenseRef-SocketRocket-Patent-Grant.txt",
    "third_party/licenses/ios/webp/COPYING",
    "LICENSES/LicenseRef-WebP-Patent-Grant.txt",
    "third_party/licenses/ios/webp/simulator-LICENSE.txt",
)
GRPC_STUB_LICENSE = APACHE_LICENSE
GO_SERVICE_FILES = (WEBSOCKET_FILE, "LICENSES/BSD-3-Clause.txt", GRPC_STUB_LICENSE)
DEPENDENCY_FILES = {
    "android-sdk": (*COCOS_FILES, NDK_FILE, CREATOR_NATIVE_TERMS, *ANDROID_NOTICES),
    "ios-sdk": (*COCOS_FILES, CREATOR_NATIVE_TERMS, *IOS_NOTICES),
    "harmony-sdk": (*COCOS_FILES, CREATOR_NATIVE_TERMS),
    "web-billiards": COCOS_FILES,
    "web-gomoku": COCOS_FILES,
    "web-watermelon": COCOS_FILES,
    "standalone-app-image": GO_SERVICE_FILES,
    "platform-image": GO_SERVICE_FILES,
    "worker-image": (GRPC_STUB_LICENSE,),
}


def split_cocos_file_header(source: bytes) -> tuple[bytes, bytes]:
    """Return the vendor notice and source body separately."""
    content = source.removeprefix(b"\xef\xbb\xbf")
    header, end, body = content.partition(b"*/")
    if (end and header.lstrip().startswith(b"/*") and b"copyright" in header.lower()
            and (re.search(rb"\b(?:cocos|creator|yaji)\b|cocos2d", header, re.I) or "雅基".encode() in header)):
        bom = source[:len(source) - len(content)]
        return header + end, bom + body.lstrip(b"\r\n")
    return b"", source


def strip_cocos_file_header(path: Path) -> bytes:
    header, body = split_cocos_file_header(path.read_bytes())
    if header:
        path.write_bytes(body)
    return header


def enabled():
    setting = os.environ.get("GAME_PLATFORM_PUBLIC_DISTRIBUTION", "0")
    if setting not in ("0", "1"):
        raise ValueError("GAME_PLATFORM_PUBLIC_DISTRIBUTION must be 0 or 1")
    return setting == "1"


def load(artifact, root=ROOT):
    if (root / PRIVATE_INPUT).exists():
        raise ValueError("Build public license metadata from the exported public source tree")
    paths = (*PROJECT_FILES, "third_party/README.md", *DEPENDENCY_FILES[artifact])
    if artifact in BILLIARDS_ARTIFACTS:
        paths += BILLIARDS_FILES
    files = {path: (root / path).read_bytes() for path in paths}
    if not all(files.values()) or files["LICENSE"] != files[PROJECT_LICENSE_FILE]:
        raise ValueError("License metadata has empty files or mismatched LGPL license texts")
    return files


def digest(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def stage(destination, artifact, files):
    source_commit = os.environ.get("GAME_PLATFORM_PUBLIC_SOURCE_COMMIT")
    if source_commit is not None and not re.fullmatch(r"[0-9a-f]{40}", source_commit):
        raise ValueError("GAME_PLATFORM_PUBLIC_SOURCE_COMMIT must be a full lowercase Git commit")
    document = {
        "schemaVersion": 1,
        "projectLicense": PROJECT_LICENSE,
        "scope": SCOPE,
        "artifact": artifact,
        "files": {name: digest(data) for name, data in sorted(files.items())},
    }
    if artifact in BILLIARDS_ARTIFACTS:
        document["components"] = {
            "billiards": {
                "license": BILLIARDS_LICENSE,
                "licenseFile": BILLIARDS_LICENSE_FILE,
                "noticeFile": "NOTICE",
            },
        }
    if source_commit is not None:
        document["sourceArchiveCommit"] = source_commit

    raw = (json.dumps(document, indent=2) + "\n").encode()
    directory = destination / "licenses"
    for name, data in files.items():
        target = directory / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (destination / MANIFEST_PATH).write_bytes(raw)
    return {"path": MANIFEST_PATH, **digest(raw)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--if-public", action="store_true", help="Stage only with GAME_PLATFORM_PUBLIC_DISTRIBUTION=1")
    parser.add_argument("artifact", choices=DEPENDENCY_FILES)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        if not args.if_public or enabled():
            stage(args.destination, args.artifact, load(args.artifact))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Public license metadata: {error}\n")


if __name__ == "__main__":
    main()
