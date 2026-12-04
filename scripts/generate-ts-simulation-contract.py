#!/usr/bin/env python3
"""Bind the TS implementation to the authority used for differential verification."""
import argparse
import json
from pathlib import Path
from hjgame import ts_simulation

parser = argparse.ArgumentParser()
parser.add_argument('--check', action='store_true')
args = parser.parse_args()
game = Path(__file__).resolve().parents[1] / 'game'
if not args.check:
    (game / ts_simulation.MANIFEST).write_text(json.dumps(ts_simulation.describe(game), indent=2) + '\n')
print(ts_simulation.verify(game)['authoritySimulationId'])
