"""Resolve one explicitly configured Creator shared by all worktrees."""
import os
from pathlib import Path


def executable():
    for name in ('HJGAME_CREATOR', 'COCOS_CREATOR'):
        value = os.environ.get(name)
        if value:
            path = Path(value)
            if not path.is_file() or not os.access(path, os.X_OK):
                raise ValueError(f'{name} must point to an executable Cocos Creator file: {path}')
            return path.resolve()
    raise ValueError('Cocos Creator is not configured. Set HJGAME_CREATOR or COCOS_CREATOR to the Creator executable.')


if __name__ == '__main__':
    try:
        print(executable())
    except ValueError as error:
        raise SystemExit(str(error))
