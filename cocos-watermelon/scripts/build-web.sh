#!/usr/bin/env bash

set -euo pipefail

watermelon_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
watermelon_project_dir="$(cd -- "${watermelon_script_dir}/.." && pwd)"
watermelon_creator_bin="${WATERMELON_CREATOR_BIN:-/Applications/CocosCreator.app/Contents/MacOS/CocosCreator}"
watermelon_creator_home="${WATERMELON_CREATOR_HOME:-${watermelon_project_dir}/work/creator-home}"
watermelon_log_dir="${watermelon_project_dir}/artifacts/logs"
watermelon_creator_log="${watermelon_log_dir}/cocos-web-build.log"

mkdir -p "${watermelon_creator_home}" "${watermelon_log_dir}"

set +e
"${watermelon_creator_bin}" \
  --home "${watermelon_creator_home}" \
  --project "${watermelon_project_dir}" \
  --build "configPath=${watermelon_project_dir}/build-configs/web.json" \
  >"${watermelon_creator_log}" 2>&1
watermelon_creator_exit=$?
set -e

if [[ "${watermelon_creator_exit}" -ne 0 && "${watermelon_creator_exit}" -ne 36 ]]; then
  tail -n 80 "${watermelon_creator_log}" >&2
  exit "${watermelon_creator_exit}"
fi

watermelon_main_config="${watermelon_project_dir}/build/web/assets/main/config.json"
if [[ ! -f "${watermelon_main_config}" ]] || ! grep -Fq '9a286e38-2238-4f04-9f70-694a645d3358' "${watermelon_main_config}"; then
  tail -n 80 "${watermelon_creator_log}" >&2
  printf 'Web build is missing the configured main scene.\n' >&2
  exit 1
fi

node "${watermelon_script_dir}/verify-powerup-bundle.cjs" web "${watermelon_project_dir}/build/web"

printf 'Web build: %s\n' "${watermelon_project_dir}/build/web"
