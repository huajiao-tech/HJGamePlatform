#!/usr/bin/env python3
"""Offline catalog/generation regressions; never load a runtime configuration."""
import copy
import json
import io
import tarfile
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parent))
from hjgame import errors

class ErrorCatalogTests(unittest.TestCase):
    def setUp(self):
        self.catalog, self.digest = errors.load()
    def invalid(self, value):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'errors.json';p.write_text(json.dumps(value,ensure_ascii=False))
            with self.assertRaises(ValueError): errors.load(p)
    def test_duplicate_keys_and_ambiguous_bindings_are_rejected(self):
        value=copy.deepcopy(self.catalog);value['errors'].append(value['errors'][0]);self.invalid(value)
        value=copy.deepcopy(self.catalog);value['errors'][0]['bindings'].append(value['errors'][0]['bindings'][0]);self.invalid(value)
    def test_invalid_code_and_missing_unknown_are_rejected(self):
        value=copy.deepcopy(self.catalog);value['errors'][0]['bindings'][0]['legacyCode']=999;self.invalid(value)
        value=copy.deepcopy(self.catalog);value['errors']=[e for e in value['errors'] if e['key']!='UNKNOWN'];self.invalid(value)
    def test_real_legacy_definitions_and_generated_sources_match(self):
        errors.validate_sources(self.catalog)
        self.assertEqual(errors.check()['catalogSha256'],self.digest)
    def test_covered_sources_cannot_change_numbers_or_drop_explicit_ids(self):
        for platform, source, code in [('android','core','NETWORK'), ('ios','platform','connection_failed'), ('harmony','content','resource_sdk_incompatible')]:
            value=copy.deepcopy(self.catalog)
            binding=next(b for e in value['errors'] for b in e['bindings'] if (b['platform'],b['source'],b['code'])==(platform,source,code))
            binding['legacyCode']=2102
            with self.assertRaises(ValueError): errors.validate_sources(value)
    def test_explicit_source_with_retry_argument_still_checks_number_and_registration(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for relative in [errors.CATALOG.relative_to(errors.ROOT), *errors.OUTPUTS.values(),
                'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/SdkError.kt',
                'ios/sdk/Core/Sources/HJGameCore/HJGameError.swift', 'harmony/har/PlatformContent.ets', 'harmony/har/PlatformZip.ets',
                'android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java',
                'ios/sdk/Platform/GamePlatformV2.mm', 'ios/sdk/Platform/GamePlatformV2.h', 'harmony/har/GamePlatformV2.ets']:
                p=root/relative;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((errors.ROOT/relative).read_bytes())
            p=root/'harmony/har/PlatformContent.ets'; original=p.read_text()
            for source in ["new GPFailure(2102, 'dynamic ' + minimum, 'resource_sdk_incompatible', false)",
                           "new GPFailure(2103, 'dynamic ' + minimum, 'unregistered_four_args', retryable)",
                           "new GPFailure(2103,\n 'dynamic ' + minimum,\n 'unregistered_multiline',\n true)"]:
                p.write_text(original+'\n'+source)
                with self.assertRaisesRegex(ValueError,'Unregistered source'):errors.validate_sources(self.catalog,root)

    def test_all_languages_embed_identity_and_preserve_quoted_unicode(self):
        value=copy.deepcopy(self.catalog)
        entry=next(e for e in value['errors'] if e['key']=='RESOURCE_NETWORK');entry['message']='中文 "quote" \n $value'
        for platform in errors.OUTPUTS:
            source=errors.render(value,self.digest,platform)
            self.assertIn(self.digest,source);self.assertIn('RESOURCE_NETWORK',source)
            self.assertNotIn('+digest+',source)
            self.assertIn('\\"quote\\"',source)
    def test_readonly_check_rejects_missing_and_stale_outputs(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for relative in [errors.CATALOG.relative_to(errors.ROOT),*errors.OUTPUTS.values(),
                'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/SdkError.kt',
                'ios/sdk/Core/Sources/HJGameCore/HJGameError.swift','harmony/har/PlatformContent.ets','harmony/har/PlatformZip.ets',
                'android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java',
                'ios/sdk/Platform/GamePlatformV2.mm','ios/sdk/Platform/GamePlatformV2.h','harmony/har/GamePlatformV2.ets']:
                p=root/relative;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((errors.ROOT/relative).read_bytes())
            errors.check(root)
            source=root/'android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java'
            previous=source.read_text()
            source.write_text(previous.replace('fail(RUNTIME_ERROR,"invalid_runtime_load")','fail ( RUNTIME_ERROR , "future_fixture" )'))
            with self.assertRaisesRegex(ValueError,'future_fixture'):errors.check(root)
            source.write_text(previous)
            p=root/errors.OUTPUTS['ios'];p.write_text('stale');before=p.read_bytes()
            with self.assertRaises(ValueError):errors.check(root)
            self.assertEqual(p.read_bytes(),before)
            p.unlink()
            with self.assertRaises(ValueError):errors.check(root)
    def test_missing_stale_and_ambiguous_artifacts_fail_instead_of_becoming_unknown(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for name in ('cocos-core-debug.aar','cocos-core-release.aar'):(root/name).touch()
            with self.assertRaisesRegex(ValueError,'Expected one same-batch AAR'):errors.verify_artifact(root,'android')
            archive=root/'missing.har'
            with tarfile.open(archive,'w:gz'):pass
            with self.assertRaises(KeyError):errors.verify_artifact(archive,'harmony')
            with tarfile.open(archive,'w:gz') as har:
                data=b'stale implementation'
                entry=tarfile.TarInfo('package/src/main/ets/ErrorCatalogGenerated.ets');entry.size=len(data)
                har.addfile(entry,io.BytesIO(data))
            with self.assertRaisesRegex(ValueError,'missing/stale'):errors.verify_artifact(archive,'harmony')
    def test_cli_has_no_site_package_or_creator_dependency(self):
        subprocess.run([sys.executable,'-S',str(errors.ROOT/'hjgame'),'errors','check'],capture_output=True,check=True)
    def test_published_key_removal_is_rejected(self):
        import argparse
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'previous.json';value=copy.deepcopy(self.catalog)
            value['errors'][0]['key']='PUBLISHED_OLD_KEY';p.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError,'Published error key'):
                errors.command(argparse.Namespace(error_operation='check',baseline_catalog=p))
    def test_cli_queries_are_offline_and_aggregated_codes_are_not_unique(self):
        result=subprocess.run([str(errors.ROOT/'hjgame'),'errors','find','--platform','android','--legacy-code','2104'],text=True,capture_output=True,check=True)
        value=json.loads(result.stdout);self.assertGreater(len(value['errors']),1)
        result=subprocess.run([str(errors.ROOT/'hjgame'),'errors','show','RESOURCE_NETWORK'],text=True,capture_output=True,check=True)
        self.assertEqual(json.loads(result.stdout)['errors'][0]['message'],'游戏资源下载失败')

if __name__=='__main__':unittest.main()
