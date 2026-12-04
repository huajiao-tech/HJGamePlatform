#!/usr/bin/env python3
"""Check delivered error implementations; no publication, manifest mutation or runtime claims."""
import argparse,json
from pathlib import Path
from hjgame.errors import verify_artifact
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--platform',choices=('android','ios','harmony'),required=True)
p.add_argument('--path',type=Path,required=True)
p.add_argument('--report',type=Path)
a=p.parse_args();result=verify_artifact(a.path,a.platform)
raw=json.dumps(result,ensure_ascii=False,indent=2)+'\n'
if a.report:
    a.report.parent.mkdir(parents=True,exist_ok=True);a.report.write_text(raw)
print(raw,end='')
