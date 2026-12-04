#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
BILLIARDS_ENGINE="$(dirname "$COCOS_CREATOR")/../Resources/resources/3d/engine"
BILLIARDS_TYPECHECK_PROJECT="${1:-$BILLIARDS_ROOT/game}"
if [[ ! -f "$BILLIARDS_TYPECHECK_PROJECT/temp/tsconfig.cocos.json" ]]; then
  echo 'Import/export the Cocos project first to generate engine declarations.' >&2
  exit 1
fi
node "$BILLIARDS_ENGINE/node_modules/typescript/bin/tsc" --project "$BILLIARDS_TYPECHECK_PROJECT/tsconfig.json" --noEmit
