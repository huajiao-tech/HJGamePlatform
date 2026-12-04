#!/usr/bin/env python3
"""Real Xcode template/Archive regression. Fixtures do not certify the SDK or host."""
import json
import os
import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from ios_artifact import FRAMEWORK_IDENTIFIERS, SWIFT_FRAMEWORKS, sdk_identity, validate_framework

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(sys.platform == 'darwin', 'Real Framework archive tests require macOS/Xcode')
class FrameworkBuildTests(unittest.TestCase):
    def test_template_metadata_archive_and_xcframework(self):
        work = ROOT / 'work'
        work.mkdir(exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix='ios-framework-baseline-', dir=work))
        self.output = output
        identity = sdk_identity((ROOT / 'VERSION').read_text().strip(),
                                (ROOT / 'SDK_DISTRIBUTION_VERSION').read_text().strip())
        cmake = ROOT / 'work/tools/CocosCreator.app/Contents/Resources/tools/cmake/bin/cmake'
        source = output / 'source'
        source.mkdir()
        lines = ['cmake_minimum_required(VERSION 3.24)', 'set(CMAKE_SYSTEM_NAME iOS)',
                 'project(FrameworkBaseline LANGUAGES C OBJC Swift)',
                 'set(CMAKE_OSX_ARCHITECTURES arm64)', 'set(CMAKE_OSX_DEPLOYMENT_TARGET 15.0)',
                 f'set(HJ_ROOT "{ROOT}")',
                 'include("${HJ_ROOT}/ios/sdk/Dynamic/FrameworkSettings.cmake")']
        for name, identifier in FRAMEWORK_IDENTIFIERS.items():
            headers = [f'{name}.h']
            for header in headers:
                (source / header).write_text('#import <Foundation/Foundation.h>\n')
            dependency = '' if name == 'HJGameCore' else 'extern int fixture_HJGameCore(void);\n'
            result = '42' if name == 'HJGameCore' else 'fixture_HJGameCore()'
            (source / f'{name}.m').write_text(dependency + f'int fixture_{name}(void) {{ return {result}; }}\n')
            sources = [f'{name}.m', *headers]
            if name in SWIFT_FRAMEWORKS:
                imports = 'import Foundation\n'
                (source / f'{name}.swift').write_text(
                    imports + f'@objc public class {name}Probe: NSObject {{ @objc public let value = 42 }}\n')
                sources.append(f'{name}.swift')
            lines += [f'add_library({name} SHARED {" ".join(sources)})',
                      f'set_target_properties({name} PROPERTIES FRAMEWORK TRUE '
                      f'MACOSX_FRAMEWORK_IDENTIFIER {identifier} XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER {identifier} '
                      f'PUBLIC_HEADER "{";".join(str(source / header) for header in headers)}" '
                      f'XCODE_ATTRIBUTE_SWIFT_VERSION "5.0" XCODE_ATTRIBUTE_SWIFT_INSTALL_OBJC_HEADER YES '
                      f'XCODE_ATTRIBUTE_SWIFT_OBJC_INTERFACE_HEADER_NAME "{name}-Swift.h")',
                      f'hj_configure_sdk_framework({name})']
            privacy = ROOT / f'ios/sdk/Privacy/{name}/PrivacyInfo.xcprivacy'
            lines += [f'target_sources({name} PRIVATE "{privacy}")',
                      f'set_source_files_properties("{privacy}" PROPERTIES MACOSX_PACKAGE_LOCATION Resources)']
            if name == 'HJGameCore':
                bundle = 'HJGameLauncher.bundle'
                for filename in ['main.js']:
                    resource = source / bundle / filename
                    resource.parent.mkdir(exist_ok=True)
                    resource.write_text('// fixture only\n' if filename == 'main.js' else '{"fixtureOnly": true}\n')
                lines += [f'hj_add_sdk_resource_bundle({name} "{source / bundle}" {bundle})']
        for name in FRAMEWORK_IDENTIFIERS:
            if name != 'HJGameCore':
                lines += [f'hj_link_sdk_frameworks({name} HJGameCore)']
        lines += ['hj_add_sdk_distribution_scheme(' + ' '.join(FRAMEWORK_IDENTIFIERS) + ')']
        (source / 'CMakeLists.txt').write_text('\n'.join(lines) + '\n')
        # Independent native Xcode target uses the Framework product template
        # settings, rather than the CMake helper under test.
        reference = output / 'reference.rb'
        reference.write_text('''require 'xcodeproj'
project = Xcodeproj::Project.new(ARGV.fetch(0))
target = project.new_target(:framework, 'Reference', :ios, '15.0')
group = project.main_group.new_group('Source')
target.source_build_phase.add_file_reference(group.new_file(ARGV.fetch(1)))
header = target.headers_build_phase.add_file_reference(group.new_file(ARGV.fetch(2)))
header.settings = { 'ATTRIBUTES' => ['Public'] }
target.build_configurations.each do |config|
  config.build_settings.merge!({ 'PRODUCT_BUNDLE_IDENTIFIER' => 'com.example.Reference',
    'GENERATE_INFOPLIST_FILE' => 'YES', 'MARKETING_VERSION' => ARGV.fetch(3),
    'CURRENT_PROJECT_VERSION' => ARGV.fetch(4), 'DEVELOPMENT_LANGUAGE' => 'en',
    'DEFINES_MODULE' => 'YES', 'BUILD_LIBRARY_FOR_DISTRIBUTION' => 'YES',
    'INSTALL_PATH' => '$(LOCAL_LIBRARY_DIR)/Frameworks', 'SKIP_INSTALL' => 'NO',
    'DEBUG_INFORMATION_FORMAT' => 'dwarf-with-dsym' })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.save_as(project.path, 'Reference', true)
''')
        (source / 'Reference.m').write_text('int fixture_reference(void) { return 42; }\n')
        (source / 'Reference.h').write_text('int fixture_reference(void);\n')
        gems = str(ROOT / 'work/tools/cocoapods-1.16.2')
        self.run_command(['ruby', reference, output / 'Reference.xcodeproj', source / 'Reference.m',
                          source / 'Reference.h', identity['sdkVersion'], identity['bundleVersion']],
                         'reference-project', env=dict(os.environ, GEM_HOME=gems, GEM_PATH=gems))
        reports = {name: {} for name in FRAMEWORK_IDENTIFIERS}
        archives = {name: [] for name in FRAMEWORK_IDENTIFIERS}
        for target, sdk, destination in [('device', 'iphoneos', 'generic/platform=iOS'),
                                         ('simulator', 'iphonesimulator', 'generic/platform=iOS Simulator')]:
            build = output / sdk
            self.run_command([cmake, '-S', source, '-B', build, '-G', 'Xcode', f'-DCMAKE_OSX_SYSROOT={sdk}',
                              '-DCMAKE_Swift_COMPILER=' + subprocess.check_output(['xcrun', '--find', 'swiftc'], text=True).strip()],
                             f'configure-{sdk}')
            reference_archive = output / f'Reference-{sdk}.xcarchive'
            self.archive(output / 'Reference.xcodeproj', 'Reference', sdk, destination, reference_archive)
            reference_info = plistlib.loads((reference_archive / 'Products/Library/Frameworks/Reference.framework/Info.plist').read_bytes())
            archive = output / f'HJGameSDK-{sdk}.xcarchive'
            self.archive(build / 'FrameworkBaseline.xcodeproj', 'HJGameSDKDistribution', sdk, destination, archive)
            for name in FRAMEWORK_IDENTIFIERS:
                framework = archive / f'Products/Library/Frameworks/{name}.framework'
                symbols = archive / f'dSYMs/{name}.framework.dSYM'
                reports[name][target] = validate_framework(framework, symbols / 'Contents/Resources/DWARF' / name,
                                                           name, target, identity)
                info = plistlib.loads((framework / 'Info.plist').read_bytes())
                for key, value in reference_info.items():
                    self.assertIn(key, info, f'{name} {target}: missing native template key {key}')
                    self.assertIsInstance(info[key], type(value), f'{name} {target}: wrong type for {key}')
                archives[name].append((framework, symbols))
        for name, products in archives.items():
            command = ['xcodebuild', '-create-xcframework']
            for framework, symbols in products:
                command += ['-framework', framework, '-debug-symbols', symbols]
            self.run_command([*command, '-output', output / f'{name}.xcframework'], f'{name}-xcframework')
            info = plistlib.loads((output / f'{name}.xcframework/Info.plist').read_bytes())
            self.assertEqual(len(info['AvailableLibraries']), 2)
        (output / 'report.json').write_text(json.dumps({'scope': 'Xcode template/Archive fixtures; not SDK or host acceptance',
            'xcode': subprocess.check_output(['xcodebuild', '-version'], text=True).strip(),
            'identity': identity, 'frameworks': reports}, indent=2) + '\n')
        print(f'Xcode template/Archive evidence: {output}', flush=True)

    def archive(self, project, name, sdk, destination, archive):
        self.run_command(['xcodebuild', '-project', project, '-scheme', name, '-configuration', 'Release',
                          '-sdk', sdk, '-destination', destination, '-archivePath', archive,
                          '-derivedDataPath', self.output / 'DerivedData' / project.stem / sdk,
                          'CODE_SIGNING_ALLOWED=NO', 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=NO',
                          'SKIP_INSTALL=NO', 'BUILD_LIBRARY_FOR_DISTRIBUTION=YES', 'archive'], f'{name}-{sdk}')

    def run_command(self, command, label, env=None):
        log = self.output / f'{label}.log'
        with log.open('wb') as stream:
            result = subprocess.run([str(value) for value in command], cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT)
        self.assertEqual(result.returncode, 0, f'{label} failed; see {log}')


if __name__ == '__main__':
    unittest.main()
