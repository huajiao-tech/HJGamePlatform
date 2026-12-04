#!/usr/bin/env bash

set -euo pipefail

watermelon_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
watermelon_project_dir="$(cd -- "${watermelon_script_dir}/.." && pwd)"
watermelon_creator_bin="${WATERMELON_CREATOR_BIN:-/Applications/CocosCreator.app/Contents/MacOS/CocosCreator}"
watermelon_java_home="${WATERMELON_JAVA_HOME:-${JAVA_HOME:-}}"
if [[ -z "${watermelon_java_home}" ]] && [[ "$(uname -s)" == "Darwin" ]]; then
  watermelon_java_home="$(/usr/libexec/java_home -v 17 2>/dev/null || true)"
fi
watermelon_android_sdk="${WATERMELON_ANDROID_SDK:-${ANDROID_HOME:-${ANDROID_SDK_ROOT:-${HOME}/Library/Android/sdk}}}"
watermelon_android_ndk="${WATERMELON_ANDROID_NDK:-${watermelon_android_sdk}/ndk/23.1.7779620}"
watermelon_native_dir="${watermelon_project_dir}/build/android/proj"
watermelon_creator_home="${WATERMELON_CREATOR_HOME:-${watermelon_project_dir}/work/creator-home}"
watermelon_log_dir="${watermelon_project_dir}/artifacts/logs"
watermelon_creator_log="${watermelon_log_dir}/cocos-android-build.log"
watermelon_apk="${watermelon_native_dir}/build/cocos-watermelon/outputs/apk/debug/cocos-watermelon-debug.apk"
watermelon_generated_config="${watermelon_project_dir}/work/android-build-config.json"

for watermelon_required_path in \
  "${watermelon_java_home}/bin/java" \
  "${watermelon_android_sdk}/platforms" \
  "${watermelon_android_ndk}"; do
  if [[ ! -e "${watermelon_required_path}" ]]; then
    printf 'Missing Android build prerequisite: %s\n' "${watermelon_required_path}" >&2
    exit 1
  fi
done

mkdir -p "${watermelon_creator_home}" "${watermelon_log_dir}" "${watermelon_project_dir}/work"
node -e '
const fs = require("fs");
const [source, output, sdk, ndk, javaHome] = process.argv.slice(1);
const config = JSON.parse(fs.readFileSync(source, "utf8"));
Object.assign(config.packages.android, {
  sdkPath: sdk,
  ndkPath: ndk,
  javaHome,
  javaPath: `${javaHome}/bin/java`,
});
fs.writeFileSync(output, `${JSON.stringify(config, null, 2)}\n`);
' "${watermelon_project_dir}/build-configs/android.json" \
  "${watermelon_generated_config}" \
  "${watermelon_android_sdk}" \
  "${watermelon_android_ndk}" \
  "${watermelon_java_home}"

export JAVA_HOME="${watermelon_java_home}"
export ANDROID_HOME="${watermelon_android_sdk}"
cd "${watermelon_project_dir}"

set +e
"${watermelon_creator_bin}" \
  --home "${watermelon_creator_home}" \
  --project "${watermelon_project_dir}" \
  --build "configPath=${watermelon_generated_config}" \
  >"${watermelon_creator_log}" 2>&1
watermelon_creator_exit=$?
set -e

# Creator 3.8.8 uses 36 as the successful command-line build exit code.
if [[ "${watermelon_creator_exit}" -ne 0 && "${watermelon_creator_exit}" -ne 36 ]]; then
  tail -n 80 "${watermelon_creator_log}" >&2
  exit "${watermelon_creator_exit}"
fi

watermelon_main_config="${watermelon_project_dir}/build/android/data/assets/main/cc.config.json"
if [[ ! -f "${watermelon_main_config}" ]] || ! grep -Fq '9a286e38-2238-4f04-9f70-694a645d3358' "${watermelon_main_config}"; then
  tail -n 60 "${watermelon_creator_log}" >&2
  printf 'Android build is missing the configured main scene.\n' >&2
  exit 1
fi

node "${watermelon_script_dir}/verify-powerup-bundle.cjs" android "${watermelon_project_dir}/build/android/data"

if ! "${watermelon_native_dir}/gradlew" \
  --project-dir "${watermelon_native_dir}" \
  --no-daemon \
  assembleDebug \
  -PPROP_COMPILE_SDK_VERSION=34 \
  -PPROP_MIN_SDK_VERSION=24 \
  -PPROP_TARGET_SDK_VERSION=34 \
  -PPROP_BUILD_TOOLS_VERSION=35.0.0 \
  >"${watermelon_log_dir}/gradle-android-build.log" 2>&1; then
  tail -n 80 "${watermelon_log_dir}/gradle-android-build.log" >&2
  exit 1
fi

if [[ ! -s "${watermelon_apk}" ]]; then
  printf 'Android build did not produce the expected APK.\n' >&2
  exit 1
fi

printf 'APK: %s\n' "${watermelon_apk}"
