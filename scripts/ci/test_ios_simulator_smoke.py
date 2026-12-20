#!/usr/bin/env python3
"""Offline owning guards; no hosted, native or provider execution."""
import ast
import copy
import json
import os
import pathlib
import plistlib
import shutil
import xml.etree.ElementTree as ET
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
                  'pnpm exec expo prebuild --platform ios --no-install','-only-testing:GuestUITests/GuestRoute/testGuestRoute',
                  'COMPILE_GUEST_XCTEST_CAPTURED_VISUAL_REVIEW_PENDING','xcrun simctl shutdown "$OWN_SIMULATOR"',
                  'xcrun simctl delete "$OWN_SIMULATOR"','rm -rf -- "$TMP_ROOT"',"zipfile.ZipFile(staged,'x'",'os.link(staged,output)','99*1024*1024']:
        require(token in text)
    for command in [r'\bpod install\b',r'^bounded "\$EVIDENCE/xcodebuild.log" 2400 xcodebuild -workspace ',r'^OWN_SIMULATOR="\$\(xcrun simctl create ',r'^bounded "\$EVIDENCE/guest-xctest.log" 600 xcodebuild -workspace ']:
        require(len(re.findall(command,text,re.M)) == 1)
    build=[line for line in text.splitlines() if line.startswith('bounded "$EVIDENCE/xcodebuild.log" 2400 xcodebuild -workspace ')]
    require(len(build)==1)
    argv=shlex.split(build[0])
    require('-arch' not in argv and [x for x in argv if x.startswith('ARCHS=')]==['ARCHS=arm64'])
    require('-destination' in argv and argv[argv.index('-destination')+1]=='generic/platform=iOS Simulator')
    commands=[shlex.split(line.split(' || ',1)[0]) for line in text.splitlines() if line.startswith('bounded ') and ' xcodebuild ' in line]
    require(len(commands)==4)
    configured=[args for args in commands if '-configuration' in args]
    require(len(configured)==3)
    inventory=[args for args in commands if '-configuration' not in args]
    require(len(inventory)==1 and '-list' in inventory[0] and '-json' in inventory[0])
    for args in configured:
        require(args[args.index('-configuration')+1]=='Release' and args[args.index('-sdk')+1]=='iphonesimulator')
        require('-arch' not in args and [v for v in args if v.startswith('ARCHS=')]==['ARCHS=arm64'])
        for name,value in [('CODE_SIGNING_ALLOWED','NO'),('CODE_SIGNING_REQUIRED','NO'),('CODE_SIGN_IDENTITY',''),('DEVELOPMENT_TEAM','')]:
            require([v for v in args if v.startswith(name+'=')]==[name+'='+value])
        if '-jobs' in args:require(args[args.index('-jobs')+1]=='2')
    require('simctl install ' not in text and 'simctl launch ' not in text)
    require('-parallel-testing-enabled NO' in text and 'DIAGNOSTIC_EXIT' in text and 'UI_EXIT' in text and 'EXPORT_EXIT' in text)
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

    def test_ui_settings_query_selects_test_target_and_rejects_actual_app_only(self):
        code=self.script.split("<<'PY_UI_SETTINGS'\n",1)[1].split('\nPY_UI_SETTINGS',1)[0]
        # Relevant fields from actual48713567789 guest-settings.json SHA30ca7923cc109e47d9eb10976e8fc2e5bd58489b5b8eeeed2f97f2add9a7c655.
        actual=[dict(target='GoBadmintonDEV',action='build',buildSettings=dict(PRODUCT_TYPE='com.apple.product-type.application'))]
        ui=dict(target='GuestUITests',action='build',buildSettings=dict(PRODUCT_TYPE='com.apple.product-type.bundle.ui-testing',TEST_TARGET_NAME='GoBadmintonDEV',CODE_SIGNING_ALLOWED='NO',CODE_SIGNING_REQUIRED='NO',ARCHS='arm64',PLATFORM_NAME='iphonesimulator',TARGETED_DEVICE_FAMILY='1,2'))
        with tempfile.TemporaryDirectory() as t:
            p=pathlib.Path(t)/'settings.json';p.write_text(json.dumps(actual))
            rejected=subprocess.run([sys.executable,'-B','-c',code,str(p),'GoBadmintonDEV'],capture_output=True)
            self.assertNotEqual(rejected.returncode,0);self.assertIn(b'One actual UI target settings record',rejected.stderr)
            p.write_text(json.dumps([ui]));accepted=subprocess.run([sys.executable,'-B','-c',code,str(p),'GoBadmintonDEV'],capture_output=True)
            self.assertEqual(accepted.returncode,0,accepted.stderr)
        line=[x for x in self.script.splitlines() if x.startswith('bounded "$EVIDENCE/guest-settings.json" 60 xcodebuild ')]
        self.assertEqual(len(line),1);args=shlex.split(line[0])
        self.assertIn('-project',args,'settings must explicitly select actual generated project and UI target')
        self.assertEqual(args[args.index('-project')+1],'$PROJECT');self.assertEqual(args[args.index('-target')+1],'GuestUITests')
        self.assertNotIn('-workspace',args);self.assertNotIn('-scheme',args);self.assertIn('-showBuildSettings',args)
    def test_ui_settings_project_is_one_owned_real_generated_directory(self):
        code=self.script.split("<<'PY_UI_PROJECT'\n",1)[1].split('\nPY_UI_PROJECT',1)[0]
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t)
            def invoke():return subprocess.run([sys.executable,'-B','-c',code,str(root)],capture_output=True)
            self.assertNotEqual(invoke().returncode,0)
            project=root/'GoBadmintonDEV.xcodeproj';project.mkdir()
            one=invoke();self.assertEqual(one.returncode,0,one.stderr);self.assertEqual(one.stdout.decode().strip(),str(project))
            other=root/'Other.xcodeproj';other.mkdir();self.assertNotEqual(invoke().returncode,0);other.rmdir()
            project.rmdir();project.symlink_to(root,target_is_directory=True);self.assertNotEqual(invoke().returncode,0)
    def test_guest_test_argv_is_single_owned_unsigned_and_no_retries(self):
        line=[x for x in self.script.splitlines() if x.startswith('bounded "$EVIDENCE/guest-xctest.log" 600 xcodebuild ')]
        self.assertEqual(len(line),1);argv=shlex.split(line[0].split(' || UI_EXIT=$?')[0])
        self.assertEqual(argv[argv.index('-destination')+1],'id=$OWN_SIMULATOR')
        self.assertIn('-only-testing:GuestUITests/GuestRoute/testGuestRoute',argv)
        self.assertEqual(argv[argv.index('-parallel-testing-enabled')+1],'NO')
        self.assertEqual(argv[-1],'test');self.assertIn('CODE_SIGNING_ALLOWED=NO',argv)
        self.assertNotIn('-retry-tests-on-failure',argv);self.assertNotIn('-test-iterations',argv)

    def test_actual_generated_architecture_requires_observed_macho_arm64(self):
        code=self.script.split("<<'PY_GENERATED'\n",1)[1].split('\nPY_GENERATED',1)[0]
        # Controlled lipo responses exercise evidence/guard policy, not native compilation.
        with tempfile.TemporaryDirectory() as directory:
            app=pathlib.Path(directory)/'Synthetic.app'
            app.mkdir()
            (app/'Synthetic').write_bytes(b'synthetic executable fixture, not MachO')
            (app/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleShortVersionString='0.1.0',CFBundleVersion='1')))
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
            'UITest':r'^bounded "\$EVIDENCE/guest-xctest\.log" (\d+) xcodebuild -workspace ',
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
                                 'compile':['2400'],'UITest':['600'],'jobMinutes':['90'],'nominalLocalSeconds':['5280']})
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

    def test_actual_snapshot_guard_fixed_base_exact6_and_payload(self):
        g=self.guards
        g['validate_snapshot']('a'*40,'a'*40,g['BASE_TREE'],True,list(g['ALLOWED']),'',dict(g['PAYLOAD']))
        self.assertEqual(len(g['ALLOWED']),6)
        self.assertEqual(g['BASE'],'8a355105688ca3e31cdb6a94b7c9a6def79d6c7f')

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

    def test_guest_project_constructor_and_scheme_are_test_to_app_only(self):
        helper=ROOT/'scripts/ci/ios-guest-ui-project.cjs'
        code="""const h=require(process.argv[1]);
const app='13B07F861A680F5B00A75B9A',root='83CBB9F71A601CBA00E9B192';
const o={PBXNativeTarget:{[app]:{isa:'PBXNativeTarget',name:'GoBadmintonDEV',productType:'"com.apple.product-type.application"',buildConfigurationList:'CFG',dependencies:[]}},PBXProject:{[root]:{mainGroup:'MAIN',productRefGroup:'PRODUCTS',targets:[{value:app}],attributes:{}}},PBXGroup:{MAIN:{children:[]},PRODUCTS:{children:[]}},XCConfigurationList:{CFG:{buildConfigurations:[{value:'RELEASE'}]}},XCBuildConfiguration:{RELEASE:{buildSettings:{IPHONEOS_DEPLOYMENT_TARGET:'16.4'}}}};
const before=JSON.stringify(o.PBXNativeTarget[app]);const project={hash:{project:{objects:o}},getFirstProject:()=>({uuid:root}),writeSync:()=>JSON.stringify(o)};
const result=h.assemble(project,{bundleIdentifier:'ru.gobadminton.mobile.dev',nativeVersion:'0.1.0',nativeBuild:'1'});
let refused=false;try{h.assemble(project,{bundleIdentifier:'ru.gobadminton.mobile.dev',nativeVersion:'0.1.0',nativeBuild:'1'});}catch(e){refused=true;}
console.log(JSON.stringify({result,objects:o,appID:app,appUnchanged:before===JSON.stringify(o.PBXNativeTarget[app]),duplicateRefused:refused,scheme:h.scheme(result,'GoBadmintonDEV.xcodeproj')}));"""
        observed=json.loads(subprocess.check_output([shutil.which('node') or '/missing-node','-e',code,str(helper)],timeout=15))
        self.assertTrue(observed['appUnchanged']);self.assertTrue(observed['duplicateRefused']);self.assertEqual(len(observed['result']['additions']),12)
        o=observed['objects'];ui=observed['result']['uiID'];app=observed['appID'];target=o['PBXNativeTarget'][ui]
        self.assertEqual(target['productType'],'"com.apple.product-type.bundle.ui-testing"');self.assertEqual(len(target['buildPhases']),3)
        dependencies=target['dependencies'];self.assertEqual(len(dependencies),1)
        self.assertEqual(o['PBXTargetDependency'][dependencies[0]['value']]['target'],app);self.assertEqual(o['PBXNativeTarget'][app]['dependencies'],[])
        for identifier in ('F52200000000000000000009','F52200000000000000000010'):
            settings=o['XCBuildConfiguration'][identifier]['buildSettings'];self.assertEqual(settings['TEST_TARGET_NAME'],'"GoBadmintonDEV"');self.assertNotIn('TEST_HOST',settings);self.assertNotIn('BUNDLE_LOADER',settings)
        scheme=ET.fromstring(observed['scheme']);self.assertEqual(len(scheme.findall('.//TestableReference')),1)
        self.assertEqual(scheme.find('TestAction').get('buildConfiguration'),'Release');self.assertEqual(scheme.find('TestAction').get('shouldUseLaunchSchemeArgsEnv'),'NO')
        self.assertEqual({e.get('key'):e.get('value') for e in scheme.findall('.//EnvironmentVariable')},{'EXPECTED_NATIVE_VERSION':'0.1.0','EXPECTED_NATIVE_BUILD':'1'})
        self.assertIsNone(scheme.find('.//CommandLineArguments'))

    def test_swift_guest_route_keeps_native_queries_and_actual_build_only(self):
        swift=(ROOT/'scripts/ci/ios-guest-route-ui-test.swift').read_text()
        for token in ['import XCTest','func testGuestRoute() throws','continueAfterFailure = false','app.launch()','isHittable','Ambiguous scroll','EXPECTED_NATIVE_VERSION','EXPECTED_NATIVE_BUILD','Пропустить','Выбрать Москва','Имя игрока','UITest522Z','Сбросить фильтры','Профиль','Помощь','О сервисе →','XCTAttachment(screenshot:','XCTAttachment(string:','prefix(65536)','captures < (failure ? 8 : 7)']:
            self.assertIn(token,swift)
        self.assertEqual(swift.count('func testGuestRoute()'),1);self.assertEqual(swift.count('app.launch()'),1)
        for forbidden in ['launchArguments','launchEnvironment','coordinate(', 'openURL(', 'terminate()', 'removePersistentDomain','(106)']:
            self.assertNotIn(forbidden,swift)
        self.assertIn(r'\(version) (\(build))',swift)
        city=swift.split('city.typeText("Москва")',1)[1].split('capture("02-city")',1)[0]
        self.assertIn('for attempt in 0..<3',city);self.assertIn('try scroll().swipeUp()',city)
        self.assertIn('results.filter { $0.exists && $0.isEnabled }.count == 1',city)
        self.assertIn('matches("Выбрать Москва").count == 1',city)

    def test_players_tab_query_allows_flattened_ios_navigation(self):
        swift=(ROOT/'scripts/ci/ios-guest-route-ui-test.swift').read_text()
        route=swift.split('capture("03-games")',1)[1].split('let name = try field("Имя игрока")',1)[0]
        # Actual run48728851565/a1 exposes the nav label and tab as AX siblings.
        self.assertIn('try wait("One main navigation") { navigation.count == 1 }',route)
        self.assertIn('try tap("Игроки")',route)
        self.assertNotRegex(route,r'try tap\("Игроки",\s*in:')

    def test_header_profile_selector_excludes_duplicate_scroll_profile_and_keeps_nav_siblings(self):
        # Actual Mac run50495014253: two hittable Профиль buttons; label-only uniqueness never holds.
        # Header {{338,74},{48,48}}; in-content error-card Button {{35,583.3},{332,48.3}} inside ScrollView top 135.
        swift=(ROOT/'scripts/ci/ios-guest-route-ui-test.swift').read_text()
        header={'label':'Профиль','type':'button','exists':True,'enabled':True,'hittable':True,'frame':(338.0,74.0,48.0,48.0)}
        content={'label':'Профиль','type':'button','exists':True,'enabled':True,'hittable':True,'frame':(35.0,583.3,332.0,48.3)}
        static={'label':'Каталог для текущей сессии недоступен. Проверьте вход в профиле.','type':'staticText','exists':True,'enabled':True,'hittable':False,'frame':(35.0,540.0,332.0,40.0)}
        scroll={'exists':True,'hittable':True,'frame':(0.0,135.0,390.0,709.0),'descendants':[content,static]}
        elements=[header,content,static]
        def eligible(item):
            return item['exists'] and item['enabled'] and item['hittable'] and item['type']!='staticText'
        def matches(label,pool):
            return [item for item in pool if item['label']==label and eligible(item)]
        def header_matches(label,pool,scrolls):
            visible=[view for view in scrolls if view['exists'] and view['hittable']]
            if len(visible)!=1: return []
            nested=matches(label,visible[0]['descendants'])
            return [candidate for candidate in matches(label,pool) if not any(n['type']==candidate['type'] and n['label']==candidate['label'] and n['frame']==candidate['frame'] for n in nested)]
        self.assertEqual(matches('Профиль',elements),[header,content])
        self.assertEqual(header_matches('Профиль',elements,[scroll]),[header])
        extra=dict(header);extra['frame']=(20.0,74.0,48.0,48.0)
        self.assertEqual(len(header_matches('Профиль',elements+[extra],[scroll])),2)
        self.assertEqual(header_matches('Профиль',[content,static],[scroll]),[])
        self.assertEqual(header_matches('Профиль',elements,[scroll,dict(scroll)]),[])
        helper=swift.split('private func headerMatches(_ label: String)',1)[1].split('func testGuestRoute() throws',1)[0]
        for token in ['scrollViews','exists && $0.isHittable','views.count == 1','descendants(matching: .any)','matches(label)','isEnabled','isHittable','elementType != .staticText','frame.equalTo','headerMatches(label).count == 1','Ambiguous action:','try scroll()','element.tap()']:
            self.assertIn(token,helper)
        reset=swift.split('capture("05-reset"',1)[1].split('try wait("Guest Help section"',1)[0]
        self.assertIn('try tapHeader("Профиль")',reset)
        self.assertNotIn('try tap("Профиль")',reset)
        self.assertIn('self.matches(label, in: scope).count == 1',swift)
        self.assertNotIn('firstMatch',swift)
        for forbidden in ['coordinate(','launchArguments','launchEnvironment']:
            self.assertNotIn(forbidden,swift)
        route=swift.split('capture("03-games")',1)[1].split('let name = try field("Имя игрока")',1)[0]
        self.assertIn('try wait("One main navigation") { navigation.count == 1 }',route)
        self.assertIn('try tap("Игроки")',route)
        self.assertNotRegex(route,r'try tap\("Игроки",\s*in:')

    def test_actual_guest_export_is_bounded_selected_and_checks_one_real_result(self):
        code=self.script.split("<<'PY_GUEST_EXPORT'\n",1)[1].split('\nPY_GUEST_EXPORT',1)[0]
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);result=root/'Guest.xcresult';result.mkdir()
            for total in (1,0):
                out=root/('attachments'+str(total));evidence=root/('evidence'+str(total));evidence.mkdir()
                def run(argv,**kwargs):
                    if 'help' in argv:return subprocess.CompletedProcess(argv,0,b'--path --output-path',b'')
                    if 'export' in argv:
                        out.mkdir();records=[]
                        for name in ['01-entry','02-city','03-games','04-keyboard','05-reset','06-help','07-about']:
                            filename=name+'.png';(out/filename).write_bytes(b'\x89PNG\r\n\x1a\n'+b'x'*1100);records.append(dict(exportedFileName=filename,suggestedHumanReadableName=filename))
                        (out/'manifest.json').write_text(json.dumps([dict(attachments=records)]));return subprocess.CompletedProcess(argv,0,b'exported',b'')
                    return subprocess.CompletedProcess(argv,0,json.dumps(dict(totalTestCount=total,passedTests=total,failedTests=0,skippedTests=0)).encode(),b'')
                args=['inline-export',str(result),str(out),str(evidence),'0']
                with mock.patch.object(sys,'argv',args),mock.patch.object(subprocess,'run',side_effect=run):
                    if total:exec(compile(code,'<actual guest export>','exec'),{})
                    else:
                        with self.assertRaisesRegex(AssertionError,'One actual passing test'):exec(compile(code,'<actual guest export>','exec'),{})
                self.assertEqual(len(list(evidence.glob('guest-*.png'))),7)

    def test_durable_guest_stdout_uses_actual_summary_shape_and_closed_bounded_fields(self):
        code=self.script.split("<<'PY_GUEST_STDOUT'\n",1)[1].split('\nPY_GUEST_STDOUT',1)[0]
        # Relevant fields copied verbatim from actual 599 run48728851565/a1 summary.
        actual={'result':'Failed','totalTestCount':1,'passedTests':0,'failedTests':1,'skippedTests':0,
                'testFailures':[{'failureText':'failed - Expected native state: Игроки',
                                 'targetName':'GuestUITests','testIdentifier':1,
                                 'testIdentifierString':'GuestRoute/testGuestRoute()',
                                 'testIdentifierURL':'test://com.apple.xcode/GoBadmintonDEV/GuestUITests/GuestRoute/testGuestRoute',
                                 'testName':'testGuestRoute()'}]}
        with tempfile.TemporaryDirectory() as directory:
            evidence=pathlib.Path(directory);summary=evidence/'guest-summary.json'
            def invoke(value,native='65',export='0'):
                if value is not None:summary.write_text(json.dumps(value))
                return subprocess.run([sys.executable,'-c',code,str(evidence),native,'0',native,export],capture_output=True,check=True)
            self.assertEqual(invoke(None).stdout,b'')
            for name in ['01-entry','02-city','03-games','08-failure']:(evidence/('guest-'+name+'.png')).write_bytes(b'fixture')
            (evidence/'guest-09-private.png').write_bytes(b'private')
            failed=invoke(actual,export='1')
            value=json.loads(failed.stdout.decode().removeprefix('IOS_GUEST_SUMMARY '))
            self.assertEqual(value['testFailures'],[{'failureText':actual['testFailures'][0]['failureText'],'testName':'testGuestRoute()'}])
            self.assertEqual(value['exportedMilestones'],['01-entry','02-city','03-games','08-failure'])
            self.assertEqual((value['nativeTestExit'],value['exportExit'],value['originalExit']),(65,1,65))
            self.assertNotIn(b'testIdentifier',failed.stdout)
            success=copy.deepcopy(actual);success.update(result='Passed',passedTests=1,failedTests=0,testFailures=[])
            passed=json.loads(invoke(success,'0').stdout.decode().removeprefix('IOS_GUEST_SUMMARY '))
            self.assertEqual((passed['result'],passed['counts']['passedTests'],passed['testFailures'],passed['nativeTestExit']),('Passed',1,[],0))
            hostile=copy.deepcopy(actual)
            secret='/Users/private/token=SECRET\n::error::PRIVATE'
            hostile.update(result=secret,devicesAndConfigurations=[secret],totalTestCount=True)
            hostile['testFailures']=[{'failureText':secret+'x'*10000,'testName':secret}]*100
            bounded=invoke(hostile).stdout
            redacted=json.loads(bounded.decode().removeprefix('IOS_GUEST_SUMMARY '))
            self.assertLess(len(bounded),2048)
            self.assertEqual(len(redacted['testFailures']),4)
            self.assertEqual(redacted['failuresOmitted'],96)
            self.assertNotIn('totalTestCount',redacted['counts'])
            for private in [b'SECRET',b'/Users',b'::error::',b'private',b'devicesAndConfigurations']:self.assertNotIn(private,bounded)
            summary.write_text('{bad JSON')
            self.assertEqual(invoke(None).stdout,b'')
            summary.write_bytes(b'x'*(1024*1024+1))
            self.assertEqual(invoke(None).stdout,b'')
        self.assertLess(self.script.index("<<'PY_GUEST_STDOUT'"),self.script.index("<<'PY_PACK'"))

    def test_actual_export_stage_runs_through_bounded_and_preserves_validation_failure(self):
        # Execute the real shell wrapper plus the real export stage. A direct exec of
        # the Python body cannot catch stdin being consumed by the wrapper itself.
        wrapper=self.script.split('bounded() {\n',1)[1].split('\n}\nfinish()',1)[0]
        stage=self.script.split('EXPORT_EXIT=0\n',1)[1].split('\nDIAGNOSTIC_EXIT=0',1)[0]
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);tools=root/'bin';tools.mkdir()
            xcrun=tools/'xcrun'
            xcrun.write_text("""#!/usr/bin/env python3
import json,pathlib,sys
root=pathlib.Path(__file__).parent
(root/'executed').write_text('actual child executed')
if (root/'refuse').exists():raise SystemExit(17)
if 'help' in sys.argv:print('--path --output-path')
elif 'export' in sys.argv:
    out=pathlib.Path(sys.argv[sys.argv.index('--output-path')+1]);out.mkdir();records=[]
    for name in ['01-entry','02-city','03-games','04-keyboard','05-reset','06-help','07-about']:
        filename=name+'.png';(out/filename).write_bytes(b'\\x89PNG\\r\\n\\x1a\\n'+b'x'*1100)
        records.append(dict(exportedFileName=filename,suggestedHumanReadableName=filename))
    (out/'manifest.json').write_text(json.dumps([dict(attachments=records)]))
else:print((root/'summary.json').read_text())
""")
            xcrun.chmod(0o700)
            for mode in ['pass','wrong-summary','tool-refused']:
                with self.subTest(mode=mode):
                    own=root/mode;own.mkdir();(own/'Guest.xcresult').mkdir();evidence=own/'evidence';evidence.mkdir()
                    (tools/'summary.json').write_text(json.dumps(dict(totalTestCount=1,passedTests=1,failedTests=0,skippedTests=0) if mode=='pass' else dict(totalTestCount=0,passedTests=0,failedTests=0,skippedTests=0)))
                    (tools/'executed').unlink(missing_ok=True)
                    if mode=='tool-refused':(tools/'refuse').write_text('mock tool exit17')
                    shell='set -euo pipefail\nTMP_ROOT='+shlex.quote(str(own))+'\nEVIDENCE='+shlex.quote(str(evidence))+'\nUI_EXIT=0\nbounded() {\n'+wrapper+'\n}\nEXPORT_EXIT=0\n'+stage+'\nexit "$EXPORT_EXIT"\n'
                    completed=subprocess.run(['bash','-c',shell],capture_output=True,env={**os.environ,'PATH':str(tools)+os.pathsep+os.defpath},timeout=10)
                    self.assertTrue((tools/'executed').is_file(),'bounded must actually execute the exporter body, not return0 after EOF')
                    if mode=='pass':
                        self.assertEqual(completed.returncode,0,completed.stderr)
                        self.assertEqual(len(list(evidence.glob('guest-*.png'))),7)
                        self.assertEqual(json.loads((evidence/'guest-summary.json').read_text())['passedTests'],1)
                    else:
                        self.assertNotEqual(completed.returncode,0,'export/tool validation failure must propagate through bounded')
                        self.assertIn(b'One actual passing test' if mode=='wrong-summary' else b'Actual xcresulttool refused supported command', (evidence/'guest-export.log').read_bytes())


    def test_actual_moscow_games_hierarchy_without_standalone_city_qualifies(self):
        # Relevant labels and 9 actions from actual48722227842/f07 retained hierarchy.
        # Evaluate the real simple return expression offline; this is not XCTest proof.
        swift=(ROOT/'scripts/ci/ios-guest-route-ui-test.swift').read_text()
        guard=swift.split('try wait("Settled Moscow Games", seconds: 45) {',1)[1].split('capture("03-games")',1)[0]
        expression=guard.split('return ',1)[1].rsplit('}',1)[0].strip()
        def qualifies(labels, cards):
            catalogue=cards>0 or 'Пока нет игр' in labels or 'По этим условиям игр пока нет' in labels
            value=re.sub(r'self\.text\("([^"\n]+)"\)',lambda m:str(m[1] in labels),expression)
            value=value.replace('catalogue',str(catalogue)).replace('&&',' and ').replace('||',' or ').replace('!',' not ')
            self.assertRegex(value,r'^[\s()TrueFalsandorot]+$')
            return eval(' '.join(value.split()),{'__builtins__':{}},{})
        labels={'Игры в Москве.','Игры в Москве','Найдено: 9','ИГРЫ РЯДОМ · МОСКВА'}
        self.assertNotIn('Москва',labels);self.assertTrue(qualifies(labels,9))
        self.assertFalse(qualifies(labels-{'Игры в Москве.'},9))
        self.assertFalse(qualifies(labels,0))
        for blocked in ['Загружаем игры…','Не удалось загрузить','Сервис временно недоступен','Недоступно']:
            with self.subTest(blocked=blocked):self.assertFalse(qualifies(labels|{blocked},9))
        self.assertTrue(qualifies({'Игры в Москве.','Пока нет игр'},0))
        self.assertTrue(qualifies({'Игры в Москве.','По этим условиям игр пока нет'},0))

    def test_actual_export_manifest_ordinals_select_only_closed_milestones(self):
        # Exact filename/name pairs from actual f07 guest-attachments-manifest.json;
        # PNG bytes below are controlled fixtures: actual failed upload retained no PNGs.
        code=self.script.split("<<'PY_GUEST_EXPORT'\n",1)[1].split('\nPY_GUEST_EXPORT',1)[0]
        actual=[('976F47FF-FE8A-4633-B2E0-3FBB9D1BC719.png','08-failure_0_C6F22633-9857-4255-BECF-749C8F9F204A.png'),
                ('AB4166F9-5129-4A2C-A747-CD1D7E1C32D6.png','02-city_0_C4736D7C-A5D4-43C2-8BB3-01DACFD7361B.png'),
                ('18629734-4D1A-4F68-AEB6-D4C06D1CAF20.png','01-entry_0_91D1D9D9-165D-4790-90F6-117CF6977456.png'),
                ('D590C082-F20F-43E8-926D-B09779A18322.txt','08-failure-hierarchy_1_C6F22633-9857-4255-BECF-749C8F9F204A.txt'),
                ('17AFC193-AA69-4307-97C4-A5EAF02CB70C.txt','01-entry-hierarchy_1_91D1D9D9-165D-4790-90F6-117CF6977456.txt')]
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t);result=root/'Guest.xcresult';result.mkdir()
            for mode in ['actual','unrelated','duplicate','unsafe','bad-png']:
                with self.subTest(mode=mode):
                    out=root/(mode+'-attachments');evidence=root/mode;evidence.mkdir()
                    records=[dict(exportedFileName=f,suggestedHumanReadableName=n) for f,n in actual]
                    if mode=='unrelated':records += [dict(exportedFileName='unrelated',suggestedHumanReadableName=n) for n in ['UI Snapshot 2026-12-11','01-entry_private.png','01-entry-hierarchy-private.txt','01-entry_0_not-uuid.png','09-private_0_91D1D9D9-165D-4790-90F6-117CF6977456.png']]
                    if mode=='duplicate':records.append(dict(records[0]))
                    if mode=='unsafe':records[0]['exportedFileName']='../outside.png'
                    def run(argv,**kwargs):
                        if 'help' in argv:return subprocess.CompletedProcess(argv,0,b'--path --output-path',b'')
                        if 'export' in argv:
                            out.mkdir()
                            for f,n in actual:(out/f).write_bytes(b'actual-shaped hierarchy fixture' if f.endswith('.txt') else b'\x89PNG\r\n\x1a\n'+b'x'*1100)
                            if mode=='bad-png':(out/actual[0][0]).write_bytes(b'not an actual PNG'+b'x'*1100)
                            (out/'manifest.json').write_text(json.dumps([dict(attachments=records)]));return subprocess.CompletedProcess(argv,0,b'exported',b'')
                        return subprocess.CompletedProcess(argv,0,b'{"totalTestCount":1,"passedTests":0,"failedTests":1,"skippedTests":0}',b'')
                    args=['inline-export',str(result),str(out),str(evidence),'65']
                    with mock.patch.object(sys,'argv',args),mock.patch.object(subprocess,'run',side_effect=run):
                        if mode in ['duplicate','unsafe','bad-png']:
                            with self.assertRaises(AssertionError):exec(compile(code,'<actual f07 manifest export>','exec'),{})
                        else:
                            exec(compile(code,'<actual f07 manifest export>','exec'),{})
                            self.assertEqual(sorted(f.name for f in evidence.glob('guest-*.png')),['guest-01-entry.png','guest-02-city.png','guest-08-failure.png'])
                            self.assertEqual(len(list(evidence.glob('guest-*-hierarchy.txt'))),2)
                            self.assertEqual(json.loads((evidence/'guest-summary.json').read_text())['failedTests'],1)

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
