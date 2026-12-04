import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('repo_doctor',ROOT/'scripts/doctor.py')
doctor=importlib.util.module_from_spec(spec);spec.loader.exec_module(doctor)


class DoctorVersionTests(unittest.TestCase):
    def inspect(self,cmake,ninja):
        def run(argv):
            name=Path(argv[0]).name
            return 0,cmake if name=='cmake' else ninja if name=='ninja' else 'openjdk version "17.0.20"' if name=='java' else 'Apple clang'
        with patch.object(doctor,'run',side_effect=run):
            return {item['name']:item['status'] for item in doctor.inspect('android')['checks']}

    def test_official_android_cmake_git_suffix_is_not_a_version_downgrade(self):
        self.assertEqual(self.inspect('cmake version 3.31.1-g0a10cd6','1.12.1')['CMake'],'PASS')
        for version in ('3.31.10','3.31.0','3.31.1-unknown'):
            self.assertEqual(self.inspect('cmake version '+version,'1.12.1')['CMake'],'MISSING')

    def test_ninja_must_match_lock_not_merely_exist(self):
        self.assertEqual(self.inspect('cmake version 3.31.1','1.12.1')['Ninja'],'PASS')
        self.assertEqual(self.inspect('cmake version 3.31.1','1.10.2')['Ninja'],'MISSING')

    def test_harmony_api26_sdk_build_suffix_is_not_pinned(self):
        with tempfile.TemporaryDirectory() as temporary:
            native = Path(temporary)
            for version, expected in [('26.0.0.105', 'PASS'), ('26.0.0.106', 'PASS'), ('6.0.1.112', 'MISSING')]:
                with self.subTest(version=version):
                    (native / 'oh-uni-package.json').write_text(json.dumps(dict(version=version)))
                    with patch.object(doctor, 'harmony_native_sdk', return_value=native):
                        checks = {item['name']:item['status'] for item in doctor.inspect('harmony')['checks']}
                    self.assertEqual(checks['HarmonyOS native SDK version'], expected)


if __name__=='__main__':unittest.main()
