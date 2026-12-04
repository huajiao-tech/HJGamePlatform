"""Public SDK capability versions only. Pod candidates are handled by iOS tooling."""
import re
PATTERN = re.compile(r'(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})')
def parse(value):
    if not isinstance(value, str) or not PATTERN.fullmatch(value):
        raise ValueError('SDK version must contain three canonical numeric segments (0–999)')
    return tuple(int(part) for part in value.split('.'))
def require(actual, minimum):
    if parse(actual) < parse(minimum):
        raise ValueError('SDK upgrade required: installed ' + actual + ', required ' + minimum)
def read_public(root):
    value = (root / 'VERSION').read_text().strip()
    parse(value)
    return value
