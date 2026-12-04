#!/usr/bin/env python3
"""Discover active build prerequisites. Never installs or accepts licenses."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def run(argv):
    try:
        p = subprocess.run([str(a) for a in argv], capture_output=True, text=True,
                           timeout=20, check=False)
        return p.returncode, (p.stdout + p.stderr).strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, str(e)


def discover_editor():
    override = os.environ.get("COCOS_CREATOR")
    if override:
        return Path(override)
    candidates = [ROOT / "work/tools/CocosCreator.app/Contents/MacOS/CocosCreator",
                  Path("/Applications/CocosCreator/Creator/3.8.8/CocosCreator.app/Contents/MacOS/CocosCreator")]
    return next((p for p in candidates if p.is_file()), candidates[0])


def harmony_native_sdk():
    override = os.environ.get("OHOS_SDK_NATIVE")
    if override:
        return Path(override)
    hvigor = shutil.which("hvigorw")
    if hvigor:
        candidate = Path(hvigor).resolve().parent.parent / "sdk/default/openharmony/native"
        if candidate.is_dir():
            return candidate
    return Path("/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/native")


def java_home():
    candidates = [os.environ.get("JAVA_HOME", ""),
                  str(ROOT / "work/tools/amazon-corretto-17.jdk/Contents/Home"),
                  "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"]
    for p in candidates:
        if p and (Path(p) / "bin/java").is_file():
            return Path(p)
    return None


def inspect(profile):
    lock = json.loads((ROOT / "toolchain.lock.json").read_text())
    checks = []

    def record(name, ok, detail):
        checks.append({"name": name, "status": "PASS" if ok else "MISSING", "detail": detail})

    sdk = Path(os.environ.get("ANDROID_SDK_ROOT", str(ROOT / "work/android-sdk")))
    cmake_bin = sdk / f"cmake/{lock['cmake']}/bin"
    editor_cmake = discover_editor().parent.parent / 'Resources/tools/cmake/bin/cmake'
    cmake = cmake_bin / 'cmake' if profile == 'android' else editor_cmake if editor_cmake.is_file() else 'cmake'
    commands = [("CMake", [cmake, "--version"]),
                ("C++ compiler", [os.environ.get("CXX", "clang++"), "--version"])]
    if profile != 'ios':
        commands.append(("Ninja", [os.environ.get('HJGAME_NINJA', str(cmake_bin / 'ninja') if (cmake_bin / 'ninja').is_file() else 'ninja'), "--version"]))
    for name, command in commands:
        rc, output = run(command)
        exact = name != 'CMake' or profile != 'android' or re.search(r'cmake version ' + re.escape(lock['cmake']) + r'(?:-g[0-9a-f]+)?(?:\s|$)', output) is not None
        if name == 'Ninja': exact = output.splitlines()[0] == lock['ninja'] if output else False
        record(name, rc == 0 and exact, output.splitlines()[0] if output else "no version output")

    if profile in ("android", "ios", "harmony"):
        editor = discover_editor()
        package = editor.parent.parent / "Info.plist"
        version = None
        if package.is_file():
            try:
                version = plistlib.loads(package.read_bytes()).get("CFBundleShortVersionString")
            except (ValueError, OSError):
                pass
        record("Cocos Creator", editor.is_file() and version == lock["cocosCreator"],
               f"{editor}; detected={version}, required={lock['cocosCreator']}")
    if profile == 'ios':
        for name, command in [('Xcode', ['xcodebuild', '-version']),
                              ('iOS SDK', ['xcrun', '--sdk', 'iphoneos', '--show-sdk-path']),
                              ('iOS Simulator SDK', ['xcrun', '--sdk', 'iphonesimulator', '--show-sdk-path'])]:
            rc, output = run(command)
            record(name, rc == 0, output)
    if profile == "android":
        jhome = java_home()
        rc, output = run([jhome / "bin/java" if jhome else "java", "-version"])
        record("JDK 17", rc == 0 and re.search(r'version "17(?:\.|\")', output) is not None,
               output.splitlines()[0] if output else "not found")
        sdk = Path(os.environ.get("ANDROID_SDK_ROOT", str(ROOT / "work/android-sdk")))
        requirements = {
            "Android platform": sdk / f"platforms/android-{lock['androidCompileSdk']}/android.jar",
            "Android build tools": sdk / f"build-tools/{lock['androidBuildTools']}/aapt2",
            "Android NDK": sdk / f"ndk/{lock['androidNdk']}/build/cmake/android.toolchain.cmake",
            "ADB": sdk / "platform-tools/adb",
        }
        for name, path in requirements.items():
            record(name, path.is_file(), str(path))
        record("Gradle wrapper", (ROOT / "android/gradlew").is_file(),
               str(ROOT / "android/gradlew"))

    if profile == "harmony":
        native = harmony_native_sdk()
        toolchain = native / "build/cmake/ohos.toolchain.cmake"
        record("HarmonyOS native toolchain", toolchain.is_file(), str(toolchain))
        package = native / "oh-uni-package.json"
        try:
            version = json.loads(package.read_text()).get("version")
        except (OSError, ValueError):
            version = None
        record("HarmonyOS native SDK version", isinstance(version, str) and
               lock["harmonyNativeSdk"] in (version, version.rsplit('.', 1)[0]),
               f"{package}; detected={version}, required={lock['harmonyNativeSdk']}")
        for name in ("hvigorw", "ohpm", "hdc"):
            found = shutil.which(name)
            record(name, found is not None, found or "not found")

    return {"schema": 1, "profile": profile,
            "status": "PASS" if all(c["status"] == "PASS" for c in checks) else "BLOCKED",
            "checks": checks,
            "deferred": ([{"target": "harmony-har", "reason": "Creator export, HAR embedding and device acceptance remain pending."}]
                         if profile == "harmony" else
                         [{"target": "ios-sdk", "reason": "Standalone iOS demo enabled; reusable SDK and online acceptance remain pending."}])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=["core", "android", "ios", "harmony"], default="android")
    parser.add_argument("--json", type=Path, help="Optional report file; parent must exist")
    args = parser.parse_args()
    report = inspect(args.profile)
    if args.json:
        args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    for c in report["checks"]:
        print(f"[{c['status']}] {c['name']}: {c['detail']}")
    if args.profile == "harmony":
        print("[PENDING] Harmony HAR export, host embedding and device validation are not covered by environment checks.")
    else:
        print("[PENDING] Full iOS SDK; standalone demo is enabled. Environment checks do not prove runtime validation.")
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
