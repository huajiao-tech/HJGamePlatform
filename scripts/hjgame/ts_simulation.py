"""Source-bound TS calculation proof, independent of the installed Native calculator."""
import hashlib
import re
from pathlib import Path
from . import project

SOURCES = (
    'assets/scripts/PracticeCore.ts', 'assets/scripts/Prediction.ts',
    'assets/scripts/SimulationIdentity.ts',
    *('assets/scripts/simulation/' + name + '.ts' for name in
      ('PhysicsAdapter', 'RecoveredCore', 'NativeDemo', 'Geometry', 'Physics', 'Rules', 'LocalMatch', 'TsPractice', 'TsPrediction')),
)
MANIFEST = 'simulation-ts-contract.json'


def describe(directory):
    directory = Path(directory)
    identity = project.relative_file(directory, 'assets/scripts/SimulationIdentity.ts').read_text()
    match = re.search(r'export const SIMULATION_ID = "(sim-[a-f0-9]{64})";', identity)
    if not match:
        raise ValueError('TS game has no authoritative simulation identity')
    inputs = {name: hashlib.sha256(project.relative_file(directory, name).read_bytes()).hexdigest()
              for name in SOURCES}
    return dict(schemaVersion=1, authoritySimulationId=match.group(1), logicHz=200, predictionHz=200, inputs=inputs)


def verify(directory):
    directory = Path(directory)
    actual = project.strict_json(project.relative_file(directory, MANIFEST).read_bytes())
    if actual != describe(directory):
        raise ValueError('Stale TypeScript simulation contract; regenerate and verify against authority')
    return actual
