"""One signed, immutable Demo catalog for all explicitly selected games.

Each on-disk profile retains the existing single-target local schema. Only the
Demo combines these equal-trust/equal-catalog profiles into one provider; USB
imports remain single-game and cannot change workspace identity in-process.
"""
from pathlib import Path
import shutil
from hjgame import bundle, development, project, workspace


def write(output, private, records, platform):
    if not records or platform not in ('android', 'ios'):
        raise ValueError('Explicit bundled records/platform required')
    rows = {(r['gameId'], r['platform']): r for r in records}
    games = sorted({r['gameId'] for r in records})
    runtimes = {r['runtimeSourceCommit'] for r in records}
    if len(rows) != len(records) or len(runtimes) != 1 or len(games) > 16 or any(p not in ('android','ios') for _,p in rows) or any((g,p) not in rows for g in games for p in ('android','ios')):
        raise ValueError('Complete, unique same-Runtime platform pairs required')
    for record in records:
        project.game_id(record['gameId'])
        data = Path(record['package']).read_bytes()
        if len(data) != record['archiveSize'] or bundle.digest(data) != record['archiveSha256']:
            raise ValueError('Bundled input changed after validation')
    if any(len({rows[g,p]['engineBuildId'] for g in games}) != 1 for p in ('android','ios')):
        raise ValueError('Bundled games target different engines')
    identity = workspace.next_build(Path(private), next(iter(runtimes)))
    build = bundle.digest(bundle.encoded(dict(revision=identity['revision'], packages=[r['archiveSha256'] for _,r in sorted(rows.items())])))
    prefix = 'snapshots/' + build + '/'
    catalog_games = []
    for game in games:
        first = rows[game, platform]
        if any(any(rows[game,p][key] != first[key] for key in ('version','entryBundle','entryScene','requiredCapabilities')) for p in ('android','ios')):
            raise ValueError('Bundled platform pair differs')
        artifacts = {p:dict(platform=p,engineBuildId=rows[game,p]['engineBuildId'],
            packageUrl=f'https://{identity["workspaceId"]}.hjgame.invalid/{build}/{rows[game,p]["archiveSha256"]}.zip',
            archiveSize=rows[game,p]['archiveSize'],archiveSha256=rows[game,p]['archiveSha256']) for p in ('android','ios')}
        catalog_games.append(dict(gameId=game,version=first['version'],status='active',entryBundle=first['entryBundle'],
            entryScene=first['entryScene'],requiredCapabilities=first['requiredCapabilities'],artifacts=artifacts))
    payload = dict(catalogRevision=identity['revision'],runtimeApiVersion=1,catalogChannel=identity['channel'],games=catalog_games)
    catalog = development.sign_catalog(payload)
    if len(catalog)>512*1024: raise ValueError('Bundled catalog exceeds limit')
    index=[]
    for game in catalog_games:
        record=rows[game['gameId'],platform]; artifact=game['artifacts'][platform]
        folder=Path(output)/'bundled'/game['gameId']; snapshot=folder/prefix
        snapshot.mkdir(parents=True,exist_ok=True)
        (snapshot/'catalog.json').write_bytes(catalog)
        shutil.copyfile(record['package'],snapshot/(record['archiveSha256']+'.zip'))
        profile=dict(schemaVersion=1,mode='hjgame-local',workspaceId=identity['workspaceId'],catalogChannel=identity['channel'],
            runtimeSourceCommit=record['runtimeSourceCommit'],engineBuildId=record['engineBuildId'],platform=platform,
            keyId=identity['keyId'],publicKeyBase64=identity['publicKeyBase64'],revision=identity['revision'],gameId=game['gameId'],
            buildId=build,catalogPath=prefix+'catalog.json',catalogSha256=bundle.digest(catalog),
            packages={artifact['packageUrl']:prefix+record['archiveSha256']+'.zip'})
        workspace.atomic_json(folder/'current.json',profile)
        index.append(dict(gameId=game['gameId'],snapshotSha256=bundle.digest(bundle.encoded(profile)),
            displayName={'billiards':'桌球','gomoku':'五子棋','core-smoke':'生命周期测试（无玩法）'}.get(game['gameId'],game['gameId']),
            version=game['version'],root='bundled/'+game['gameId']))
    return index
