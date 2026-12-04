"""Prepare an offline game release plan."""
from pathlib import Path
import uuid

from . import bundle, project, runtime, workspace


def bounded(path, maximum=512*1024, private=False):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > maximum or private and path.stat().st_mode & 0o077:
        raise ValueError('Missing/unsafe bounded release control file')
    return path.read_bytes()


def trigger(config, intent, environment, confirm=False, control=None, gate=None):
    if confirm:
        raise ValueError('Confirmed TEST publication requires the maintenance repository')
    if environment != 'test': raise ValueError('Only explicitly requested test publication is supported')
    config=Path(config).resolve(); definition=project.load(config)
    if project.is_independent(definition):
        raise ValueError('Independent Bundles cannot use the legacy shared-catalog release flow; use the application direct-resource delivery entry after consumer verification')
    if intent:
        early = project.strict_json(bounded(intent,64*1024))
        if not isinstance(early,dict) or early.get('kind')!='hjgame-local-release-plan':
            raise ValueError('Shared publication is not enabled by self-authored approval; use an immutable release plan and controlled device gate')
    source=runtime.source_identity(config.parent,False); producer=runtime.source_identity(project.ROOT,False)
    if intent:
        plan=project.strict_json(bounded(intent,64*1024))
        if plan.get('kind')!='hjgame-local-release-plan': raise ValueError('Shared publication is not enabled by self-authored approval; use an immutable release plan and controlled device gate')
        directory=Path(intent).resolve().parent
    else:
        records=[runtime.build(config,p,'debug',False) for p in ('android','ios')]
        fingerprint=bundle.digest(bundle.encoded([r['archiveSha256'] for r in records]))
        directory=config.parent/'.hjgame/releases'/fingerprint
        filename=directory/'plan.json'
        if filename.exists(): plan=project.strict_json(bounded(filename,64*1024))
        else:
            plan=dict(schemaVersion=1,kind='hjgame-local-release-plan',environment='test',verificationOrigin='local-controlled-test',
                      releaseId='local-'+uuid.uuid4().hex,gameId=definition['gameId'],version=definition['version'],
                      gameSourceCommit=source['sourceCommit'],producerCommit=producer['sourceCommit'],packages=records)
            workspace.atomic_json(filename,plan)
    if (plan.get('gameId')!=definition['gameId'] or plan.get('version')!=definition['version'] or
        plan.get('gameSourceCommit')!=source['sourceCommit'] or plan.get('producerCommit')!=producer['sourceCommit']):
        raise ValueError('Release plan source changed; do not reuse evidence or releaseId')
    records=plan['packages']
    if len(records)!=2 or {r['platform'] for r in records}!={'android','ios'}: raise ValueError('Exact Android/iOS packages required')
    for r in records:
        sdk_path,sdk=runtime.sdk_manifest(definition,r['platform'],'debug')
        if (r.get('gameId')!=definition['gameId'] or r.get('version')!=definition['version'] or
            r.get('gameSourceCommit')!=source['sourceCommit'] or r.get('producerCommit')!=producer['sourceCommit'] or
            r.get('runtimeSourceCommit')!=definition['runtimeSourceCommit'] or r.get('engineBuildId')!=sdk['engineBuildId'] or
            r.get('sdkManifestSHA256')!=runtime.legacy.file_sha256(sdk_path)):
            raise ValueError('Release record differs from pinned game/tool/SDK identity')
        if r.get('localDevelopment') is not False or r.get('gameSourceDirty') is not False or r['version']=='0.0.0': raise ValueError('Developer packages cannot be published')
        file=Path(r['package'])
        if file.stat().st_size!=r['archiveSize'] or runtime.legacy.file_sha256(file)!=r['archiveSha256']: raise ValueError('Release package changed')
    preview=dict(dryRun=True,plan=str(directory/'plan.json'),releaseId=plan['releaseId'],gameId=plan['gameId'],version=plan['version'],
                 origin='local-controlled-test',packages=[{k:r[k] for k in ('platform','archiveSha256','archiveSize')} for r in records],
                 uploaded=False,database='not-accessed',nextStep='Verify these exact packages with the deployment target')
    return preview
