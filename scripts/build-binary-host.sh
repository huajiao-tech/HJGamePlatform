#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
BILLIARDS_BINARY="$BILLIARDS_ROOT/android/binary-host"
mkdir -p "$BILLIARDS_BINARY/app/libs"
cp "$BILLIARDS_ROOT/dist/android-playable-preview/"*.aar "$BILLIARDS_BINARY/app/libs/"
printf 'sdk.dir=%s\n' "$ANDROID_SDK_ROOT" > "$BILLIARDS_BINARY/local.properties"
"$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle" -p "$BILLIARDS_BINARY" :app:assembleDebug :app:lintDebug --console=plain
python3 - "$BILLIARDS_ROOT" <<'PY'
from pathlib import Path
import sys,zipfile
r=Path(sys.argv[1]);s=r/'android/binary-host'
with zipfile.ZipFile(r/'dist/billiards-binary-host.zip','w',zipfile.ZIP_DEFLATED) as z:
    for p in s.rglob('*'):
        rel=p.relative_to(s)
        if p.is_file() and not any(x in rel.parts for x in ('build','.gradle')) and p.name!='local.properties':z.write(p,rel)
    for name in ['gradlew','gradlew.bat','gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties']:
        z.write(r/'android'/name,name)
    for p in (r/'third_party').rglob('*'):
        if p.is_file():z.write(p,p.relative_to(r))
print('Built independent binary host ZIP (2 AARs, source, Gradle wrapper).')
PY
