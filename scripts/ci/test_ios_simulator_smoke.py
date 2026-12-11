#!/usr/bin/env python3
"""Offline owning guards; no hosted, native or provider execution."""
import ast
import copy
import json
import pathlib
import re
import shlex
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
ACTIONS = ['actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683',
           'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
           'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02']

def require(ok):
    if not ok:
        raise ValueError('Unsafe simulator workflow policy')

def block(text, key):
    match = re.search(r'^'+re.escape(key)+r':\n.*?(?=^\S|\Z)', text, re.M | re.S)
    require(match is not None)
    return match.group()

def validate_workflow(text):
    require(re.findall(r'^([A-Za-z][\w-]*):', text, re.M) == ['name','on','permissions','concurrency','jobs'])
    require(block(text,'on') == """on:
  pull_request:
    branches: [dev]
    types: [opened, synchronize, reopened]
    paths:
      - .github/workflows/ios-simulator-smoke.yml
      - scripts/ci/ios-simulator-smoke.sh
      - scripts/ci/test_ios_simulator_smoke.py
      - apps/mobile/IOS.md
""")
    require(block(text,'permissions') == 'permissions:\n  contents: read\n')
    require(block(text,'concurrency') == 'concurrency:\n  group: ios-simulator-522\n  cancel-in-progress: false\n')
    jobs=block(text,'jobs')
    require(re.findall(r'^  ([\w-]+):',jobs,re.M) == ['ios-simulator'])
    match=re.search(r'^    if: >-\n((?:      .*\n)+)',jobs,re.M)
    require(match is not None)
    require(''.join(x.strip() for x in match.group(1).splitlines()) == "github.event_name == 'pull_request' &&github.repository_id == '1416250340' &&github.event.repository.private == false &&github.event.pull_request.head.repo.id == github.event.repository.id &&github.event.pull_request.head.repo.full_name == github.repository &&github.head_ref == 'automation/ios-simulator-522' &&github.base_ref == 'dev' &&github.event.pull_request.draft == false")
    require(re.findall(r'^\s+runs-on: (.+)$',jobs,re.M) == ['macos-26'])
    require(re.findall(r'^\s+timeout-minutes: (.+)$',jobs,re.M) == ['90'])
    require(re.findall(r'^\s+uses: (.+)$',jobs,re.M) == ACTIONS)
    require(re.findall(r'^      - name: (.+)$',jobs,re.M) == ['Checkout admitted PR head','Pinned Node','Compile install and capture unsigned simulator startup','Upload bounded public evidence','Preserve smoke failure and require evidence'])
    require('ref: ${{ github.event.pull_request.head.sha }}' in jobs and 'persist-credentials: false' in jobs and 'fetch-depth: 0' in jobs)
    require("node-version: '24.21.0'" in jobs)
    require(re.findall(r'^\s+run: (.+)$',jobs,re.M) == ['bash scripts/ci/ios-simulator-smoke.sh','|'])
    require(jobs.endswith('          test "$SMOKE_OUTCOME" = success\n          test "$EVIDENCE_OUTCOME" = success\n'))
    require('path: ${{ runner.temp }}/ios-simulator-522-evidence.zip' in jobs and 'retention-days: 3' in jobs and 'compression-level: 0' in jobs and 'if-no-files-found: error' in jobs)
    require(not re.search(r'secrets\.|environment:|id-token:|strategy:|matrix:|pull_request_target|workflow_dispatch|schedule:|\bwrite\b|<<:',text))

def validate_script(text):
    for token in ['set -euo pipefail','trap finish EXIT','CODE_SIGNING_ALLOWED=NO','CODE_SIGNING_REQUIRED=NO',
                  'CODE_SIGN_IDENTITY= DEVELOPMENT_TEAM= build','-configuration Release -sdk iphonesimulator',
                  'ARCHS=arm64 ONLY_ACTIVE_ARCH=YES','-jobs 2','resources before-dependencies 10',
                  'resources before-pods 6','resources before-compile 6',
                  'export DEVELOPER_DIR=/Applications/Xcode_26.4.1.app/Contents/Developer',
                  'git -C "$ROOT" archive HEAD','pnpm install --frozen-lockfile --filter @gobadminton/mobile...',
                  'pnpm exec expo prebuild --platform ios --no-install','ps -p "$PID"','sleep 12',
                  'COMPILE_INSTALL_LAUNCH_CAPTURED_VISUAL_REVIEW_PENDING','xcrun simctl shutdown "$OWN_SIMULATOR"',
                  'xcrun simctl delete "$OWN_SIMULATOR"','rm -rf -- "$TMP_ROOT"',"zipfile.ZipFile(staged,'x'",'os.link(staged,output)','99*1024*1024']:
        require(token in text)
    for command in [r'\bpod install\b',r'^bounded "\$EVIDENCE/xcodebuild.log" 2400 xcodebuild -workspace ',r'^OWN_SIMULATOR="\$\(xcrun simctl create ',r'120 xcrun simctl install ',r'30 xcrun simctl launch ']:
        require(len(re.findall(command,text,re.M)) == 1)
    build=[line for line in text.splitlines() if line.startswith('bounded "$EVIDENCE/xcodebuild.log" 2400 xcodebuild -workspace ')]
    require(len(build)==1)
    argv=shlex.split(build[0])
    require('-arch' not in argv and [x for x in argv if x.startswith('ARCHS=')]==['ARCHS=arm64'])
    require('-destination' in argv and argv[argv.index('-destination')+1]=='generic/platform=iOS Simulator')
    require(text.index('xcrun simctl list --json') < text.index('pnpm install --frozen-lockfile'))
    require(not re.search(r'-allowProvisioning|xcodebuild[^\n]*\barchive\b|security (?:find|import)|eas build|simctl (?:erase|delete) all|sudo |--device|HOME=|CODEX_HOME=',text))

def source_guards(text):
    code=text.split('# PY_SOURCE_BEGIN\n',1)[1].split('# PY_SOURCE_END',1)[0]
    tree=ast.parse(code)
    require(all(isinstance(n,(ast.Assign,ast.FunctionDef)) for n in tree.body))
    namespace={'re':re}
    exec(compile(tree,'<actual-inline-source-guards>','exec'),namespace)
    return namespace

def fixture_event():
    repo={'id':1416250340,'private':False,'visibility':'public','full_name':'anpavel84-afk/gobadminton-clean','fork':False}
    return {'action':'opened','repository':repo,'pull_request':{'state':'open','draft':False,
        'head':{'sha':'a'*40,'ref':'automation/ios-simulator-522','repo':copy.deepcopy(repo)},
        'base':{'sha':'b'*40,'ref':'dev','repo':copy.deepcopy(repo)}}}

CONTEXT={'GITHUB_EVENT_NAME':'pull_request','GITHUB_REPOSITORY':'anpavel84-afk/gobadminton-clean',
         'GITHUB_HEAD_REF':'automation/ios-simulator-522','GITHUB_BASE_REF':'dev'}

class SimulatorPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow=(ROOT/'.github/workflows/ios-simulator-smoke.yml').read_text()
        cls.script=(ROOT/'scripts/ci/ios-simulator-smoke.sh').read_text()
        cls.guards=source_guards(cls.script)

    def test_closed_workflow_and_finite_unsigned_script(self):
        validate_workflow(self.workflow)
        validate_script(self.script)

    def test_broader_workflow_permission_or_cost_rejected(self):
        pairs=[('pull_request:\n','pull_request_target:\n'),('branches: [dev]','branches: [main, dev]'),
               ('contents: read','contents: write'),('cancel-in-progress: false','cancel-in-progress: true'),
               ('runs-on: macos-26','runs-on: macos-26-xlarge'),('timeout-minutes: 90','timeout-minutes: 150'),
               ('head.repo.id == github.event.repository.id','head.repo.id != github.event.repository.id'),
               ('github.event.repository.private == false','github.event.repository.private == true'),
               ("github.head_ref == 'automation/ios-simulator-522'","github.head_ref != 'anything'"),
               (ACTIONS[0],'actions/checkout@main'),('persist-credentials: false','persist-credentials: true'),
               ('retention-days: 3','retention-days: 90'),('bash scripts/ci/ios-simulator-smoke.sh','curl https://example.test')]
        for before,after in pairs:
            with self.subTest(after=after),self.assertRaises(ValueError):
                validate_workflow(self.workflow.replace(before,after,1))
        for extra in ['environment: production\n','permissions:\n  id-token: write\n','on:\n  workflow_dispatch:\n']:
            with self.subTest(extra=extra),self.assertRaises(ValueError):
                validate_workflow(self.workflow+extra)

    def test_actual_installed_runtime_patch_and_closed_inventory_guards(self):
        code=self.script.split("<<'PY_RUNTIME'\n",1)[1].split('\nPY_RUNTIME',1)[0]
        # Relevant fields copied verbatim from official run48686393587/a1 simulator.json,
        # SHA25667f76379015d1b1749fc119190ea2aa8ad5d70401b1b28907c929f14e35978a1.
        actual={'runtimes':[{'identifier':'com.apple.CoreSimulator.SimRuntime.iOS-26-4',
                             'version':'26.4.1','isAvailable':True}],
                'devicetypes':[{'identifier':'com.apple.CoreSimulator.SimDeviceType.iPhone-17'}]}
        with tempfile.TemporaryDirectory() as directory:
            inventory=pathlib.Path(directory)/'simulator.json'
            def invoke(value):
                inventory.write_text(json.dumps(value))
                return subprocess.run([sys.executable,'-c',code,str(inventory)],capture_output=True)
            for version in ['26.4.1','26.4']:
                value=copy.deepcopy(actual)
                value['runtimes'][0]['version']=version
                accepted=invoke(value)
                self.assertEqual(accepted.returncode,0,accepted.stderr)
                self.assertEqual(accepted.stdout,b'com.apple.CoreSimulator.SimRuntime.iOS-26-4\n')
            for version in ['26.2','26.5','26.40','26.4x','26.4.','26.4.-1','26.4.1beta','26.4.1.2','26.4.1\n']:
                value=copy.deepcopy(actual)
                value['runtimes'][0]['version']=version
                with self.subTest(version=version):
                    self.assertNotEqual(invoke(value).returncode,0)
            bad_id=copy.deepcopy(actual)
            bad_id['runtimes'][0]['identifier']='com.apple.CoreSimulator.SimRuntime.iOS-26-5'
            unavailable=copy.deepcopy(actual)
            unavailable['runtimes'][0]['isAvailable']=False
            duplicate=copy.deepcopy(actual)
            duplicate['runtimes'].append(copy.deepcopy(actual['runtimes'][0]))
            no_phone=copy.deepcopy(actual)
            no_phone['devicetypes']=[]
            for label,value in [('wrongID',bad_id),('unavailable',unavailable),('duplicate',duplicate),('missingPhone',no_phone)]:
                with self.subTest(inventory=label):
                    self.assertNotEqual(invoke(value).returncode,0)

    def test_actual_build_argv_rejects_destination_arch_conflict(self):
        validate_script(self.script)
        variants=[('ARCHS=arm64 ONLY_ACTIVE_ARCH=YES','-arch arm64 ARCHS=arm64 ONLY_ACTIVE_ARCH=YES'),
                  ('ARCHS=arm64 ONLY_ACTIVE_ARCH=YES','ARCHS=x86_64 ONLY_ACTIVE_ARCH=YES'),
                  ('ARCHS=arm64 ONLY_ACTIVE_ARCH=YES','ARCHS=arm64 ARCHS=x86_64 ONLY_ACTIVE_ARCH=YES'),
                  ('generic/platform=iOS Simulator','generic/platform=iOS')]
        for before,after in variants:
            with self.subTest(after=after),self.assertRaises(ValueError):
                validate_script(self.script.replace(before,after,1))

    def test_actual_generated_architecture_requires_observed_macho_arm64(self):
        code=self.script.split("<<'PY_GENERATED'\n",1)[1].split('\nPY_GENERATED',1)[0]
        # Controlled lipo responses exercise evidence/guard policy, not native compilation.
        with tempfile.TemporaryDirectory() as directory:
            app=pathlib.Path(directory)/'Synthetic.app'
            app.mkdir()
            (app/'Synthetic').write_bytes(b'synthetic executable fixture, not MachO')
            (app/'Info.plist').write_bytes(b'synthetic plist fixture')
            output=pathlib.Path(directory)/'generated.json'
            args=['inline-generated',str(app),'Synthetic','ru.gobadminton.mobile.dev',str(output)]
            command=['xcrun','lipo','-archs',str(app/'Synthetic')]
            for observed in ['arm64\n','x86_64\n','arm64 x86_64\n','arm64 arm64\n','']:
                with self.subTest(observed=observed),mock.patch.object(sys,'argv',args),mock.patch.object(subprocess,'check_output',return_value=observed) as lipo:
                    if observed=='arm64\n':
                        exec(compile(code,'<actual PY_GENERATED>','exec'),{})
                        self.assertEqual(json.loads(output.read_text())['arch'],'arm64')
                        output.unlink()
                    else:
                        with self.assertRaises(AssertionError):
                            exec(compile(code,'<actual PY_GENERATED>','exec'),{})
                        self.assertFalse(output.exists())
                    lipo.assert_called_once_with(command,text=True,timeout=30)
            for failure in [subprocess.CalledProcessError(17,command),subprocess.TimeoutExpired(command,30)]:
                with self.subTest(failure=type(failure).__name__),mock.patch.object(sys,'argv',args),mock.patch.object(subprocess,'check_output',side_effect=failure) as lipo:
                    with self.assertRaises(type(failure)):
                        exec(compile(code,'<actual PY_GENERATED>','exec'),{})
                    self.assertFalse(output.exists())
                    lipo.assert_called_once_with(command,text=True,timeout=30)

    def test_actual_first_boot_wait_budgets_remain_finite(self):
        actual={name:re.findall(pattern,self.script,re.M) for name,pattern in {
            'screenshot':r'^bounded "\$EVIDENCE/launch\.log" (\d+) xcrun simctl io "\$OWN_SIMULATOR" screenshot "\$EVIDENCE/startup\.png"$',
            'bootstatus':r'^bounded "\$EVIDENCE/launch\.log" (\d+) xcrun simctl bootstatus "\$OWN_SIMULATOR" -b$',
            'shutdown':r'^    bounded "\$EVIDENCE/cleanup\.log" (\d+) xcrun simctl shutdown "\$OWN_SIMULATOR"$',
            'delete':r'^    bounded "\$EVIDENCE/cleanup\.log" (\d+) xcrun simctl delete "\$OWN_SIMULATOR" \|\| cleanup=\$\?$',
            'compile':r'^bounded "\$EVIDENCE/xcodebuild\.log" (\d+) xcodebuild -workspace '
        }.items()}
        actual['jobMinutes']=re.findall(r'^    timeout-minutes: (\d+)$',self.workflow,re.M)
        local_waits=sum(map(int,re.findall(r'bounded "\$EVIDENCE/[^"]+" (\d+)',self.script)))
        lipo_waits=sum(map(int,re.findall(r'text=True,timeout=(\d+)',self.script)))
        startup_waits=sum(map(int,re.findall(r'^sleep (\d+)$',self.script,re.M)))
        actual['nominalLocalSeconds']=[str(local_waits+lipo_waits+startup_waits)]
        self.assertEqual(actual,{'bootstatus':['600'],'shutdown':['120'],'delete':['30'],
                                 'compile':['2400'],'screenshot':['120'],'jobMinutes':['90'],'nominalLocalSeconds':['4842']})
        self.assertLess(int(actual['nominalLocalSeconds'][0]),int(actual['jobMinutes'][0])*60)

    def test_actual_event_guard_accepts_only_closed_public_head(self):
        for action in ['opened','synchronize','reopened']:
            event=fixture_event()
            event['action']=action
            self.assertEqual(self.guards['validate_event'](event,CONTEXT),'a'*40)

    def test_actual_event_guard_rejects_foreign_private_or_malformed(self):
        mutations=[lambda e:e['repository'].update(private=True),lambda e:e['repository'].update(visibility='private'),
                   lambda e:e['pull_request']['head']['repo'].update(id=7),lambda e:e['pull_request']['head']['repo'].update(fork=True),
                   lambda e:e['pull_request']['base'].update(ref='main'),lambda e:e['pull_request']['head'].update(ref='other'),
                   lambda e:e['pull_request'].update(draft=True),lambda e:e.update(action='closed'),
                   lambda e:e['pull_request']['head'].update(sha='a'*40+'\n'),lambda e:e['pull_request']['head'].update(sha='$(false)')]
        for mutate in mutations:
            event=fixture_event()
            mutate(event)
            with self.subTest(event=event),self.assertRaises(ValueError):
                self.guards['validate_event'](event,CONTEXT)
        with self.assertRaises(ValueError):
            self.guards['validate_event'](fixture_event(),{**CONTEXT,'GITHUB_EVENT_NAME':'push'})

    def test_actual_snapshot_guard_fixed_base_exact4_and_payload(self):
        g=self.guards
        g['validate_snapshot']('a'*40,'a'*40,g['BASE_TREE'],True,list(g['ALLOWED']),'',dict(g['PAYLOAD']))
        self.assertEqual(len(g['ALLOWED']),4)
        self.assertEqual(g['BASE'],'32290260b1817b68397935d98e2a4a2636518c1e')

    def test_actual_snapshot_guard_rejects_extra_missing_dirty_or_changed_app(self):
        g=self.guards
        good=['a'*40,'a'*40,g['BASE_TREE'],True,list(g['ALLOWED']),'',dict(g['PAYLOAD'])]
        variants={0:'c'*40,2:'0'*40,3:False,4:good[4]+['apps/mobile/app.json'],5:' M apps/mobile/app.json',
                  6:{**g['PAYLOAD'],'apps/mobile/app.json':'0'*64}}
        for index,value in variants.items():
            args=copy.deepcopy(good)
            args[index]=value
            with self.subTest(index=index),self.assertRaises(ValueError):
                g['validate_snapshot'](*args)
        with self.assertRaises(ValueError):
            g['validate_snapshot'](*good[:4],good[4][1:],*good[5:])

    def test_signing_retries_and_global_cleanup_rejected(self):
        for before,after in [('CODE_SIGNING_ALLOWED=NO','CODE_SIGNING_ALLOWED=YES'),('-jobs 2','-jobs 8'),
                              ('pod install)','pod install; pod install)'),('simctl delete "$OWN_SIMULATOR"','simctl delete all'),
                              ('-configuration Release','-configuration Debug')]:
            with self.subTest(after=after),self.assertRaises(ValueError):
                validate_script(self.script.replace(before,after,1))

    def test_actual_pack_failure_bounds_unknown_file_and_symlink(self):
        code=self.script.split("<<'PY_PACK'\n",1)[1].split('\nPY_PACK',1)[0]
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            evidence=root/'evidence'
            evidence.mkdir()
            (evidence/'xcodebuild.log').write_bytes(b'x'*(2*1024*1024+50))
            result=subprocess.run([sys.executable,'-c',code,str(evidence),str(root/'safe.zip'),'9','0'],capture_output=True)
            self.assertEqual(result.returncode,0,result.stderr)
            with zipfile.ZipFile(root/'safe.zip') as archive:
                receipt=json.loads(archive.read('receipt.json'))
                self.assertEqual(receipt['originalExit'],9)
                self.assertEqual(receipt['status'],'FAILED_RETAINED_NO_RETRY')
                self.assertLess(len(archive.read('xcodebuild.log')),2*1024*1024+100)
            (evidence/'receipt.json').unlink()
            (evidence/'private.env').write_text('Synthetic no secret')
            bad=subprocess.run([sys.executable,'-c',code,str(evidence),str(root/'bad.zip'),'0','0'],capture_output=True)
            self.assertNotEqual(bad.returncode,0)
            (evidence/'private.env').unlink()
            (evidence/'startup.png').symlink_to(evidence/'xcodebuild.log')
            link=subprocess.run([sys.executable,'-c',code,str(evidence),str(root/'link.zip'),'0','0'],capture_output=True)
            self.assertNotEqual(link.returncode,0)

    def test_actual_json_stdout_keeps_diagnostics_and_command_failure_separate(self):
        code=self.script.split("<<'PY_BOUNDED'\n",1)[1].split('\nPY_BOUNDED',1)[0]
        pack=self.script.split("<<'PY_PACK'\n",1)[1].split('\nPY_PACK',1)[0]
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            for exit_code in [0,17]:
                evidence=root/str(exit_code)
                evidence.mkdir()
                output=evidence/'workspace.json'
                child="import sys,json;print(json.dumps({'workspace':{'schemes':['GoBadminton']}}));print('Synthetic ordinary Xcode warning',file=sys.stderr);raise SystemExit("+str(exit_code)+")"
                result=subprocess.run([sys.executable,'-c',code,str(output),'2',sys.executable,'-c',child],capture_output=True)
                self.assertEqual(result.returncode,exit_code,result.stderr)
                self.assertEqual(json.loads(output.read_text()),{'workspace':{'schemes':['GoBadminton']}})
                self.assertEqual((evidence/'workspace.stderr.log').read_text(),'Synthetic ordinary Xcode warning\n')
                packed=subprocess.run([sys.executable,'-c',pack,str(evidence),str(root/(str(exit_code)+'.zip')),str(exit_code),'0'],capture_output=True)
                self.assertEqual(packed.returncode,0,packed.stderr)
                with zipfile.ZipFile(root/(str(exit_code)+'.zip')) as archive:
                    self.assertEqual(archive.read('workspace.stderr.log'),b'Synthetic ordinary Xcode warning\n')
                    self.assertEqual(json.loads(archive.read('receipt.json'))['originalExit'],exit_code)

    def test_actual_pack_overflow_never_publishes_or_leaves_owned_staging(self):
        code=self.script.split("<<'PY_PACK'\n",1)[1].split('\nPY_PACK',1)[0]
        scaled=code.replace('99*1024*1024','1',1)
        self.assertNotEqual(scaled,code)
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            for original in [0,17]:
                evidence=root/str(original)
                evidence.mkdir()
                (evidence/'source.json').write_text('{}')
                output=root/(str(original)+'.zip')
                failed=subprocess.run([sys.executable,'-c',scaled,str(evidence),str(output),str(original),'0'],capture_output=True)
                self.assertNotEqual(failed.returncode,0)
                self.assertIn(b'Compressed evidence exceeds',failed.stderr)
                self.assertFalse(output.exists())
                self.assertEqual(list(root.glob(output.name+'.*')),[])
                self.assertEqual(json.loads((evidence/'receipt.json').read_text())['originalExit'],original)
            # Publication is exclusive: an existing fixed output is never overwritten or removed.
            (evidence/'receipt.json').unlink()
            output.write_bytes(b'preexisting-owned-control')
            refused=subprocess.run([sys.executable,'-c',code,str(evidence),str(output),'17','0'],capture_output=True)
            self.assertNotEqual(refused.returncode,0)
            self.assertEqual(output.read_bytes(),b'preexisting-owned-control')
            self.assertEqual(list(root.glob(output.name+'.*')),[])

    def test_actual_owned_command_timeout_and_exit_preservation(self):
        code=self.script.split("<<'PY_BOUNDED'\n",1)[1].split('\nPY_BOUNDED',1)[0]
        with tempfile.TemporaryDirectory() as directory:
            log=str(pathlib.Path(directory)/'owned.log')
            failed=subprocess.run([sys.executable,'-c',code,log,'2',sys.executable,'-c','raise SystemExit(17)'])
            self.assertEqual(failed.returncode,17)
            timeout=subprocess.run([sys.executable,'-c',code,log,'0.05',sys.executable,'-c','import time;time.sleep(10)'])
            self.assertEqual(timeout.returncode,124)
            self.assertIn('OWNED_COMMAND_TIMEOUT_NO_RETRY',pathlib.Path(log).read_text())

if __name__ == '__main__':
    unittest.main()
