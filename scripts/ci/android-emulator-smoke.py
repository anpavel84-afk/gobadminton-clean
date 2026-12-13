#!/usr/bin/env python3
"""One optional hosted guest capture. Root bindings + source QA precede any runtime."""
import contextlib
import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

APK_URL = 'https://files.anpavel.ru/projects/gobadminton/mobile/dev/alpha.100-arm64-v8a-8a355105688c-acb19da5e25f/GoBadminton-DEV-native-0.1.0-107-arm64.apk'
APK_SHA256 = 'acb19da5e25f286d6755dc642283e506952b67e6b66485bf21efbbef7c5fb7da'
APK_BYTES = 22801830
M107 = '8a355105688ca3e31cdb6a94b7c9a6def79d6c7f'
BASELINE = '8a355105688ca3e31cdb6a94b7c9a6def79d6c7f'
BASE_TREE = 'c0ded93ae9a1d41efc2ea57191775394d6bf3380'
PUBLICATION_SHA256 = '2eaf0f73569ed7134a25ed278e9b6872c501794fe1b15857e048d0c353086e60'
SIGN_SHA256 = '02c250b2aa1b3809f5577cff7e5befb50c53cc98488b03aaa65cc9e9c0a4bd44'
PAYLOAD = {'package.json': '6cc359e6ae89f0c4b67ac8ba600bf71b985277cc2598beb584f946aad7fce1ed', 'pnpm-lock.yaml': '58d7f4bae15a834bc1d3746f77e914087b046f72a2fd04254ea65adaeeb23160', 'apps/mobile/package.json': '903ecf8139e05963a784903b188f68da64453f8392fe266a58985946b5ad47ba', 'apps/mobile/app.json': '426adfbb15bff56b6027a7016cf8e8ffb7e16223041bbd8f495fddebca5eac9b', '.github/workflows/ci.yml': '5113da5c3dcdf943290da5a45e12c1571de59b8ff029845be28cc66c539226f0'}
REPO = 'anpavel84-afk/gobadminton-clean'
ALLOWED = {'.github/workflows/android-emulator-smoke.yml', 'scripts/ci/android-emulator-smoke.py', 'scripts/ci/test_android_emulator_smoke.py'}
PACKAGE = 'ru.gobadminton.mobile.dev'
CERT = '5208faba0b474c6c94e4c237cbc345a10c7d3d0f5b3eb285ac8e271f9bd8c051'
EMULATOR_URL = 'https://dl.google.com/android/repository/emulator-linux_x64-16740729.zip'
EMULATOR_BYTES = 349658551
EMULATOR_SHA256 = 'cbc7c3cfb83220b8a0f9c513fdab557712e74d339ec19ddffa43f23350ae9bdd'
IMAGE_URL = 'https://dl.google.com/android/repository/sys-img/google_apis/x86_64-35_r09.zip'
IMAGE_BYTES = 1738815903
IMAGE_SHA256 = 'c67b9ba0ff5bc0eb6d046871bfa228af14d4d47b02f0cdae94f048e511b7566e'
META = 'https://dev.gobadminton.ru/v1/meta'
MIB = 1024**2
LOG_CAP = 2*MIB
SERIAL = 'emulator-5562'

class Hold(RuntimeError):
    pass

def require(ok, message):
    if not ok:
        raise Hold(message)

def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(MIB), b''):
            h.update(chunk)
    return h.hexdigest()

def admission(event, env):
    pr = event.get('pull_request') or {}; repo = event.get('repository') or {}
    head = pr.get('head') or {}; base = pr.get('base') or {}
    require(env.get('GITHUB_EVENT_NAME') == 'pull_request' and env.get('GITHUB_REPOSITORY') == REPO, 'event identity')
    require(event.get('action') in ('opened', 'synchronize', 'reopened') and pr.get('state') == 'open' and pr.get('draft') is False, 'open nondraft PR required')
    for r in (repo, head.get('repo') or {}, base.get('repo') or {}):
        require(r.get('id') == 1416250340 and r.get('full_name') == REPO and r.get('private') is False and r.get('visibility') == 'public', 'public same-repository identity')
    require(head['repo'].get('fork') is False and base['repo'].get('fork') is False, 'fork refused')
    require(head.get('ref') == env.get('GITHUB_HEAD_REF') == 'automation/android-emulator-522' and base.get('ref') == env.get('GITHUB_BASE_REF') == 'dev', 'closed branch allowlist')
    require(re.fullmatch('[0-9a-f]{40}', head.get('sha', '')) is not None, 'event head SHA')
    # Must precede git, tool discovery, staging, network and emulator access. Never compare synthetic GITHUB_SHA.
    require(all(re.fullmatch('[0-9a-f]{40}', v) for v in (M107, BASELINE, BASE_TREE)) and M107 == BASELINE, 'release bindings UNBOUND')
    require(all(re.fullmatch('[0-9a-f]{64}', v) for v in (APK_SHA256, PUBLICATION_SHA256, SIGN_SHA256, *PAYLOAD.values())), 'release bindings UNBOUND')
    require(type(APK_BYTES) is int and 0 < APK_BYTES < 100*MIB, 'APK bytes UNBOUND')
    require(re.fullmatch(r'https://files\.anpavel\.ru/projects/gobadminton/mobile/dev/[A-Za-z0-9._-]+/GoBadminton-DEV-native-0\.1\.0-107-arm64\.apk', APK_URL) is not None and '-'+M107[:12]+'-'+APK_SHA256[:12]+'/' in APK_URL, 'APK URL UNBOUND or outside owned publication')
    return head['sha']

def validate_snapshot(head, expected, base_tree, ancestor, changed, dirty, hashes, mobile_tree, baseline_mobile):
    require(head == expected and base_tree == BASE_TREE and ancestor and not dirty, 'actual HEAD/baseline/clean source refused')
    require(len(changed) == 3 and {tuple(x) for x in changed} == {('A', p) for p in ALLOWED}, 'only three additive helper paths admitted')
    require(hashes == PAYLOAD and mobile_tree == baseline_mobile, 'application/package/lock payload changed')

def source_proof(root, expected, env):
    def git(*args, check=True):
        p = subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', str(root), *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        require(not check or p.returncode == 0, 'local git source check failed')
        return p.stdout.decode().strip() if check else p.returncode
    changed = [x.split('\t') for x in git('diff', '--name-status', BASELINE, expected).splitlines()]
    hashes = {p: sha(root/p) for p in PAYLOAD}
    validate_snapshot(git('rev-parse', 'HEAD'), expected, git('rev-parse', BASELINE+'^{tree}'), git('merge-base', '--is-ancestor', BASELINE, expected, check=False) == 0, changed, git('status', '--porcelain'), hashes, git('rev-parse', 'HEAD:apps/mobile'), git('rev-parse', BASELINE+':apps/mobile'))
    return dict(head=expected, tree=git('rev-parse', 'HEAD^{tree}'), baseline=BASELINE, baselineTree=BASE_TREE, payloadSHA256=hashes, helperSHA256={p: sha(root/p) for p in sorted(ALLOWED)}, run=env.get('GITHUB_RUN_ID'), attempt=env.get('GITHUB_RUN_ATTEMPT'), job=env.get('GITHUB_JOB'), image=env.get('ImageVersion'), APK=dict(url=APK_URL, sha256=APK_SHA256, bytes=APK_BYTES, source=M107, publication=PUBLICATION_SHA256, sign=SIGN_SHA256))

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, newurl):
        raise Hold('redirect refused before requesting another URL')

def open_exact(url, timeout):
    require(url.startswith('https://'), 'HTTPS required')
    return urllib.request.build_opener(NoRedirect()).open(url, timeout=timeout)

def download(url, target, size, digest, deadline):
    require(not target.exists(), 'download target already exists')
    with open_exact(url, timeout=30) as response, target.open('xb') as f:
        require(response.status == 200 and response.geturl() == url, 'exact HTTPS download response')
        h = hashlib.sha256(); total = 0
        for chunk in iter(lambda: response.read(MIB), b''):
            require(time.monotonic() < deadline, 'download deadline; no retry')
            total += len(chunk); require(total <= size, 'download exceeds pinned bytes')
            h.update(chunk); f.write(chunk)
    require(total == size and h.hexdigest() == digest, 'download size/digest mismatch')

def safe_zip(archive, destination=None, deadline=None, root_name='x86_64', executable_modes=False):
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist(); names = set(); total = 0
        require(0 < len(entries) <= 4096, 'ZIP entry count')
        for e in entries:
            p = pathlib.PurePosixPath(e.filename); mode = (e.external_attr >> 16) & 0o170000
            require(not p.is_absolute() and p.parts and '..' not in p.parts and not any(':' in x for x in p.parts) and '\\' not in e.filename and '\x00' not in e.filename, 'unsafe ZIP path')
            require(e.filename not in names and mode in (0, stat.S_IFREG, stat.S_IFDIR) and not e.flag_bits & 1, 'unsafe ZIP type/duplicate/encryption')
            names.add(e.filename); total += e.file_size
            require(e.file_size <= 4*1024**3 and total <= 8*1024**3, 'ZIP expansion cap')
        if destination is not None:
            require(not destination.exists(), 'ZIP destination exists'); destination.mkdir()
            for e in entries:
                require(pathlib.PurePosixPath(e.filename).parts[0] == root_name, 'unexpected archive root')
                out = destination.joinpath(*pathlib.PurePosixPath(e.filename).parts)
                if e.is_dir(): out.mkdir(parents=True, exist_ok=True); continue
                out.parent.mkdir(parents=True, exist_ok=True)
                with z.open(e) as src, out.open('xb') as dst:
                    while chunk := src.read(MIB):
                        require(deadline is None or time.monotonic() < deadline, 'ZIP extraction deadline')
                        dst.write(chunk)  # ZipExtFile verifies actual CRC at EOF; any error aborts, never retry.
                if executable_modes: out.chmod(0o755 if (e.external_attr >> 16) & 0o111 else 0o644)
        else:
            require(z.testzip() is None, 'ZIP CRC')
        return total

def stop(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try: process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL); process.wait(timeout=5)

class Runtime:
    def __init__(self, work, evidence, env):
        self.work, self.evidence = work, evidence
        self.deadline = time.monotonic()+1500; self.processes = []; self.completed = set(); self.counter = 0; self.bridge = False; self.installed = False; self.kvm_restore = None
        self.env = env.copy()
        for key, sub in {'ANDROID_HOME':'sdk', 'ANDROID_SDK_ROOT':'sdk', 'ANDROID_USER_HOME':'android-user', 'ANDROID_PREFS_ROOT':'android-user', 'ANDROID_EMULATOR_HOME':'android-user', 'ANDROID_AVD_HOME':'avd', 'XDG_CACHE_HOME':'cache', 'XDG_CONFIG_HOME':'config', 'TMPDIR':'tmp'}.items():
            (work/sub).mkdir(exist_ok=True); self.env[key] = str(work/sub)
        self.env.update(ANDROID_ADB_SERVER_PORT='5038', ADB_SERVER_PORT='5038')
    def write(self, name, value):
        (self.evidence/name).write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n')
    def spawn(self, name, argv, cap=LOG_CAP):
        self.counter += 1
        p = subprocess.Popen(argv, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        buffers = [bytearray(), bytearray()]; threads = []
        for stream, buf in zip((p.stdout, p.stderr), buffers):
            def drain(stream=stream, buf=buf):
                while chunk := stream.read(65536):
                    buf.extend(chunk)
                    if len(buf) > cap: del buf[:-cap]
            t = threading.Thread(target=drain, daemon=True); t.start(); threads.append(t)
        item = (p, name, argv, buffers, threads, time.time()); self.processes.append(item)
        return item
    def finish(self, item, seconds, check=True):
        p, name, argv, buffers, threads, started = item
        timedout = False
        try: p.wait(timeout=max(0.1, min(seconds, self.deadline-time.monotonic())))
        except subprocess.TimeoutExpired: timedout = True; stop(p)
        for t in threads: t.join(timeout=3)
        out, err = bytes(buffers[0]), bytes(buffers[1])
        (self.evidence/(name+'.log')).write_bytes((out+err)[-LOG_CAP:])
        self.write(name+'-command.json', dict(argv=argv, startedUTC=started, endedUTC=time.time(), exit=p.returncode, timeout=timedout, noRetry=True))
        self.completed.add(p)
        require(not timedout, name+' timeout; no retry')
        require(not check or p.returncode == 0, name+' command failed; no retry')
        return out
    def run(self, name, argv, seconds=30, check=True, cap=LOG_CAP):
        return self.finish(self.spawn(name, argv, cap), seconds, check)
    def adb(self, name, *args, seconds=30, check=True, cap=LOG_CAP):
        return self.run(name, [str(self.tools['adb']), '-P', '5038', '-s', SERIAL, *args], seconds, check, cap)
    def kvm_state(self):
        try: node = pathlib.Path('/dev/kvm').lstat()
        except FileNotFoundError: return dict(exists=False, character=False, readable=False, writable=False)
        return dict(exists=True, character=stat.S_ISCHR(node.st_mode), mode=stat.S_IMODE(node.st_mode),
                    identity=[node.st_dev,node.st_ino,node.st_rdev,node.st_uid,node.st_gid],
                    readable=os.access('/dev/kvm',os.R_OK), writable=os.access('/dev/kvm',os.W_OK))
    def prepare_kvm(self):
        before=self.kvm_state(); self.write('kvm-before.json',before)
        require(before['exists'], 'KVM device absent; no creation, download or TCG')
        require(before['character'], 'KVM is not an existing character device; no permission change')
        if not (before['readable'] and before['writable']):
            sudo=shutil.which('sudo'); require(sudo, 'KVM permission setup requires preinstalled sudo')
            getacl,setacl=shutil.which('getfacl'),shutil.which('setfacl')
            if getacl and setacl:
                saved=self.run('kvm-acl-before',[getacl,'-p','--','/dev/kvm'],10,cap=65536)
                require(saved.count(b'# file: ')==1 and b'# file: /dev/kvm\n' in saved, 'KVM ACL snapshot must name only existing node')
                snapshot=self.work/'kvm-original.acl'
                with snapshot.open('xb') as f: f.write(saved)
                restore=[sudo,'-n','--',setacl,'--restore='+str(snapshot)]
                grant=[sudo,'-n','--',setacl,'-m','u:'+str(os.getuid())+':rw','--','/dev/kvm']
                self.kvm_restore=dict(before=before,argv=restore,method='current-uid-acl',getacl=getacl,saved=saved)
            else:
                chmod=shutil.which('chmod'); require(chmod, 'KVM permission setup requires preinstalled chmod')
                restore=[sudo,'-n','--',chmod,format(before['mode'],'04o'),'--','/dev/kvm']
                grant=[sudo,'-n','--',chmod,format(before['mode']|0o006,'04o'),'--','/dev/kvm']
                self.kvm_restore=dict(before=before,argv=restore,method='ephemeral-existing-node-other-rw')
            # Arm restoration before the single grant, including failed/timed-out grants.
            self.write('kvm-grant-intent.json',dict(method=self.kvm_restore['method'],uid=os.getuid(),before=before,grant=grant,restore=restore))
            require(self.kvm_state()['identity']==before['identity'], 'KVM node changed before grant')
            self.run('kvm-grant',grant,10)
        after=self.kvm_state(); self.write('kvm-after.json',after)
        require(after.get('identity')==before['identity'] and after['character'] and after['readable'] and after['writable'], 'KVM read/write unavailable; no download or TCG')
    def restore_kvm(self):
        if self.kvm_restore is None: return
        saved=self.kvm_restore; current=self.kvm_state()
        require(current.get('identity')==saved['before']['identity'] and current['character'], 'KVM node changed; refuse restoration of another node')
        # Cleanup gets its own finite command allowance even after the runtime deadline.
        deadline=self.deadline; self.deadline=max(deadline,time.monotonic()+25)
        try:
            self.run('kvm-restore',saved['argv'],10)
            if saved['method']=='current-uid-acl':
                actual=self.run('kvm-acl-restored',[saved['getacl'],'-p','--','/dev/kvm'],10,cap=65536)
                require(actual==saved['saved'], 'KVM original ACL restoration mismatch')
            after=self.kvm_state(); self.write('kvm-restored.json',after)
            require(after.get('identity')==saved['before']['identity'] and after['mode']==saved['before']['mode'], 'KVM original mode restoration mismatch')
            self.kvm_restore=None
        finally: self.deadline=deadline
    def inventory_tools(self, sdk):
        builds=sorted((p for p in (sdk/'build-tools').glob('*') if re.fullmatch(r'\d+\.\d+\.\d+',p.name)),key=lambda p:tuple(map(int,p.name.split('.'))))
        build=builds[-1] if builds else sdk/'build-tools/MISSING'
        self.tools=dict(emulator=sdk/'emulator/emulator',adb=sdk/'platform-tools/adb',aapt=build/'aapt2',signer=build/'apksigner')
        facts={}
        for name,path in {**self.tools,**{n:pathlib.Path(shutil.which(n) or '/missing') for n in ('ffmpeg','ffprobe')}}.items():
            exists=path.exists();regular=path.is_file();executable=regular and os.access(path,os.X_OK)
            facts[name]=dict(path=str(path),exists=exists,isFile=regular,executable=executable,required=name in ('adb','aapt','signer'),role='ROOT_POSTPROCESSING_ONLY' if name in ('ffmpeg','ffprobe') else 'PINNED_FALLBACK_IF_ABSENT' if name=='emulator' else 'PREINSTALLED_REQUIRED')
        self.write('tools-before.json',dict(tools=facts,buildTools=[p.name for p in builds]))
        missing=[n for n in ('adb','aapt','signer') if not facts[n]['executable']]
        require(not missing,'preinstalled build-tools/platform-tools unavailable: '+','.join(missing)+'; no SDK package install')
        require(not (self.tools['emulator'].exists() or self.tools['emulator'].is_symlink()) or facts['emulator']['executable'],'existing emulator is not executable; do not overwrite')
    def bootstrap_emulator(self, sdk):
        for rel in ('platform-tools','build-tools'):
            (self.work/'sdk'/rel).symlink_to(sdk/rel,target_is_directory=True)
        if self.tools['emulator'].is_file() and os.access(self.tools['emulator'],os.X_OK):
            (self.work/'sdk/emulator').symlink_to(sdk/'emulator',target_is_directory=True)
            self.write('emulator-source.json',dict(source='PREINSTALLED',path=str(self.tools['emulator'])))
        else:
            archive=self.work/'emulator.zip'
            download(EMULATOR_URL,archive,EMULATOR_BYTES,EMULATOR_SHA256,min(self.deadline,time.monotonic()+180))
            destination=self.work/'emulator-bootstrap'
            expanded=safe_zip(archive,destination,min(self.deadline,time.monotonic()+90),root_name='emulator',executable_modes=True)
            own=destination/'emulator';props=(own/'source.properties').read_text()
            require(re.search(r'^Pkg.Revision=37\.2\.13\s*$',props,re.M) and re.search(r'^Pkg.BuildId=16740729\s*$',props,re.M),'pinned emulator package identity')
            self.tools['emulator']=own/'emulator'
            require(self.tools['emulator'].is_file() and os.access(self.tools['emulator'],os.X_OK),'pinned emulator executable missing')
            (self.work/'sdk/emulator').symlink_to(own,target_is_directory=True)
            self.write('emulator-source.json',dict(source='OWN_PINNED_OFFICIAL_ARCHIVE',url=EMULATOR_URL,bytes=EMULATOR_BYTES,sha256=EMULATOR_SHA256,expanded=expanded,revision='37.2.13',buildId=16740729,license='EXISTING_OWNER_ACCEPTED_ANDROID_SDK_LICENSE_NO_NEW_ACCEPTANCE'))
    def preflight(self, sdk):
        require(os.uname().machine == 'x86_64' and 'VERSION_ID="24.04"' in pathlib.Path('/etc/os-release').read_text() and self.env.get('RUNNER_ENVIRONMENT') == 'github-hosted', 'standard hosted Ubuntu24.04 x86_64 required')
        self.prepare_kvm()
        for comm in pathlib.Path('/proc').glob('[0-9]*/comm'):
            try: require(not re.fullmatch(r'(?:emulator|qemu-system.*)', comm.read_text().strip()), 'another emulator exists')
            except OSError: pass
        for port in (5562, 5563, 5038):
            with socket.socket() as sock: sock.bind(('127.0.0.1', port))
        self.inventory_tools(sdk)
        require(shutil.disk_usage(self.work).free >= 12*1024**3, 'disk gate12GiB')
        mem = re.search(r'MemAvailable:\s*(\d+)',pathlib.Path('/proc/meminfo').read_text())
        require(mem and int(mem[1])*1024 >= 3*1024**3, 'RAM gate3GiB')
        # KVM read/write was proven before any download. Missing emulator bootstrap precedes its actual accel-check.
        self.bootstrap_emulator(sdk)
        accel = self.run('accel-check', [str(self.tools['emulator']), '-accel-check'],20).decode(errors='replace')
        require('KVM' in accel and 'usable' in accel.lower(), 'actual emulator acceleration unavailable')
        self.write('tools.json', {k:dict(path=str(v),sha256=sha(v)) for k,v in self.tools.items()})
    def meta(self, name):
        with open_exact(META,timeout=20) as r:
            require(r.status==200 and r.geturl()==META, 'public meta response'); raw=r.read(MIB+1)
        require(len(raw)<=MIB and json.loads(raw)['gitSha']==M107, 'DEV changed; stop, do not mix source')
        self.write(name+'.json',dict(url=META,status=200,sha256=hashlib.sha256(raw).hexdigest(),body=json.loads(raw),scope='HOST_GET_NOT_DEVICE_HTTP_TRACE'))
    def prepare(self):
        apk=self.work/'app.apk'; download(APK_URL,apk,APK_BYTES,APK_SHA256,min(self.deadline,time.monotonic()+90)); expanded=safe_zip(apk)
        text=self.run('apk-manifest',[str(self.tools['aapt']),'dump','badging',str(apk)]).decode()
        require("package: name='"+PACKAGE+"'" in text and "versionCode='107'" in text and "versionName='0.1.0'" in text and "native-code: 'arm64-v8a'" in text, 'APK identity/ABI mismatch')
        cert=self.run('apk-certificate',[str(self.tools['signer']),'verify','--verbose','--print-certs',str(apk)]).decode()
        digests=re.findall(r'certificate SHA-256 digest: ([0-9a-fA-F]{64})',cert)
        require(len(digests)==1 and digests[0].lower()==CERT, 'owned certificate mismatch')
        with zipfile.ZipFile(apk) as z:
            require({n.split('/')[1] for n in z.namelist() if n.startswith('lib/') and n.endswith('.so')}=={'arm64-v8a'} and b'https://dev.gobadminton.ru' in z.read('assets/index.android.bundle'), 'actual native ABI/DEV bundle')
        archive=self.work/'image.zip'; download(IMAGE_URL,archive,IMAGE_BYTES,IMAGE_SHA256,min(self.deadline,time.monotonic()+600))
        parent=self.work/'sdk/system-images/android-35/google_apis'; parent.parent.mkdir(parents=True,exist_ok=True)
        image_bytes=safe_zip(archive,parent,min(self.deadline,time.monotonic()+240)); image=parent/'x86_64'
        props=(image/'source.properties').read_text()
        require(re.search(r'^Pkg.Revision\s*=\s*9\s*$',props,re.M) and 'AndroidVersion.ApiLevel=35' in props.replace(' ',''), 'image package/revision')
        require((image/'system.img').is_file() and (image/'ramdisk.img').is_file(), 'image payload absent')
        self.write('image.json',dict(url=IMAGE_URL,sha256=IMAGE_SHA256,bytes=IMAGE_BYTES,expanded=image_bytes,sourcePropertiesSHA256=sha(image/'source.properties')))
        avd=self.work/'avd/GoBadminton107.avd'; avd.mkdir(); (self.work/'avd/GoBadminton107.ini').write_text('avd.ini.encoding=UTF-8\npath='+str(avd)+'\ntarget=android-35\n')
        config=dict(AvdId='GoBadminton107',**{'abi.type':'x86_64','hw.cpu.arch':'x86_64','hw.cpu.ncore':'2','hw.ramSize':'2560','image.sysdir.1':str(image),'tag.id':'google_apis','target':'android-35','hw.lcd.height':'2340','hw.lcd.width':'1080','hw.lcd.density':'440','disk.dataPartition.size':'2147483648','hw.gpu.enabled':'yes','hw.gpu.mode':'swiftshader','hw.keyboard':'yes','hw.mainKeys':'no','hw.audioInput':'no','hw.audioOutput':'no','showDeviceFrame':'no','fastboot.forceColdBoot':'yes','PlayStore.enabled':'false','hw.sdCard':'no'})
        (avd/'config.ini').write_text(''.join(k+'='+v+'\n' for k,v in config.items()))
        self.spawn('adb-server',[str(self.tools['adb']),'-P','5038','nodaemon','server'])
        self.spawn('emulator',[str(self.tools['emulator']),'-avd','GoBadminton107','-sysdir',str(image),'-port','5562','-accel','on','-cores','2','-memory','2560','-gpu','swiftshader','-no-window','-no-audio','-no-boot-anim','-no-snapshot-load','-no-snapshot-save','-no-metrics'])
        boot_end=min(self.deadline,time.monotonic()+180)
        while time.monotonic()<boot_end:
            if self.adb('boot-'+str(self.counter),'shell','getprop','sys.boot_completed',seconds=min(8,boot_end-time.monotonic()),check=False).strip()==b'1': break
            time.sleep(max(0,min(2,boot_end-time.monotonic())))
        else: raise Hold('boot180s timeout; no retry')
        self.require_bridge()
        free=self.adb('data-free','shell','df','-k','/data').decode().splitlines()[-1].split()
        require(len(free)>=4 and int(free[3])*1024>=max(256*MIB,3*expanded+APK_BYTES), 'actual guest data gate')
        self.install(apk)
    def require_bridge(self):
        abi=self.adb('guest-abi','shell','getprop','ro.product.cpu.abilist').decode().strip(); bridge=self.adb('guest-bridge','shell','getprop','ro.dalvik.vm.native.bridge').decode().strip()
        self.write('bridge.json',dict(abilist=abi,nativeBridge=bridge,historicalInference=False))
        require('arm64-v8a' in abi.split(',') and bridge=='libndk_translation.so', 'actual guest ARM64 translation unavailable; no install')
        self.bridge=True
    def install(self, apk):
        require(self.bridge and not self.installed, 'verified bridge and exactly one install required')
        self.installed=True; self.write('install-intent.json',dict(count=1,serial=SERIAL,package=PACKAGE,sha256=APK_SHA256))
        require(b'Success' in self.adb('install','install','--no-streaming',str(apk),seconds=150), 'install failed; no retry')
        package=self.adb('installed-package','shell','dumpsys','package',PACKAGE).decode()
        require(re.search(r'\bversionCode=107\b',package) and 'primaryCpuAbi=arm64-v8a' in package, 'installed identity mismatch')
        remote=self.adb('installed-path','shell','pm','path',PACKAGE).decode().strip(); require(remote.startswith('package:/data/app/') and '\n' not in remote,'installed base path')
        installed=self.work/'installed.apk'; self.adb('installed-pull','pull',remote[8:],str(installed),seconds=60);require(sha(installed)==APK_SHA256,'installed APK hash mismatch')
        self.write('identity.json',dict(package=PACKAGE,versionCode=107,versionName='0.1.0',installedSHA256=sha(installed),certificateSHA256=CERT,source=M107,actualFreshInstall=True))
    def cleanup(self):
        errors=[]
        for item in reversed(self.processes):
            if item[0] in self.completed: continue
            try: stop(item[0]); self.finish(item,1,check=False)
            except Exception as e: errors.append(type(e).__name__+': '+str(e))
        try: self.restore_kvm()
        except Exception as e: errors.append(type(e).__name__+': '+str(e))
        self.write('cleanup.json',dict(errors=errors,ownedPIDs=[x[0].pid for x in self.processes],allStopped=all(x[0].poll() is not None for x in self.processes)))
        return not errors and all(x[0].poll() is not None for x in self.processes)

def visible(node):
    if node.get('visible-to-user') == 'false': return False
    try: bounds(node); return True
    except Hold: return False

def values(root):
    return {n.get(k,'') for n in root.iter('node') if visible(n) for k in ('text','content-desc') if n.get(k)}

def route(root, kind):
    v=values(root)
    checks={'story':'Знакомство, шаг 1 из 3' in v and 'Пропустить' in v,'city':'Название города' in v,'games':'Выбрать другой город' in v and 'Москва' in v and not any('Загружаем игры' in s or 'Не удалось' in s for s in v),'profile':'Помощь и документы' in v,'help':bool(v & {'Всё начинается с игры','Заявка и подтверждение','Личные и игровые сообщения','Общайтесь спокойно','Контакт пока не опубликован','О сервисе →'}),'about':any(re.search(r'GoBadminton DEV.*0\.1\.0\s*\(107\)',s) for s in v),'players':'Имя игрока' in v and 'Свайп — просмотр игроков карточками' in v,'tutorial':'Закрыть подсказку' in v,'finder':'Закрыть свайп и вернуться к игрокам' in v and 'Пропустить игрока' in v}
    checks['city-moscow'] = checks['city'] and 'Выбрать Москва' in v and any(visible(n) and n.get('class')=='android.widget.EditText' and n.get('content-desc')=='Название города' and n.get('text','').casefold()=='moscow' for n in root.iter('node'))
    checks['cold-games'] = checks['games'] and 'Игры в Москве.' in v and any(re.fullmatch(r'Найдено: \d+',x) or x in {'Пока нет игр','По этим условиям игр пока нет'} for x in v) and not any(checks[x] for x in ('story','city','finder','tutorial'))
    checks['finder-entry'] = checks['tutorial'] or checks['finder']
    return checks.get(kind,False)

def bounds(node):
    m=re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]',node.get('bounds',''))
    require(m is not None,'missing fresh bounds'); a,b,c,d=map(int,m.groups());require(0<=a<c<=1080 and 0<=b<d<=2340,'bounds outside actual viewport');return a,b,c,d

def target(root,label):
    parents={c:p for p in root.iter() for c in p}; found=[]
    for n in root.iter('node'):
        if label not in (n.get('text'),n.get('content-desc')) or not visible(n):continue
        while n.get('clickable')!='true' and n in parents:n=parents[n]
        if n.get('clickable')=='true' and n.get('enabled')=='true' and visible(n):
            b=bounds(n)
            if b not in found:found.append(b)
    require(len(found)==1,'unique visible enabled action missing: '+label);return found[0]

class UI:
    def __init__(self,r):self.r=r;self.deadline=time.monotonic()+300
    def read(self,name):
        require(time.monotonic()<self.deadline,'UI300s deadline')
        self.r.adb(name+'-dump','shell','uiautomator','dump','/sdcard/gb107.xml',seconds=15)
        raw=self.r.adb(name+'-xml','exec-out','cat','/sdcard/gb107.xml',seconds=10)
        require(len(raw)<2*MIB,'XML cap');root=ET.fromstring(raw);(self.r.evidence/(name+'.xml')).write_bytes(raw)
        require(any(n.get('package')==PACKAGE for n in root.iter('node')),'expected native package not visible');return root
    def wait(self,kind,name):
        end=min(self.deadline,time.monotonic()+30);poll=0
        while True:
            observed=name+'-poll-'+str(poll);root=self.read(observed);poll+=1
            if route(root,kind):
                shutil.copyfile(self.r.evidence/(observed+'.xml'),self.r.evidence/(name+'.xml'))
                self.capture(name);return root
            require(time.monotonic()<end,'expected route not reached: '+kind);time.sleep(1)
    def capture(self,name):
        raw=self.r.adb(name+'-png','exec-out','screencap','-p',cap=16*MIB);require(raw.startswith(b'\x89PNG\r\n\x1a\n') and len(raw)>1024,'actual PNG missing');(self.r.evidence/(name+'.png')).write_bytes(raw)
    def tap(self,kind,label,name):
        root=self.read(name+'-before');require(route(root,kind),'wrong route prevents input: '+kind);a,b,c,d=target(root,label)
        self.r.adb(name+'-tap','shell','input','tap',str((a+c)//2),str((b+d)//2));return root
    def choose_moscow(self):
        def field(root):
            require(route(root,'city'),'ordinary City route required before query')
            fields=[n for n in root.iter('node') if visible(n) and n.get('class')=='android.widget.EditText' and n.get('content-desc')=='Название города' and n.get('enabled')=='true' and n.get('clickable')=='true']
            require(len(fields)==1,'one fresh visible City TextInput required');return fields[0]
        root=self.read('city-search-before');node=field(root)
        require(node.get('text','') in ('','Введите город'),'fresh City query must be empty')
        a,b,c,d=bounds(node);self.r.adb('city-search-tap','shell','input','tap',str((a+c)//2),str((b+d)//2))
        node=field(self.read('city-search-focused'))
        require(node.get('focused')=='true' and node.get('text','') in ('','Введите город'),'City TextInput must actually be focused before typing')
        self.r.write('city-query-intent.json',dict(query='moscow',count=1,transport='ORDINARY_FOCUSED_TEXTINPUT_ASCII',utc=time.time()))
        self.r.adb('city-search-input','shell','input','text','moscow')
        self.wait('city-moscow','03-city-moscow')
        def ime(name):
            raw=self.r.adb(name,'shell','dumpsys','input_method',seconds=10).decode(errors='replace')
            states=set(re.findall(r'\bmInputShown\s*[=:]\s*(true|false)\b',raw))
            require(len(states)==1,'actual IME visibility ambiguous; no Back guess');return states=={'true'}
        if ime('city-ime-state'):
            require(route(self.read('city-keyboard-before'),'city-moscow'),'City changed before actual keyboard dismissal')
            self.r.adb('city-keyboard-back','shell','input','keyevent','4')
            require(not ime('city-ime-after'),'actual City keyboard still shown; no retry')
        self.tap('city-moscow','Выбрать Москва','moscow')
    def scroll_help(self):
        for i in range(7):
            root=self.read('help-scroll-'+str(i));require(route(root,'help'),'wrong Help route')
            if 'О сервисе →' in values(root):self.tap('help','О сервисе →','about');return
            require(i<6,'ordinary About link not reached')
            scroll=[n for n in root.iter('node') if n.get('scrollable')=='true'];require(len(scroll)==1,'unique Help scroll view')
            a,b,c,d=bounds(scroll[0]);self.r.adb('help-scroll-input-'+str(i),'shell','input','swipe',str((a+c)//2),str(b+(d-b)*4//5),str((a+c)//2),str(b+(d-b)//5),'450')
    def identity(self,root):
        require(route(root,'finder'),'Finder card required');close=target(root,'Закрыть свайп и вернуться к игрокам')
        # Cover metadata is level label followed by optional city/area, not the separate self-report disclaimer.
        row=r'(?:NTRP (?:[1-6]\.[05]|7\.0)|Уровень не указан|Начинающий|Средний|Продвинутый)(?: · [^\n]+)*'
        level=[n for n in root.iter('node') if visible(n) and close[3]<bounds(n)[1] and re.fullmatch(row,n.get('text',''))]
        require(len(level)==1,'one visible card level required');top=bounds(level[0])[1]
        names=[(bounds(n)[3],n.get('text')) for n in root.iter('node') if visible(n) and n.get('text') and n not in level and close[3]<bounds(n)[1] and bounds(n)[3]<=top+3]
        require(names,'visible public card identity missing');return max(names)[1]
    def motion(self,before):
        r=self.r
        # Re-read immediately before the single gesture; coordinates come from actual chrome/card bounds.
        root=self.read('left-action');require(self.identity(root)==before,'card changed before gesture');close=target(root,'Закрыть свайп и вернуться к игрокам');skip=target(root,'Пропустить игрока');y=close[3]+(skip[1]-close[3])*11//20;require(close[3]+80<y<skip[1]-80,'safe actual card gesture region')
        margin=max(16,1080-close[2]);require(close[0]>1080//2 and margin<1080//4,'fresh Finder chrome geometry')
        width=1080-2*margin;x1=margin+width*84//100;x2=margin+width*16//100
        recorder=r.spawn('left-recorder',[str(r.tools['adb']),'-P','5038','-s',SERIAL,'shell','screenrecord','--time-limit','12','--bit-rate','4000000','/sdcard/gb107-left.mp4'])
        time.sleep(.6);require(recorder[0].poll() is None,'recorder exited before gesture; no repeat')
        r.write('left-intent.json',dict(count=1,before=before,coordinates=[x1,y,x2,y,500],utc=time.time(),viewport=[1080,2340],closeBounds=close,skipBounds=skip))
        after=None;motion_error=None
        try:
            r.adb('left-once','shell','input','swipe',str(x1),str(y),str(x2),str(y),'500')
            after=self.identity(self.wait('finder','12-finder-after'))
            require(after!=before,'single left did not advance; no retry')
        except Exception as exc:motion_error=exc
        finally:
            r.write('left-outcome.json',dict(before=before,after=after,error=None if motion_error is None else str(motion_error),noRetry=True))
            r.finish(recorder,16);r.adb('left-pull','pull','/sdcard/gb107-left.mp4',str(r.evidence/'left.mp4'),seconds=30)
        movie=r.evidence/'left.mp4';require(1024<movie.stat().st_size<16*MIB,'movie cap')
        with movie.open('rb') as f: require(b'ftyp' in f.read(64),'original screenrecord MP4 header missing')
        r.write('motion.json',dict(before=before,after=after,sha256=sha(movie),bytes=movie.stat().st_size,requestedSeconds=12,
            encodedDuration=None,decodedFrames=None,selected=[],postprocessing='PENDING_ROOT_FFPROBE_DECODE_ACTUAL_PTS_AND_INDEPENDENT_FRAME_REVIEW',
            audioInspection='PENDING_ROOT_NO_ACTUAL_STREAM_CLAIM',visualMotion='PENDING_INDEPENDENT_REVIEW_NOT_AUTOMATIC_PASS'))
        if motion_error is not None:raise motion_error
    def cold_relaunch(self):
        r=self.r;require(route(self.read('cold-before'),'players'),'cold relaunch requires final ordinary Players route')
        before=r.adb('cold-before-pid','shell','pidof',PACKAGE).decode().strip();require(re.fullmatch(r'\d+',before),'one app PID required before cold stop')
        r.write('cold-relaunch-intent.json',dict(count=1,package=PACKAGE,serial=SERIAL,beforePID=before,utc=time.time(),ordinaryLauncher=True))
        r.adb('cold-stop','shell','am','force-stop',PACKAGE)
        require(not r.adb('cold-stopped-pid','shell','pidof',PACKAGE,check=False).strip(),'owned app still alive after force-stop; no retry')
        activity=r.adb('cold-launcher','shell','cmd','package','resolve-activity','--brief','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER',PACKAGE).decode().splitlines()[-1]
        require(re.fullmatch(re.escape(PACKAGE)+r'/[A-Za-z0-9._]+',activity),'ordinary cold launcher component')
        r.adb('cold-launch','shell','am','start','-W','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',activity)
        try: self.wait('cold-games','14-cold-games')
        except Exception:
            try: self.capture('14-cold-failure')
            except Exception as capture_error:r.write('cold-failure-capture.json',dict(error=str(capture_error)))
            raise
        after=r.adb('cold-after-pid','shell','pidof',PACKAGE).decode().strip()
        require(re.fullmatch(r'\d+',after) and after!=before,'new cold app PID not proven')
        r.write('cold-relaunch.json',dict(status='CAPTURED_INDEPENDENT_REVIEW_PENDING',beforePID=before,afterPID=after,launcher=activity,city='Москва',route='Games',settledOnboardingVisible=False,settledFinderVisible=False,source=M107,utc=time.time()))
        return after
    def layout_snapshot(self, name):
        r=self.r;settings={}
        for key in ('font_scale','user_rotation','accelerometer_rotation'):
            raw=r.adb(name+'-'+key,'shell','settings','get','system',key).decode().strip()
            require(raw=='null' or re.fullmatch(r'\d+(?:\.\d+)?',raw),'unknown setting baseline: '+key)
            if key=='user_rotation':require(raw in ('null','0','1','2','3'),'rotation baseline')
            if key=='accelerometer_rotation':require(raw in ('null','0','1'),'accelerometer baseline')
            settings[key]=None if raw=='null' else raw
        raw=r.adb(name+'-density','shell','wm','density').decode().strip()
        lines=raw.splitlines();physical=re.findall(r'^Physical density: (\d+)$',raw,re.M);override=re.findall(r'^Override density: (\d+)$',raw,re.M)
        require(len(physical)==1 and len(override)<=1 and len(lines)==1+len(override),'unknown density baseline; no settings changes')
        result=dict(settings=settings,physicalDensity=int(physical[0]),overrideDensity=int(override[0]) if override else None)
        r.write(name+'.json',result);return result
    def restore_layout(self, baseline):
        r=self.r;deadline=r.deadline;r.deadline=max(deadline,time.monotonic()+60)
        try:
            errors=[]
            for key,value in baseline['settings'].items():
                try:r.adb('layout-restore-'+key,'shell','settings','delete' if value is None else 'put','system',key,*(() if value is None else (value,)))
                except Exception as exc:errors.append(key+': '+str(exc))
            value=baseline['overrideDensity']
            try:r.adb('layout-restore-density','shell','wm','density','reset' if value is None else str(value))
            except Exception as exc:errors.append('density: '+str(exc))
            restored=None
            try:restored=self.layout_snapshot('layout-restored-readback')
            except Exception as exc:errors.append('readback: '+str(exc))
            r.write('layout-restoration.json',dict(baseline=baseline,actual=restored,errors=errors,exact=not errors and restored==baseline))
            require(not errors and restored==baseline,'layout settings exact restoration failed')
        finally:r.deadline=deadline
    def portrait_window(self, raw):
        # Only the focused owned application's WindowState frame qualifies. A display
        # rotation/physical wm size, or another window's frame, cannot prove this.
        focus=re.findall(r'mCurrentFocus=Window\{([0-9a-f]+) u\d+ '+re.escape(PACKAGE)+r'/[A-Za-z0-9._]+\}',raw)
        if len(focus)!=1:return None
        blocks=re.split(r'(?m)^\s*Window #\d+ ',raw)[1:]
        owned=[b for b in blocks if re.match(r'Window\{'+focus[0]+r' u\d+ '+re.escape(PACKAGE)+r'/[A-Za-z0-9._]+\}',b)]
        if len(owned)!=1:return None
        frames=re.findall(r'(?m)^\s*mFrame=\[(\d+),(\d+)\]\[(\d+),(\d+)\]',owned[0])
        frames+=re.findall(r'(?m)^\s*Frames:[^\n]*?\bframe=\[(\d+),(\d+)\]\[(\d+),(\d+)\]',owned[0])
        unique={tuple(map(int,f)) for f in frames}
        if len(unique)!=1:return None
        a,b,c,d=unique.pop()
        if not (0<=a<c and 0<=b<d):return None
        return dict(focus=focus[0],frame=[a,b,c,d],width=c-a,height=d-b)
    def png_size(self, name):
        raw=(self.r.evidence/(name+'.png')).read_bytes()
        require(len(raw)>24 and raw[:8]==b'\x89PNG\r\n\x1a\n' and raw[12:16]==b'IHDR','actual PNG dimensions unavailable')
        width,height=int.from_bytes(raw[16:20],'big'),int.from_bytes(raw[20:24],'big')
        require(0<width<10000 and 0<height<10000,'PNG dimensions invalid');return width,height
    def portrait_probe(self):
        r=self.r
        r.adb('portrait-auto-off','shell','settings','put','system','accelerometer_rotation','0')
        r.adb('portrait-landscape-request','shell','settings','put','system','user_rotation','1')
        require(r.adb('portrait-request-readback','shell','settings','get','system','user_rotation').strip()==b'1','landscape request not applied')
        require(r.adb('portrait-auto-readback','shell','settings','get','system','accelerometer_rotation').strip()==b'0','manual rotation request not qualified')
        self.wait('cold-games','15-portrait-games')
        raw=r.adb('portrait-window','shell','dumpsys','window','windows').decode(errors='replace');window=self.portrait_window(raw);width,height=self.png_size('15-portrait-games')
        if window is None:
            r.write('portrait.json',dict(status='HOLD_NOT_TESTED_WINDOW_SELECTOR_UNAVAILABLE',requestedRotation=1,autoRotation=0,png=[width,height],windowQualified=False,physicalSizeNotProof=True));return
        qualified=window['width']<window['height'] and width<height and window['frame'][2]<=width and window['frame'][3]<=height
        r.write('portrait.json',dict(status='CAPTURED_PORTRAIT_GEOMETRY_REVIEW_PENDING' if qualified else 'FAIL_WINDOW_GEOMETRY_MISMATCH',requestedRotation=1,autoRotation=0,window=window,png=[width,height],physicalSizeNotProof=True))
        require(qualified,'actual app window/PNG not portrait after landscape request')
    def compact_geometry(self, root, kind):
        nav=[n for n in root.iter('node') if visible(n) and n.get('content-desc')=='Основная навигация']
        require(len(nav)==1,'one actual bottom navigation region required');navigation=bounds(nav[0])
        def inside(a,b):return b[0]<=a[0]<a[2]<=b[2] and b[1]<=a[1]<a[3]<=b[3]
        active={name:target(root,name) for name in ('Игры','Мои игры','Сообщения')}
        require(all(inside(b,navigation) for b in active.values()),'active bottom navigation outside its actual region')
        dock=target(root,'Свайп — просмотр игроков карточками' if kind=='players' else 'Показать на карте')
        require(dock[3]<=navigation[1],'fixed action overlaps bottom navigation')
        if kind=='players':
            fields=[n for n in root.iter('node') if visible(n) and n.get('class')=='android.widget.EditText' and n.get('content-desc')=='Имя игрока' and n.get('enabled')=='true']
            require(len(fields)==1,'one active visible search field required');field=bounds(fields[0]);require(field[3]<=dock[1],'search field obscured by fixed action')
        else:field=target(root,'Выбрать другой город');require(field[3]<=dock[1],'city action obscured by map action')
        return dict(navigation=navigation,active=active,dock=dock,field=field,geometryOnly=True)
    def compact_probe(self):
        r=self.r
        r.adb('compact-density','shell','wm','density','480');r.adb('compact-font','shell','settings','put','system','font_scale','1.3')
        state=self.layout_snapshot('compact-state');require(state['overrideDensity']==480 and state['settings']['font_scale']=='1.3','compact state not applied')
        ime=r.adb('compact-ime','shell','dumpsys','input_method').decode(errors='replace');require(set(re.findall(r'\bmInputShown\s*[=:]\s*(true|false)\b',ime))=={'false'},'compact unobscured state requires actual hidden IME')
        root=self.wait('games','16-compact-games');games=self.compact_geometry(root,'games');require(self.png_size('16-compact-games')==(1080,2340),'actual compact screenshot dimensions')
        self.tap('games','Игроки','compact-players');root=self.wait('players','17-compact-players');players=self.compact_geometry(root,'players');require(self.png_size('17-compact-players')==(1080,2340),'actual compact Players screenshot dimensions')
        r.write('compact.json',dict(status='CAPTURED_CONTROL_GEOMETRY_REVIEW_PENDING',widthPixels=1080,density=480,nominalWidthDp=360,fontScale=1.3,games=games,players=players,visualReview='PENDING_NOT_PIXEL_PARITY'))
    def layout_checks(self, expected_pid):
        r=self.r;require(r.installed and r.bridge,'owned verified installed package required before layout settings')
        pid=r.adb('layout-owned-pid','shell','pidof',PACKAGE).decode().strip();require(re.fullmatch(r'\d+',pid) and pid==expected_pid,'owned current PID changed before layout phase')
        require(r.adb('layout-owned-user','shell','am','get-current-user').strip()==b'0','owned fresh emulator user required')
        baseline=self.layout_snapshot('layout-baseline');r.adb('layout-baseline-window','shell','dumpsys','window','windows')
        try:
            self.portrait_probe()
            # Restore rotation before compact layout so a failed/ignored landscape request
            # cannot silently change the compact fixture's intended portrait geometry.
            for key in ('user_rotation','accelerometer_rotation'):
                value=baseline['settings'][key];r.adb('compact-restore-'+key,'shell','settings','delete' if value is None else 'put','system',key,*(() if value is None else (value,)))
            self.compact_probe()
        except Exception as exc:
            r.write('layout-primary-failure.json',dict(type=type(exc).__name__,error=str(exc)));raise
        finally:self.restore_layout(baseline)
        root=self.read('layout-return-before')
        if route(root,'players'):self.tap('players','Игры','layout-games')
        else:require(route(root,'games'),'unexpected route after exact settings restoration')
        self.wait('cold-games','18-restored-games')
        final_pid=r.adb('layout-final-pid','shell','pidof',PACKAGE).decode().strip();require(re.fullmatch(r'\d+',final_pid),'owned app not alive after layout restoration')
        r.write('layout-final.json',dict(beforePID=expected_pid,afterPID=final_pid,settingsExact=True,settledGamesMoscow=True));return final_pid
    def guest(self):
        r=self.r;require(r.adb('font','shell','settings','get','system','font_scale').strip()==b'1.0','default font required; no settings changes')
        require(b'1080x2340' in r.adb('viewport','shell','wm','size'),'actual viewport mismatch')
        activity=r.adb('launcher','shell','cmd','package','resolve-activity','--brief','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER',PACKAGE).decode().splitlines()[-1]
        require(re.fullmatch(re.escape(PACKAGE)+r'/[A-Za-z0-9._]+',activity),'ordinary launcher component')
        r.adb('launch','shell','am','start','-W','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',activity)
        self.wait('story','01-entry');self.tap('story','Пропустить','skip');self.wait('city','02-city');self.choose_moscow();self.wait('games','04-games')
        pid=r.adb('pid','shell','pidof',PACKAGE).decode().strip();require(re.fullmatch(r'\d+',pid),'native app process not alive')
        self.tap('games','Профиль','profile');self.wait('profile','05-profile');self.tap('profile','Помощь','help');self.wait('help','06-help');self.scroll_help();self.wait('about','07-about107')
        self.tap('about','GoBadminton — Игры','games');self.wait('games','08-games');self.tap('games','Игроки','players');self.wait('players','09-players');self.tap('players','Свайп — просмотр игроков карточками','finder')
        root=self.wait('finder-entry','10-finder-entry')
        if route(root,'tutorial'):self.capture('10-tutorial');self.tap('tutorial','Закрыть подсказку','tutorial-close')
        root=self.wait('finder','11-finder-before');before=self.identity(root)
        self.motion(before)
        self.tap('finder','Закрыть свайп и вернуться к игрокам','finder-close');self.wait('players','13-players-final')
        r.adb('pre-cold-app-log','logcat','-d','--pid='+pid,'-v','threadtime','-t','400');pid=self.cold_relaunch()
        pid=self.layout_checks(pid)
        r.adb('app-log','logcat','-d','--pid='+pid,'-v','threadtime','-t','400');r.adb('crash-log','logcat','-d','-b','crash','-t','100')

def pack(evidence, output, status, error, cleanup):
    files=[]
    for p in sorted(evidence.iterdir()):
        require(p.is_file() and not p.is_symlink() and re.fullmatch(r'[a-z0-9][a-z0-9_.-]*\.(?:png|xml|json|mp4|log)',p.name),'unexpected evidence path/type')
        require(p.stat().st_size <= (LOG_CAP if p.suffix=='.log' else 16*MIB),'artifact file cap')
        files.append(dict(name=p.name,bytes=p.stat().st_size,sha256=sha(p)))
    require(sum(x['bytes'] for x in files)<99*MIB,'artifact raw cap')
    cases={}
    for key,name,intent in [('coldRelaunch','cold-relaunch.json','cold-relaunch-intent.json'),('portrait','portrait.json','portrait-auto-off-command.json'),('compact360Font130','compact.json','compact-density-command.json'),('settingsRestore','layout-restoration.json','layout-baseline.json')]:
        path=evidence/name
        if path.is_file():
            value=json.loads(path.read_bytes());cases[key]=('EXACT_RESTORED' if value['exact'] is True else 'FAILED_RESTORE') if key=='settingsRestore' else value['status']
        else:cases[key]='ATTEMPTED_NO_QUALIFIED_RESULT' if (evidence/intent).is_file() else 'NOT_REACHED'
    (evidence/'receipt.json').write_text(json.dumps(dict(schema='OPTIONAL_ANDROID107_HOSTED_GUEST_CAPTURE_V1',status=status,error=error,cleanup=cleanup,cases=cases,caseLimits='Per-case HOLD/NOT_REACHED is retained; capture exit0 does not mean all scenarios passed.',files=files,claims='Fresh hosted emulator only; host meta is not device HTTP trace. Native render/motion requires independent PNG/movie review. No upgrade/phone/private auth/store/OTA/fullparity claim.'),indent=2)+'\n')
    require(not output.exists() and not output.is_symlink(),'artifact already exists')
    staged=evidence.parent/'evidence.zip'
    with zipfile.ZipFile(staged,'x',zipfile.ZIP_DEFLATED) as z:
        for p in sorted(evidence.iterdir()):z.write(p,p.name)
    require(staged.stat().st_size<100*MIB,'artifact ZIP cap')
    with zipfile.ZipFile(staged) as z:require(z.testzip() is None,'artifact CRC')
    os.link(staged,output)

def execute(env, source):
    parent=pathlib.Path(env['RUNNER_TEMP']).resolve();require(parent.is_dir(),'runner temp absent');output=parent/'android-emulator-522-evidence.zip';require(not output.exists() and not output.is_symlink(),'artifact exists')
    with tempfile.TemporaryDirectory(prefix='gobadminton-android107-',dir=parent) as tmp:
        work=pathlib.Path(tmp);evidence=work/'evidence';evidence.mkdir();r=Runtime(work,evidence,env);status='FAILED_RETAINED_NO_RETRY';error=None;cleanup=False
        try:
            r.write('source.json',source)
            sdk=pathlib.Path(env.get('ANDROID_SDK_ROOT') or env.get('ANDROID_HOME') or '/missing').resolve()
            r.preflight(sdk);r.meta('meta-before');r.prepare();UI(r).guest();status='CAPTURED_INDEPENDENT_VISUAL_REVIEW_PENDING'
        except Exception as exc:error=type(exc).__name__+': '+str(exc)
        finally:
            if 'tools' in r.__dict__:
                try:r.meta('meta-after')
                except Exception as exc:error=(error or '')+'; meta-after: '+str(exc);status='FAILED_RETAINED_NO_RETRY'
            if r.installed and not (evidence/'crash-log.log').exists():
                try:r.adb('failure-crash-log','logcat','-d','-b','crash','-t','100',seconds=10)
                except Exception as exc:r.write('failure-crash-read.json',dict(error=str(exc)))
            cleanup=r.cleanup()
            if not cleanup:status='FAILED_RETAINED_NO_RETRY'
            pack(evidence,output,status,error,cleanup)
        return 0 if error is None and cleanup else 1

def main(env=None):
    env=os.environ if env is None else env
    try:
        event=json.loads(pathlib.Path(env['GITHUB_EVENT_PATH']).read_bytes());expected=admission(event,env)
        root=pathlib.Path(__file__).resolve().parents[2];source=source_proof(root,expected,env)
        return execute(env,source)
    except (Hold,KeyError,OSError,ValueError,subprocess.SubprocessError) as exc:
        print('HOLD:',exc,file=sys.stderr);return 1

if __name__=='__main__':
    def interrupted(_signum,_frame):raise Hold('job interrupted; owned cleanup required')
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
    sys.exit(main())
