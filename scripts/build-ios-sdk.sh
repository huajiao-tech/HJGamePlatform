#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
exec python3 "$BILLIARDS_ROOT/scripts/build-dynamic-sdk.py" --platform ios --variant "${SDK_VARIANT:-release}" "$@"
