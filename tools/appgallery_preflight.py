"""Check 邻度 (ArkDO)'s single-entry .app before submission. Never uploads or signs it."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import zipfile


def check_launcher(hap, manifest):
    module = manifest['module']
    entry = next((a for a in module['abilities'] if a['name'] == module['mainElement']), {})
    if any(item.get('icon') != '$media:layered_image' for item in (manifest['app'], entry)):
        yield 'app and entry must both use the layered launcher icon'
    # restool can resize both layers even when media compression is disabled.
    # PNG signature, mandatory 13-byte IHDR chunk and its first two fields.
    expected = b'\x89PNG\r\n\x1a\n' + struct.pack('>I4sII', 13, b'IHDR', 1024, 1024)
    for layer in ('background', 'foreground'):
        path = f'resources/base/media/{layer}.png'
        if path not in hap.namelist():
            yield f'missing launcher layer: {layer}'
            continue
        with hap.open(path) as image:
            if image.read(len(expected)) != expected:
                yield f'launcher {layer} must be a 1024 x 1024 PNG in the HAP'


def verify_profile(package, studio):
    java = studio / 'jbr/bin' / ('java.exe' if os.name == 'nt' else 'java')
    jar = studio / 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'
    if not java.is_file() or not jar.is_file():
        raise ValueError('DevEco Java or hap-sign-tool.jar not found; check --studio')
    # Keep the certificate and profile (which can contain device IDs) private.
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        shutil.copyfile(package, work / 'candidate.app')
        for command in [
            ['verify-app', '-inFile', 'candidate.app', '-outCertChain', 'cert.cer',
             '-outProfile', 'profile.p7b'],
            ['verify-profile', '-inFile', 'profile.p7b', '-outFile', 'result.json'],
        ]:
            result = subprocess.run([java, '-jar', jar, *command], cwd=work, timeout=60,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if result.returncode:
                raise ValueError(f'{command[0]} failed; signature not verified')
        result = json.loads((work / 'result.json').read_bytes())
        if result['verifiedPassed'] is not True:
            raise ValueError('profile verification failed')
        profile = result['content']
        return profile['type'], profile['bundle-info']['bundle-name']


def inspect(package, bundle):
    if package.suffix.lower() != '.app':
        raise ValueError('select the release .app, not a standalone .hap')
    with zipfile.ZipFile(package) as archive:
        summary = json.loads(archive.read('pack.info'))['summary']
        haps = [name for name in archive.namelist() if name.endswith('.hap')]
        if len(haps) != 1 or len(summary['modules']) != 1:
            raise ValueError('expected a single entry HAP; review module layout')
        with zipfile.ZipFile(io.BytesIO(archive.read(haps[0]))) as hap:
            manifest = json.loads(hap.read('module.json'))
            yield from check_launcher(hap, manifest)
            backup = json.loads(hap.read('resources/base/profile/backup_config.json'))
            extensions = manifest['module'].get('extensionAbilities', [])
            bound = any(item.get('name') == 'ohos.extension.backup' and item.get('resource') == '$profile:backup_config'
                        for extension in extensions if extension.get('type') == 'backup'
                        for item in extension.get('metadata', []))
            if not bound or backup.get('allowToBackupRestore') is not False:
                yield 'check the backup extension: app data must be excluded from system backup'
            for notice in ('arkdo', 'preview', 'markdown', 'mathjax', 'icons'):
                path = f'resources/rawfile/licenses/{notice}.txt'
                if path not in hap.namelist() or not hap.read(path).strip():
                    yield f'missing license notice: {notice}'
    app, module = manifest['app'], manifest['module']
    meta = summary['app']
    api = summary['modules'][0]['apiVersion']
    print(f"{app['bundleName']} {app['versionName']} ({app['versionCode']})")
    print(f"SDK {app['compileSdkVersion']} pack={api['releaseType']} "
          f"hap={app['apiReleaseType']} debug={app['debug']}")
    print(f"API min={api['compatible']} target={api['target']} devices={module['deviceTypes']}")
    print('Permissions:', ', '.join(p['name'] for p in module.get('requestPermissions', [])))
    if not (meta['bundleName'] == app['bundleName'] == bundle):
        yield 'unexpected bundle name'
    if (meta['version']['name'], meta['version']['code']) != (app['versionName'], app['versionCode']):
        yield 'package and HAP versions differ'
    if app['debug'] is not False or 'Release' != api['releaseType'] or 'Release' != app['apiReleaseType']:
        yield 'need debug=false and Release SDK in both manifests'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('--studio', type=Path, required=True, help='DevEco Studio installation root')
    parser.add_argument('--bundle', default='com.kavin.linux.do')
    args = parser.parse_args()
    issues = []
    try:
        print('SHA256:', hashlib.sha256(args.package.read_bytes()).hexdigest())
        issues.extend(inspect(args.package, args.bundle))
        kind, bundle = verify_profile(args.package, args.studio.resolve())
        print('Verified profile type:', kind)
        if kind != 'release' or bundle != args.bundle:
            issues.append('need a release profile for the expected bundle')
    except ValueError as exc:
        issues.append(str(exc))
    except (KeyError, IndexError, TypeError, OSError, zipfile.BadZipFile, subprocess.TimeoutExpired) as exc:
        issues.append(f'cannot verify package: {type(exc).__name__}')
    for issue in issues:
        print('BLOCK:', issue)
    if not issues:
        print('Local package checks passed. AGC identity, version, compatibility and review still required.')
    return int(bool(issues))


if __name__ == '__main__':
    raise SystemExit(main())
