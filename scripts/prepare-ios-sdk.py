#!/usr/bin/env python3
"""Compatibility command for the single dynamic iOS Core adapter generator.
Pass --project from export-dynamic-cocos.py. The obsolete static export cannot
be mixed with V2/Core resources.
"""
import os,sys
from pathlib import Path
os.execv(sys.executable,[sys.executable,str(Path(__file__).with_name('prepare-ios-dynamic.py')),*sys.argv[1:]])
