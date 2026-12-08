#!/usr/bin/env python3
"""Build a fixed Launcher and the current source game's independent native Bundle.

The staging layout is generated; it never moves/overwrites the mainline Web assets or
their metadata. Distribution mode requires a clean exact commit. Probe mode is local only.
"""
import argparse
import hashlib
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from hjgame.creator import executable as creator_executable
from public_license_metadata import split_cocos_file_header, strip_cocos_file_header

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = "1f8c00fd-a833-4c81-96be-0145cc107b6e"
ANDROID_CREATOR_HEADERS = (
    "cocos/bindings/sebind/class.inl",
    "cocos/platform/StdC.h",
    "cocos/renderer/pipeline/custom/LayoutGraphUtils.cpp",
    "cocos/renderer/pipeline/custom/NativeFactory.cpp",
    "cocos/renderer/pipeline/custom/NativeProgramLibrary.cpp",
    "cocos/scene/RangedDirectionalLight.cpp",
    "cocos/scene/RangedDirectionalLight.h",
)


def stage_android_native_engine(engine, project):
    """Give CMake one private source tree, including relative header includes."""
    native = engine / "native"
    staged_engine = project / "creator-engine"
    staged_native = staged_engine / "native"
    staged_native.mkdir(parents=True, exist_ok=True)
    shutil.copytree(native / "cocos", staged_native / "cocos", dirs_exist_ok=True)
    # Share unmodified tooling and prebuilts with the pinned installation.
    for source, target in (
        (engine / "templates", staged_engine / "templates"),
        *((path, staged_native / path.name) for path in native.iterdir() if path.name != "cocos"),
    ):
        if not target.is_symlink():
            target.symlink_to(source, target_is_directory=source.is_dir())
        elif target.readlink() != source:
            raise ValueError(f"Staged Android engine input changed: {target}")
    notices = []
    for relative in ANDROID_CREATOR_HEADERS:
        source = (native / relative).read_bytes()
        header, body = split_cocos_file_header(source)
        if b"solely to develop games" not in header:
            raise ValueError(f"Expected the original Creator declaration in native/{relative}")
        # Preserve source line numbers, including any use of __LINE__.
        line_count = source.count(b"\n") - body.count(b"\n")
        bom = b"\xef\xbb\xbf" if body.startswith(b"\xef\xbb\xbf") else b""
        (staged_native / relative).write_bytes(bom + b"\n" * line_count + body.removeprefix(bom))
        notices.append(f"native/{relative}\n".encode() + header)
    (staged_engine / "COCOS_SOURCE_NOTICES.txt").write_bytes(b"\n\n".join(notices) + b"\n")


def creator_environment(platform):
    environment = os.environ.copy()
    if platform == 'ios':
        # Desktop shells may inherit a macOS SDKROOT. Creator's generated iOS
        # CMake project otherwise consumes that SDK before our explicit build.
        environment['SDKROOT'] = subprocess.check_output(
            ['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'], text=True).strip()
    return environment


def validate_export(project, platform, include_core_test_game=False):
    """Creator exit 36 is insufficient: missing importers can export empty bundles."""
    data = project / "build" / platform / "data"
    required = {"main": "db://assets/launcher/Launcher.scene",
                "billiards": "db://assets/billiards/scenes/EmbeddingProbe.scene"}
    if include_core_test_game:
        required["core-smoke"] = "db://assets/core-smoke/Smoke.scene"
    for name, scene in required.items():
        folder = data / "assets" / name
        config = json.loads((folder / "cc.config.json").read_text())
        if config.get("name") != name or scene not in config.get("scenes", {}):
            raise ValueError(f"Missing exported {name} entry scene: {scene}")
        if not config.get("hasPreloadScript") or not (folder / "index.js").is_file():
            raise ValueError(f"Missing exported {name} scripts")
        if name != "main" and config.get("deps"):
            raise ValueError(f"Dynamic Bundle depends on another Bundle: {name}")
        if not any((folder / "import").rglob("*.json")):
            raise ValueError(f"Missing serialized assets: {name}")
    settings = json.loads((data / "src/settings.json").read_text())
    if settings.get("launch", {}).get("launchScene") != required["main"] or not (data / "main.js").is_file():
        raise ValueError("Export does not boot the fixed Launcher")
    # Reject silent fallback to the '*' importer even if stale output exists.
    for meta in (project / "assets").rglob("*.meta"):
        source = Path(str(meta)[:-5])
        expected = {".scene": "scene", ".ts": "typescript"}.get(source.suffix)
        if expected and json.loads(meta.read_text()).get("importer") != expected:
            raise ValueError(f"Creator did not import {source.name} as {expected}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=("android", "ios"), required=True)
    parser.add_argument("--variant", choices=("debug", "release"), default="debug")
    parser.add_argument("--allow-dirty-probe", action="store_true")
    parser.add_argument("--prepare-only", action="store_true")
    parser.add_argument("--include-core-test-game", action="store_true", help="Export the verification-only core-smoke Bundle; never a production catalog entry")
    parser.add_argument("--attempt", type=int, choices=(1, 2, 3), default=1, help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        creator = creator_executable()
        from cocos_audio_adapter import stage_engine_scripts
        audio_script_inputs = stage_engine_scripts(creator.parents[2] / 'Contents/Resources/resources/3d/engine')
    except ValueError as error:
        raise SystemExit(str(error))
    status = subprocess.check_output(["git", "-C", str(ROOT), "status", "--porcelain", "--untracked-files=all"], text=True)
    if status and not args.allow_dirty_probe:
        raise SystemExit("Distribution requires a clean SDK source commit; use --allow-dirty-probe only for local experiments")
    commit = subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip()
    lock = json.loads((ROOT / "toolchain.lock.json").read_text())
    inputs = [p for folder in (ROOT / "game/assets", ROOT / "game/settings") for p in folder.rglob("*") if p.is_file()]
    inputs += [ROOT / "game/package.json", ROOT / f"game/build-{args.platform}.json", ROOT / "toolchain.lock.json", Path(__file__)]
    inputs += [p for p in (ROOT / "assets/audio").rglob("*") if p.is_file()]
    if args.include_core_test_game:
        inputs += [p for p in (ROOT / "tests/game-fixtures/core-smoke").rglob("*") if p.is_file()]
    records = [{"path": str(p.relative_to(ROOT)), "sha256": hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(inputs)]
    identity = {"sourceCommit": commit, "dirtyProbe": bool(status), "inputs": records, "audioScriptInputs": audio_script_inputs}
    fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    # Content-addressed staging prevents stale deleted inputs from leaking into the next build.
    destination = ROOT / "build/dynamic-project" / f"{fingerprint[:20]}-{args.platform}-{args.variant}-a{args.attempt}"
    marker = destination / "hjgame-source.json"
    if destination.exists():
        if not marker.is_file() or json.loads(marker.read_text()).get("inputSha256") != fingerprint:
            raise SystemExit("Existing dynamic project has unknown ownership; refusing to overwrite it")
    else:
        destination.mkdir(parents=True)
        shutil.copy2(ROOT / "game/package.json", destination / "package.json")
        shutil.copytree(ROOT / "game/settings", destination / "settings")
        assets = destination / "assets"
        assets.mkdir()
        shutil.copytree(ROOT / "game/assets/launcher", assets / "launcher")
        shutil.copy2(ROOT / "game/assets/launcher.meta", assets / "launcher.meta")
        bundle = assets / "billiards"
        bundle.mkdir()
        for source in sorted((ROOT / "game/assets").iterdir()):
            if source.name in ("launcher", "launcher.meta") or source.name.startswith("."):
                continue
            target = bundle / source.name
            if source.is_symlink():
                raise SystemExit("Source asset symlinks are not accepted")
            if source.is_dir():
                shutil.copytree(source, target)
            else:
                shutil.copy2(source, target)
        # resources is nested within the game Bundle, not another independent Cocos bundle.
        resources_meta = bundle / "resources.meta"
        resources = json.loads(resources_meta.read_text())
        resources["userData"] = {}
        resources_meta.write_text(json.dumps(resources, indent=2) + "\n")
        (assets / "billiards.meta").write_text(json.dumps({
            "ver": "1.2.0", "importer": "directory", "imported": True,
            "uuid": "6b51b35a-5427-4d06-8f35-8e24931a9761", "files": [], "subMetas": {},
            "userData": {"isBundle": True, "bundleName": "billiards", "priority": 8, "bundleConfigID": "default"},
        }, indent=2) + "\n")
        if args.include_core_test_game:
            shutil.copytree(ROOT / "tests/game-fixtures/core-smoke", assets / "core-smoke")
            (assets / "core-smoke.meta").write_text(json.dumps({
                "ver": "1.2.0", "importer": "directory", "imported": True,
                "uuid": "b84080cb-e7dc-49b4-a970-bf1727e752a8", "files": [], "subMetas": {},
                "userData": {"isBundle": True, "bundleName": "core-smoke", "priority": 8, "bundleConfigID": "default"},
            }, indent=2) + "\n")
        marker.write_text(json.dumps({"sourceCommit": commit, "dirtyProbe": bool(status), "inputSha256": fingerprint,
            "platform": args.platform, "variant": args.variant, "inputs": records}, indent=2) + "\n")
    config = json.loads((ROOT / f"game/build-{args.platform}.json").read_text())
    config.update(name="HJGameLauncher", debug=args.variant == "debug", startScene=LAUNCHER,
                  scenes=[{"url": "db://assets/launcher/Launcher.scene", "uuid": LAUNCHER}])
    if args.platform == "android":
        sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
        if not sdk or not Path(sdk).is_dir():
            raise SystemExit("ANDROID_HOME/ANDROID_SDK_ROOT must point to the installed Android SDK")
        config["packages"]["android"].update(sdkPath=sdk, ndkPath=str(Path(sdk) / "ndk" / lock["androidNdk"]),
                                               apiLevel=lock["androidCompileSdk"], packageName="dev.gameplatform.launcher")
        if os.environ.get("JAVA_HOME"):
            config["packages"]["android"].update(javaHome=os.environ["JAVA_HOME"], javaPath=str(Path(os.environ["JAVA_HOME"]) / "bin/java"))
    config_path = destination / "hjgame-build.json"
    config_path.write_text(json.dumps(config, indent=2) + "\n")
    if not args.prepare_only:
        log = destination / "creator-export.log"
        # Creator's importer/compiler startup is not safe under concurrent CLI
        # exports. Serialize this workspace's editor jobs, not Native builds.
        with (ROOT / "build/dynamic-project/.creator-export.lock").open("a") as editor_lock:
            fcntl.flock(editor_lock, fcntl.LOCK_EX)
            with log.open("wb") as output:
                result = subprocess.run([str(creator), "--project", str(destination), "--build", f"configPath={config_path}"], cwd=destination, env=creator_environment(args.platform), stdout=output, stderr=subprocess.STDOUT)
        text = log.read_text(errors="replace")
        importer_missing = any("Can not find the importer" in item.read_text(errors="replace")
                               for item in (destination / "temp/asset-db/log").glob("*.log"))
        if importer_missing:
            # Creator 3.8 can signal asset-db ready before its importers exist.
            # Never reuse the rewritten '*' metadata or partial output. Retry
            # in a separate source-derived project, with a hard three-run cap.
            if args.attempt < 3:
                print(f"Creator importer startup failed; preserving {log} and retrying in a fresh project", file=sys.stderr)
                subprocess.run([sys.executable, str(Path(__file__).resolve()), *sys.argv[1:], "--attempt", str(args.attempt + 1)], check=True)
                return
            raise SystemExit(f"Creator importers unavailable after three isolated attempts; see {log}")
        if result.returncode != 36 or any(message in text for message in (" is missing or invalid", "构建任务执行失败", "Error EFX", "当前初始场景不存在")):
            raise SystemExit(f"Creator export failed ({result.returncode}); see {log}")
        data = destination / "build" / args.platform / "data"
        validate_export(destination, args.platform, args.include_core_test_game)
        engine_scripts = list((destination / ('build/' + args.platform + '/data')).rglob('*.js'))
        if not any('hjGameCocosAudioState' in item.read_text(errors='replace') for item in engine_scripts):
            raise SystemExit('Exported Cocos engine lacks the pinned audio playback policy adapter')
        native = destination / 'native/engine'
        notices = []
        for path in sorted(native.rglob('*')):
            if path.is_file() and path.suffix in ('.cpp', '.h', '.java', '.m', '.mm'):
                header = strip_cocos_file_header(path)
                if header:
                    notices.append(str(path.relative_to(native)).encode() + b'\n' + header)
        if notices:
            (native / 'COCOS_SOURCE_NOTICES.txt').write_bytes(b'\n\n'.join(notices) + b'\n')
        # Preserve the mainline Native short-effect assets, but distribute them
        # only inside the independently verified game package.
        shutil.copytree(ROOT / "assets/audio", data / "assets/billiards/sound", dirs_exist_ok=True)
        if args.platform == "android":
            stage_android_native_engine(creator.parents[1] / "Resources/resources/3d/engine", destination)
            # Core's detached reset is reviewed for GLES3. Do not silently fall
            # back to an unadapted GLES2 renderer after a GLES3 driver failure.
            (destination / "native/engine/common/localCfg.cmake").write_text(
                'get_filename_component(COCOS_X_PATH "${CMAKE_CURRENT_LIST_DIR}/../../../creator-engine/native" ABSOLUTE)\n'
                'set(CC_USE_GLES2 OFF)\nset(CC_USE_GLES3 ON)\nset(CC_USE_VULKAN OFF)\nset(USE_AUDIO ON)\n')
    print(json.dumps({"project": str(destination), "sourceCommit": commit, "inputSha256": fingerprint,
                      "probeOnly": args.allow_dirty_probe, "exported": not args.prepare_only}))


if __name__ == "__main__":
    main()
