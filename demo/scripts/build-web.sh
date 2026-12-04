#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
node_bin="${HJGAME_NODE:-$(command -v node)}"
[[ "$("$node_bin" --version)" == v20.* ]] || { echo 'Set HJGAME_NODE to the installed Node 20 executable.' >&2; exit 1; }
export PATH="$(dirname "$node_bin"):$PATH" GOTOOLCHAIN=local
go_bin="${HJGAME_GO:-$root/work/tools/go/bin/go}"
[[ "$("$go_bin" version)" == 'go version go1.26.2 '* ]] || { echo 'Go 1.26.2 required.' >&2; exit 1; }
origin="${DEMO_PUBLIC_ORIGIN:-}"
[[ -n "$origin" ]] || { echo 'Set DEMO_PUBLIC_ORIGIN to the Demo HTTPS origin.' >&2; exit 1; }
build_option=
release_option=
if [[ $# -eq 1 && "$1" == "--standalone" ]]; then
    build_option=--cocos-only
    release_option=-standalone
elif [[ $# -ne 0 ]]; then
    echo 'Usage: build-web.sh [--standalone]' >&2
    exit 1
fi
bash "$root/scripts/build-h5.sh" ${build_option:+"$build_option"}
if [[ -n "$release_option" ]]; then
    python3 "$root/scripts/verify-web-without-spine.py" "$root/game/build/h5-preview"
fi
stage="$(mktemp -d "$root/work/demo-web-source.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
cp -R "$root/game/build/h5-preview/." "$stage/"
if [[ $# -eq 0 ]]; then
    cp "$root/build/wasm/billiards-core.wasm" "$stage/"
fi
cp -R "$root/assets/audio" "$stage/audio"
cp -R "$root/third_party" "$stage/third_party"
python3 "$root/scripts/public_license_metadata.py" --if-public web-billiards "$stage"
"$go_bin" -C "$root/demo" run ./cmd/web-release ${release_option:+"$release_option"} --source "$stage" --out "$root/dist/demo-web" --source-sha "$(git -C "$root" rev-parse HEAD)" --origin "$origin"
if [[ -n "$release_option" ]]; then
    source "$root/scripts/env.sh"
    gomoku_output="$(python3 "$root/scripts/build-gomoku-h5.py" --standalone | tail -n 1)"
    WATERMELON_CREATOR_BIN="$COCOS_CREATOR" bash "$root/cocos-watermelon/scripts/build-web.sh"
    for game in gomoku watermelon; do
        if [[ "$game" == gomoku ]]; then
            output="$gomoku_output"
            game_id=20000002
        else
            output="$root/cocos-watermelon/build/web"
            game_id=20000003
        fi
        python3 "$root/scripts/verify-web-without-spine.py" "$output"
        mkdir -p "$stage/$game"
        cp -R "$output/." "$stage/$game/"
        cp -R "$root/third_party" "$stage/$game/third_party"
        python3 "$root/scripts/public_license_metadata.py" --if-public "web-$game" "$stage/$game"
        python3 - "$stage/$game/index.html" <<'PY'
from pathlib import Path
import re
import sys

path = Path(sys.argv[1])
html, count = re.subn(r'<head(?:\s[^>]*)?>', lambda m: m[0] +
    '<script>if(parent!==window&&parent.location.origin===location.origin){window.cocosGameRuntime=parent.demoGameRuntime?.(window);}</script>',
    path.read_text(), count=1, flags=re.IGNORECASE)
if count != 1:
    raise SystemExit('Cocos HTML head missing')
path.write_text(html)
PY
        "$go_bin" -C "$root/demo" run ./cmd/web-release -standalone -game-id "$game_id" --source "$stage/$game" --out "$root/dist/demo-web" --source-sha "$(git -C "$root" rev-parse HEAD)" --origin "$origin"
    done
fi
