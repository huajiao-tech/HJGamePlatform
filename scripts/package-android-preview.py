#!/usr/bin/env python3
"""Compatibility command: package the same audited dynamic Core/V2 distribution."""
import os,sys
from pathlib import Path
os.execv(sys.executable,[sys.executable,str(Path(__file__).with_name('build-dynamic-sdk.py')),'--platform','android','--variant','debug',*sys.argv[1:]])
