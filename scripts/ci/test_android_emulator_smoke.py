import contextlib
import importlib.util
import io
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest import mock
import zipfile

spec=importlib.util.spec_from_file_location('smoke',pathlib.Path(__file__).with_name('android-emulator-smoke.py'))
smoke=importlib.util.module_from_spec(spec);spec.loader.exec_module(smoke)

class PolicyTests(unittest.TestCase):
    def event(self):
        repo=dict(id=1416250340,private=False,visibility='public',full_name=smoke.REPO,fork=False)
        return dict(action='synchronize',repository=repo,pull_request=dict(state='open',draft=False,base=dict(ref='dev',repo=repo.copy()),head=dict(ref='automation/android-emulator-522',sha='a'*40,repo=repo.copy())))
    def env(self):
        return dict(GITHUB_EVENT_NAME='pull_request',GITHUB_REPOSITORY=smoke.REPO,GITHUB_HEAD_REF='automation/android-emulator-522',GITHUB_BASE_REF='dev',GITHUB_SHA='b'*40)
    def bound(self):
        return mock.patch.multiple(smoke,M107='c'*40,BASELINE='c'*40,BASE_TREE='d'*40,APK_URL='https://files.anpavel.ru/projects/gobadminton/mobile/dev/alpha.100-arm64-v8a-'+('c'*12)+'-'+('e'*12)+'/GoBadminton-DEV-native-0.1.0-107-arm64.apk',APK_SHA256='e'*64,APK_BYTES=100,PUBLICATION_SHA256='f'*64,SIGN_SHA256='0'*64,PAYLOAD={p:'1'*64 for p in smoke.PAYLOAD})
    def test_unbound_before_any_tools_network_or_staging(self):
        with mock.patch.object(smoke,'M107','UNBOUND'), mock.patch.object(smoke,'source_proof') as source, mock.patch.object(smoke,'execute') as execute, tempfile.TemporaryDirectory() as t:
            p=pathlib.Path(t)/'event.json';p.write_text(json.dumps(self.event()))
            with contextlib.redirect_stderr(io.StringIO()):self.assertEqual(smoke.main({**self.env(),'GITHUB_EVENT_PATH':str(p)}),1)
            source.assert_not_called();execute.assert_not_called()
    def test_unbound_refusal_remains_early_under_mock_bound_release(self):
        with self.bound():
            self.test_unbound_before_any_tools_network_or_staging()
    def test_open_same_repo_accepts_actual_event_head_not_synthetic_sha(self):
        with self.bound():self.assertEqual(smoke.admission(self.event(),self.env()),'a'*40)
    def test_fork_draft_closed_branch_and_private_refused(self):
        with self.bound():
            for field,value in [('fork',True),('private',True)]:
                e=self.event();e['pull_request']['head']['repo'][field]=value
                with self.assertRaises(smoke.Hold):smoke.admission(e,self.env())
            for key,value in [('state','closed'),('draft',True)]:
                e=self.event();e['pull_request'][key]=value
                with self.assertRaises(smoke.Hold):smoke.admission(e,self.env())
            e=self.event();e['pull_request']['head']['ref']='other'
            with self.assertRaises(smoke.Hold):smoke.admission(e,self.env())
    def test_snapshot_actual_head_additive_allowlist_and_payload(self):
        with self.bound():
            args=['a'*40,'a'*40,'d'*40,True,[('A',p) for p in smoke.ALLOWED],'',smoke.PAYLOAD,'m','m'];smoke.validate_snapshot(*args)
            for index,value in [(0,'b'*40),(2,'x'*40),(3,False),(4,[('M',p) for p in smoke.ALLOWED]),(5,'dirty'),(6,{}),(7,'changed')]:
                bad=args.copy();bad[index]=value
                with self.assertRaises(smoke.Hold):smoke.validate_snapshot(*bad)
    def test_wrong_head_refuses_before_execute(self):
        with self.bound(),mock.patch.object(smoke,'source_proof',side_effect=smoke.Hold('actual HEAD')) as source,mock.patch.object(smoke,'execute') as execute,tempfile.TemporaryDirectory() as t:
            p=pathlib.Path(t)/'event.json';p.write_text(json.dumps(self.event()))
            with contextlib.redirect_stderr(io.StringIO()):self.assertEqual(smoke.main({**self.env(),'GITHUB_EVENT_PATH':str(p)}),1)
            source.assert_called_once();execute.assert_not_called()
    def test_download_digest_size_redirect_and_no_retry(self):
        class Response(io.BytesIO):
            status=200
            def geturl(self):return self.url
        for size,digest,url,reason in [(3,'0'*64,'https://example.test/a','digest'),(2,'0'*64,'https://example.test/a','bytes'),(4,'0'*64,'https://example.test/a','size'),(3,'0'*64,'https://example.test/redirect','HTTPS')]:
            response=Response(b'abc');response.url=url
            with self.subTest(reason=reason),tempfile.TemporaryDirectory() as t,mock.patch.object(smoke,'open_exact',return_value=response) as get:
                with self.assertRaisesRegex(smoke.Hold,reason):smoke.download('https://example.test/a',pathlib.Path(t)/'a',size,digest,smoke.time.monotonic()+10)
                get.assert_called_once()
    def test_redirect_refuses_before_followup_request(self):
        with self.assertRaisesRegex(smoke.Hold,'redirect refused'):
            smoke.NoRedirect().redirect_request(None,None,302,'found',{},'https://other.invalid/private')
    def test_stop_signals_only_owned_group_with_finite_escalation(self):
        p=mock.Mock(pid=1234);p.poll.return_value=None;p.wait.side_effect=[subprocess.TimeoutExpired('owned',10),0]
        with mock.patch.object(smoke.os,'killpg') as kill:
            smoke.stop(p);self.assertEqual(kill.call_args_list,[mock.call(1234,smoke.signal.SIGTERM),mock.call(1234,smoke.signal.SIGKILL)]);self.assertEqual(p.wait.call_args_list,[mock.call(timeout=10),mock.call(timeout=5)])
    def test_zip_paths_symlinks_crc_and_safe_extract(self):
        with tempfile.TemporaryDirectory() as t:
            t=pathlib.Path(t)
            for i,name in enumerate(['../escape','/absolute','x86_64/../../escape','x86_64\\escape']):
                p=t/str(i)
                with zipfile.ZipFile(p,'w') as z:z.writestr(name,b'x')
                with self.assertRaises(smoke.Hold):smoke.safe_zip(p,t/('out'+str(i)))
            p=t/'link'
            with zipfile.ZipFile(p,'w') as z:
                entry=zipfile.ZipInfo('x86_64/link');entry.external_attr=(0o120777<<16);z.writestr(entry,'target')
            with self.assertRaises(smoke.Hold):smoke.safe_zip(p)
            p=t/'valid'
            with zipfile.ZipFile(p,'w') as z:z.writestr('x86_64/file',b'payload')
            self.assertEqual(smoke.safe_zip(p,t/'good'),7);self.assertEqual((t/'good/x86_64/file').read_bytes(),b'payload')
            corrupt=bytearray(p.read_bytes());at=corrupt.index(b'payload');corrupt[at]=0;p.write_bytes(corrupt)
            with self.assertRaises(zipfile.BadZipFile):smoke.safe_zip(p,t/'badcrc')
    def test_no_kvm_before_large_download(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),dict(RUNNER_ENVIRONMENT='github-hosted'))
            with mock.patch.object(smoke.os,'uname',return_value=type('U',(),dict(machine='x86_64'))()),mock.patch.object(pathlib.Path,'read_text',return_value='VERSION_ID="24.04"'),mock.patch.object(pathlib.Path,'lstat',side_effect=FileNotFoundError),mock.patch.object(smoke,'download') as download,mock.patch.object(r,'run') as command:
                with self.assertRaisesRegex(smoke.Hold,'KVM'):r.preflight(pathlib.Path('/fake/sdk'))
                download.assert_not_called();command.assert_not_called()
    def test_existing_character_kvm_permission_is_prepared_before_download(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),dict(RUNNER_ENVIRONMENT='github-hosted'))
            info=mock.Mock(st_mode=smoke.stat.S_IFCHR|0o660,st_dev=1,st_ino=2,st_rdev=3,st_uid=0,st_gid=100)
            acl=b'# file: /dev/kvm\n# owner: root\n# group: kvm\nuser::rw-\ngroup::rw-\nother::---\n'
            with mock.patch.object(smoke.os,'uname',return_value=type('U',(),dict(machine='x86_64'))()),mock.patch.object(pathlib.Path,'read_text',return_value='VERSION_ID="24.04"'),mock.patch.object(pathlib.Path,'exists',return_value=True),mock.patch.object(pathlib.Path,'stat',return_value=info),mock.patch.object(pathlib.Path,'lstat',return_value=info),mock.patch.object(pathlib.Path,'glob',return_value=[]),mock.patch.object(smoke.os,'access',side_effect=[False,False,False,False,True,True]),mock.patch.object(smoke.shutil,'which',side_effect=lambda n:'/usr/bin/'+n),mock.patch.object(r,'write'),mock.patch.object(r,'run',return_value=acl) as command,mock.patch.object(smoke,'download') as download:
                with self.assertRaisesRegex(smoke.Hold,'build-tools'):r.preflight(pathlib.Path('/fake/sdk'))
                self.assertIn('kvm-grant',[c.args[0] for c in command.call_args_list]);download.assert_not_called()
    def kvm_states(self,mode=0o660):
        before=dict(exists=True,character=True,mode=mode,identity=[1,2,3,0,100],readable=False,writable=False)
        return before,{**before,'readable':True,'writable':True}
    def test_kvm_acl_grant_and_exact_restore_on_later_failure(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{})
            before,after=self.kvm_states();acl=b'# file: /dev/kvm\nuser::rw-\ngroup::rw-\nother::---\n'
            with mock.patch.object(r,'kvm_state',side_effect=[before,before,after,after,before]),mock.patch.object(smoke.shutil,'which',side_effect=lambda n:'/usr/bin/'+n),mock.patch.object(smoke.os,'getuid',return_value=1001),mock.patch.object(r,'run',return_value=acl) as command:
                r.prepare_kvm();self.assertIsNotNone(r.kvm_restore)
                self.assertEqual(command.call_args_list[1].args[1],['/usr/bin/sudo','-n','--','/usr/bin/setfacl','-m','u:1001:rw','--','/dev/kvm'])
                r.deadline=0;self.assertTrue(r.cleanup());self.assertIsNone(r.kvm_restore)
                self.assertEqual(command.call_args_list[2].args[0],'kvm-restore')
                self.assertIn('--restore='+str(pathlib.Path(t)/'kvm-original.acl'),command.call_args_list[2].args[1])
                self.assertEqual((pathlib.Path(t)/'kvm-original.acl').read_bytes(),acl)
    def test_kvm_mode_fallback_single_grant_and_failed_grant_restores(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});before,after=self.kvm_states(0o600)
            with mock.patch.object(r,'kvm_state',side_effect=[before,before,after,before]),mock.patch.object(smoke.shutil,'which',side_effect=lambda n:None if n in ('getfacl','setfacl') else '/usr/bin/'+n),mock.patch.object(r,'run',side_effect=[smoke.Hold('grant timeout'),b'']) as command:
                with self.assertRaisesRegex(smoke.Hold,'grant timeout'):r.prepare_kvm()
                self.assertTrue(r.cleanup())
                self.assertEqual([x.args[0] for x in command.call_args_list],['kvm-grant','kvm-restore'])
                self.assertEqual(command.call_args_list[0].args[1],['/usr/bin/sudo','-n','--','/usr/bin/chmod','0606','--','/dev/kvm'])
                self.assertEqual(command.call_args_list[1].args[1],['/usr/bin/sudo','-n','--','/usr/bin/chmod','0600','--','/dev/kvm'])
    def test_kvm_absent_noncharacter_and_already_accessible_no_permission_commands(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});before,after=self.kvm_states()
            with mock.patch.object(r,'run') as command,mock.patch.object(smoke,'download') as download:
                for state,reason in [({**before,'exists':False},'absent'),({**before,'character':False},'character')]:
                    with mock.patch.object(r,'kvm_state',return_value=state):
                        with self.assertRaisesRegex(smoke.Hold,reason):r.prepare_kvm()
                with mock.patch.object(r,'kvm_state',return_value=after):r.prepare_kvm()
                command.assert_not_called();download.assert_not_called();self.assertIsNone(r.kvm_restore)
    def test_kvm_no_access_after_grant_holds_and_replacement_blocks_restore(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});before,_=self.kvm_states()
            with mock.patch.object(r,'kvm_state',side_effect=[before,before,before,{**before,'identity':[9,9,9,0,100]}]),mock.patch.object(smoke.shutil,'which',side_effect=lambda n:None if n in ('getfacl','setfacl') else '/usr/bin/'+n),mock.patch.object(r,'run') as command,mock.patch.object(smoke,'download') as download:
                with self.assertRaisesRegex(smoke.Hold,'read/write'):r.prepare_kvm()
                self.assertFalse(r.cleanup());self.assertEqual(command.call_count,1);download.assert_not_called()
                self.assertIn('another node',(pathlib.Path(t)/'cleanup.json').read_text())
    def test_inventory_records_all_tools_before_missing_tool_gate(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),dict(RUNNER_ENVIRONMENT='github-hosted'))
            with mock.patch.object(smoke.os,'uname',return_value=type('U',(),dict(machine='x86_64'))()),mock.patch.object(pathlib.Path,'read_text',return_value='VERSION_ID="24.04"'),mock.patch.object(pathlib.Path,'glob',return_value=[]),mock.patch.object(smoke.shutil,'which',return_value=None),mock.patch.object(smoke.socket,'socket'),mock.patch.object(r,'prepare_kvm'),mock.patch.object(smoke,'download') as download,mock.patch.object(r,'run') as command:
                with self.assertRaises(smoke.Hold):r.preflight(pathlib.Path('/missing-sdk'))
            inventory=pathlib.Path(t)/'tools-before.json'
            self.assertTrue(inventory.is_file(),'individual tool inventory must precede combined gate')
            facts=json.loads(inventory.read_text())['tools'];self.assertEqual(set(facts),{'emulator','adb','aapt','signer','ffmpeg','ffprobe'})
            self.assertFalse(facts['ffmpeg']['required']);self.assertFalse(facts['ffprobe']['required'])
            self.assertTrue(all(not facts[n]['executable'] for n in facts));download.assert_not_called();command.assert_not_called()
    def sdk_fixture(self,path,emulator=False):
        for n in ['platform-tools/adb','build-tools/37.0.0/aapt2','build-tools/37.0.0/apksigner']+(['emulator/emulator'] if emulator else []):
            p=path/n;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'fixture never executed');p.chmod(0o755)
    def test_existing_sdk_without_media_tools_reuses_emulator_without_download(self):
        with tempfile.TemporaryDirectory() as t:
            base=pathlib.Path(t);sdk=base/'original-sdk';work=base/'work';work.mkdir();self.sdk_fixture(sdk,True)
            r=smoke.Runtime(work,work,{})
            with mock.patch.object(smoke.shutil,'which',return_value=None),mock.patch.object(smoke,'download') as download:
                r.inventory_tools(sdk);r.bootstrap_emulator(sdk);download.assert_not_called()
            self.assertEqual(set(r.tools),{'emulator','adb','aapt','signer'})
            self.assertEqual((work/'sdk/emulator').resolve(),sdk/'emulator')
            facts=json.loads((work/'tools-before.json').read_text())['tools'];self.assertFalse(facts['ffmpeg']['required']);self.assertFalse(facts['ffmpeg']['executable'])
    def test_missing_emulator_exact_owned_archive_safe_executable_extract(self):
        with tempfile.TemporaryDirectory() as t:
            base=pathlib.Path(t);sdk=base/'original-sdk';work=base/'work';work.mkdir();self.sdk_fixture(sdk)
            r=smoke.Runtime(work,work,{})
            def fetch(url,target,size,digest,deadline):
                self.assertEqual((url,size,digest),(smoke.EMULATOR_URL,349658551,'cbc7c3cfb83220b8a0f9c513fdab557712e74d339ec19ddffa43f23350ae9bdd'))
                with zipfile.ZipFile(target,'w') as z:
                    e=zipfile.ZipInfo('emulator/emulator');e.external_attr=0o100755<<16;z.writestr(e,b'fixture never executed')
                    z.writestr('emulator/source.properties','Pkg.Revision=37.2.13\nPkg.BuildId=16740729\n')
            with mock.patch.object(smoke.shutil,'which',return_value=None),mock.patch.object(smoke,'download',side_effect=fetch) as download:
                r.inventory_tools(sdk);r.bootstrap_emulator(sdk);download.assert_called_once()
            self.assertFalse((sdk/'emulator').exists());self.assertEqual(r.tools['emulator'].stat().st_mode&0o777,0o755)
            self.assertEqual((work/'sdk/emulator').resolve(),work/'emulator-bootstrap/emulator')
            self.assertEqual(json.loads((work/'emulator-source.json').read_text())['source'],'OWN_PINNED_OFFICIAL_ARCHIVE')
    def test_broken_existing_emulator_refuses_without_fallback_and_all_diagnostics_saved(self):
        with tempfile.TemporaryDirectory() as t:
            base=pathlib.Path(t);sdk=base/'original-sdk';work=base/'work';work.mkdir();self.sdk_fixture(sdk,True);(sdk/'emulator/emulator').chmod(0o644)
            r=smoke.Runtime(work,work,{})
            with mock.patch.object(smoke.shutil,'which',return_value=None),mock.patch.object(smoke,'download') as download:
                with self.assertRaisesRegex(smoke.Hold,'existing emulator'):r.inventory_tools(sdk)
                download.assert_not_called()
            facts=json.loads((work/'tools-before.json').read_text())['tools'];self.assertTrue(facts['emulator']['isFile']);self.assertFalse(facts['emulator']['executable'])
    def test_owned_emulator_zip_rejects_wrong_root_and_strips_special_mode_bits(self):
        with tempfile.TemporaryDirectory() as t:
            p=pathlib.Path(t);bad=p/'bad.zip'
            with zipfile.ZipFile(bad,'w') as z:z.writestr('x86_64/not-emulator',b'x')
            with self.assertRaisesRegex(smoke.Hold,'archive root'):smoke.safe_zip(bad,p/'bad',root_name='emulator',executable_modes=True)
            good=p/'good.zip'
            with zipfile.ZipFile(good,'w') as z:
                e=zipfile.ZipInfo('emulator/bin');e.external_attr=0o106755<<16;z.writestr(e,b'x')
            smoke.safe_zip(good,p/'good',root_name='emulator',executable_modes=True)
            self.assertEqual((p/'good/emulator/bin').stat().st_mode&0o7777,0o755)
    def test_city_query_uses_actual_field_fresh_filtered_target_and_observed_ime_only(self):
        # Actual AA03-city-list.xml SHA90dc622abfdbc349eaf9d890f0a8cf71294c609dfb8487658e1809fa4f6f4537 relevant nodes.
        original=smoke.ET.Element('hierarchy');entry=self.node('Введите город',desc='Название города',bounds='[44,839][1036,988]',clickable='true');entry.set('class','android.widget.EditText');entry.set('focused','false');original.append(entry)
        for city,y in [('Волгоград',1411),('Воронеж',1649),('Екатеринбург',1886),('Казань',2123)]:original.append(self.node(desc='Выбрать '+city,bounds=f'[713,{y}][984,{y+124}]',clickable='true'))
        self.assertTrue(smoke.route(original,'city'));self.assertNotIn('Выбрать Москва',smoke.values(original))
        with self.assertRaisesRegex(smoke.Hold,'unique visible enabled action missing'):smoke.target(original,'Выбрать Москва')
        for mode in ['hidden','shown','unknown','ambiguous']:
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as t:
                state=dict(tapped=False,typed=False,back=False);r=mock.Mock(evidence=pathlib.Path(t));ui=smoke.UI(r)
                def read(name):
                    root=smoke.ET.fromstring(smoke.ET.tostring(original));root[0].set('focused',str(state['tapped']).lower())
                    if mode=='ambiguous':root.append(smoke.ET.fromstring(smoke.ET.tostring(root[0])))
                    if state['typed']:
                        root[0].set('text','moscow')
                        for n in list(root)[1:]:root.remove(n)
                        root.append(self.node(desc='Выбрать Москва',bounds='[600,1300][1000,1420]',clickable='true'))
                    (pathlib.Path(t)/(name+'.xml')).write_bytes(smoke.ET.tostring(root));return root
                def adb(name,*args,**kwargs):
                    if name=='city-search-tap':state['tapped']=True
                    if name=='city-search-input':self.assertTrue(state['tapped']);self.assertEqual(args,('shell','input','text','moscow'));state['typed']=True
                    if name=='city-keyboard-back':state['back']=True
                    if name in ('city-ime-state','city-ime-after'):return b'no current visibility field' if mode=='unknown' else b'mInputShown='+ (b'true' if mode=='shown' and not state['back'] else b'false')
                    return b''
                r.adb.side_effect=adb
                with mock.patch.object(ui,'read',side_effect=read),mock.patch.object(ui,'capture'):
                    if mode in ('unknown','ambiguous'):
                        with self.assertRaises(smoke.Hold):ui.choose_moscow()
                    else:ui.choose_moscow()
                calls={x.args[0]:x.args[1:] for x in r.adb.call_args_list}
                if mode=='ambiguous':r.adb.assert_not_called();continue
                self.assertEqual(calls['city-search-tap'],('shell','input','tap','540','913'))
                if mode=='unknown':self.assertNotIn('moscow-tap',calls);self.assertNotIn('city-keyboard-back',calls);continue
                self.assertEqual(calls['moscow-tap'],('shell','input','tap','800','1360'))
                self.assertEqual('city-keyboard-back' in calls,mode=='shown')
                self.assertEqual(sum(c.args[0]=='city-search-input' for c in r.adb.call_args_list),1)
    def test_actual_bridge_required_and_install_single_intent(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{})
            with mock.patch.object(r,'adb',side_effect=[b'x86_64',b'0']) as adb:
                with self.assertRaisesRegex(smoke.Hold,'translation'):r.require_bridge()
                with self.assertRaisesRegex(smoke.Hold,'bridge'):r.install(pathlib.Path('/not-used'))
                self.assertEqual(adb.call_count,2)
            r.bridge=True;r.installed=True
            with mock.patch.object(r,'adb') as adb:
                with self.assertRaises(smoke.Hold):r.install(pathlib.Path('/not-used'))
                adb.assert_not_called()
    def test_timeout_stops_owned_process_without_replay(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});p=mock.Mock(pid=1234,returncode=-15);p.wait.side_effect=subprocess.TimeoutExpired('one',1);p.poll.return_value=None
            item=(p,'one',['one'],[bytearray(),bytearray()],[],0)
            with mock.patch.object(smoke,'stop') as stop:
                with self.assertRaisesRegex(smoke.Hold,'no retry'):r.finish(item,1)
                self.assertEqual(p.wait.call_count,1);stop.assert_called_once_with(p)
    def test_cleanup_only_recorded_owned_processes(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});one=mock.Mock(pid=11);two=mock.Mock(pid=22);one.poll.return_value=two.poll.return_value=0;r.processes=[(one,'one',[],[],[],0),(two,'two',[],[],[],0)]
            with mock.patch.object(smoke,'stop') as stop,mock.patch.object(r,'finish'):
                self.assertTrue(r.cleanup());self.assertEqual(stop.call_args_list,[mock.call(two),mock.call(one)])
    def test_wrong_route_and_ambiguous_button_prevent_input(self):
        xml='<hierarchy><node package="'+smoke.PACKAGE+'" text="Войти" clickable="true" enabled="true" bounds="[0,0][100,100]"/></hierarchy>'
        r=mock.Mock();ui=smoke.UI(r)
        with mock.patch.object(ui,'read',return_value=smoke.ET.fromstring(xml)):
            with self.assertRaisesRegex(smoke.Hold,'wrong route'):ui.tap('players','Войти','bad')
            r.adb.assert_not_called()
    def test_completed_commands_are_not_refinalized_by_cleanup(self):
        with tempfile.TemporaryDirectory() as t:
            r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),{});p=mock.Mock(pid=33,returncode=0);p.poll.return_value=0
            item=(p,'done',['one'],[bytearray(b'ok'),bytearray()],[],123.0);r.processes=[item]
            self.assertEqual(r.finish(item,1),b'ok');before=(pathlib.Path(t)/'done-command.json').read_bytes()
            with mock.patch.object(smoke,'stop') as stop,mock.patch.object(r,'finish') as finish:
                self.assertTrue(r.cleanup());stop.assert_not_called();finish.assert_not_called()
            self.assertEqual((pathlib.Path(t)/'done-command.json').read_bytes(),before)
    def node(self,text='',desc='',bounds='[0,0][100,100]',clickable='false'):
        return smoke.ET.Element('node',dict(text=text,**{'content-desc':desc,'bounds':bounds,'clickable':clickable,'enabled':'true','package':smoke.PACKAGE}))
    def finder(self):
        root=smoke.ET.Element('hierarchy')
        for n in [self.node(desc='Закрыть свайп и вернуться к игрокам',bounds='[920,120][1040,240]',clickable='true'),self.node(desc='Пропустить игрока',bounds='[60,2100][400,2200]',clickable='true'),self.node(text='Алексей',bounds='[20,700][500,760]'),self.node(text='NTRP 4.5 · Москва · Север',bounds='[20,780][700,820]'),self.node(text='Уровень — со слов игрока',bounds='[20,830][700,865]')]:root.append(n)
        return root
    def test_cover_identity_excludes_disclaimer_and_refuses_ambiguous_meta(self):
        ui=smoke.UI(mock.Mock());root=self.finder()
        self.assertEqual(ui.identity(root),'Алексей')
        root.append(self.node(text='NTRP 3.5 · Казань',bounds='[0,3000][700,3040]'))
        self.assertEqual(ui.identity(root),'Алексей')
        root.append(self.node(text='NTRP 3.5 · Казань',bounds='[20,900][700,940]'))
        with self.assertRaisesRegex(smoke.Hold,'one visible card level'):ui.identity(root)
    def test_cover_metadata_accepts_actual_level_catalog_with_disclaimer(self):
        ui=smoke.UI(mock.Mock())
        levels=['Уровень не указан','Начинающий','Средний','Продвинутый']+[f'NTRP {n/2:.1f}' for n in range(2,15)]
        for level in levels:
            with self.subTest(level=level):
                root=self.finder();root[3].set('text',level+' · Москва · Север')
                self.assertEqual(ui.identity(root),'Алексей')
    def test_offscreen_labels_do_not_select_or_qualify_and_ambiguity_refuses(self):
        root=smoke.ET.Element('hierarchy');root.append(self.node('О сервисе →',bounds='[0,3000][100,3100]',clickable='true'))
        self.assertNotIn('О сервисе →',smoke.values(root))
        root.append(self.node('О сервисе →',bounds='[0,20][100,100]',clickable='true'));self.assertEqual(smoke.target(root,'О сервисе →'),(0,20,100,100))
        root.append(self.node('О сервисе →',bounds='[200,20][300,100]',clickable='true'))
        with self.assertRaisesRegex(smoke.Hold,'unique'):smoke.target(root,'О сервисе →')
    def test_wait_accepts_late_tutorial_and_preserves_poll_observations(self):
        with tempfile.TemporaryDirectory() as t:
            r=mock.Mock(evidence=pathlib.Path(t));ui=smoke.UI(r);first=smoke.ET.Element('hierarchy');first.append(self.node('Имя игрока'));second=smoke.ET.Element('hierarchy');second.append(self.node(desc='Закрыть подсказку',clickable='true'))
            roots=iter([first,second])
            def read(name):
                root=next(roots);(r.evidence/(name+'.xml')).write_bytes(smoke.ET.tostring(root));return root
            with mock.patch.object(ui,'read',side_effect=read),mock.patch.object(ui,'capture') as capture,mock.patch.object(smoke.time,'sleep'):
                self.assertIs(ui.wait('finder-entry','entry'),second);capture.assert_called_once_with('entry')
            self.assertTrue((r.evidence/'entry-poll-0.xml').is_file());self.assertTrue((r.evidence/'entry-poll-1.xml').is_file());self.assertTrue(smoke.route(smoke.ET.fromstring((r.evidence/'entry.xml').read_bytes()),'tutorial'))
            self.assertTrue(smoke.route(self.finder(),'finder-entry'))
    def test_one_started_movie_retained_on_after_route_failure_and_fresh_geometry(self):
        with tempfile.TemporaryDirectory() as t:
            r=mock.Mock(evidence=pathlib.Path(t),tools=dict(adb=pathlib.Path('/fake/adb'),ffprobe=pathlib.Path('/fake/ffprobe'),ffmpeg=pathlib.Path('/fake/ffmpeg')));ui=smoke.UI(r)
            recorder=mock.Mock();recorder.poll.return_value=None;r.spawn.return_value=(recorder,)
            def adb(name,*args,**kwargs):
                if name=='left-pull':pathlib.Path(args[-1]).write_bytes(b'\x00\x00\x00\x18ftypmp42'+b'movie'*300)
                return b''
            r.adb.side_effect=adb;r.run.side_effect=AssertionError('hosted multimedia tools must not execute')
            with mock.patch.object(ui,'read',return_value=self.finder()),mock.patch.object(ui,'wait',side_effect=smoke.Hold('actual next route unavailable')),mock.patch.object(smoke.time,'sleep'):
                with self.assertRaisesRegex(smoke.Hold,'next route'):ui.motion('Алексей')
            self.assertTrue((r.evidence/'left.mp4').is_file());r.finish.assert_called_once_with((recorder,),16);r.run.assert_not_called()
            motion=r.write.call_args_list[-1].args[1];self.assertIsNone(motion['encodedDuration']);self.assertIn('PENDING_ROOT',motion['postprocessing'])
            gestures=[c for c in r.adb.call_args_list if c.args[0]=='left-once'];self.assertEqual(len(gestures),1);self.assertEqual(gestures[0].args[4:7],('880','1263','200'))
            self.assertEqual([c.args[0] for c in r.adb.call_args_list],['left-once','left-pull'])
            self.assertTrue(any(c.args[0]=='motion.json' for c in r.write.call_args_list));self.assertEqual(r.spawn.call_count,1)
    def cold_games(self):
        root=smoke.ET.Element('hierarchy')
        for text,desc in [('Москва',''),('Игры в Москве.',''),('Найдено: 9',''),('','Выбрать другой город')]:root.append(self.node(text,desc))
        return root
    def test_cold_relaunch_ordinary_launcher_retained_games_new_pid_and_single_stop(self):
        with tempfile.TemporaryDirectory() as t,self.bound():
            r=mock.Mock(evidence=pathlib.Path(t));ui=smoke.UI(r)
            roots={'cold-before':smoke.ET.Element('hierarchy')};roots['cold-before'].extend([self.node('Имя игрока'),self.node(desc='Свайп — просмотр игроков карточками')])
            def read(name):
                root=roots.get(name,self.cold_games());(r.evidence/(name+'.xml')).write_bytes(smoke.ET.tostring(root));return root
            result={'cold-before-pid':b'123','cold-stopped-pid':b'', 'cold-launcher':(smoke.PACKAGE+'/MainActivity\n').encode(),'cold-after-pid':b'456'}
            r.adb.side_effect=lambda name,*a,**k:result.get(name,b'')
            with mock.patch.object(ui,'read',side_effect=read),mock.patch.object(ui,'capture') as capture:
                self.assertEqual(ui.cold_relaunch(),'456');capture.assert_called_once_with('14-cold-games')
            commands={c.args[0]:c.args[1:] for c in r.adb.call_args_list}
            self.assertEqual(commands['cold-stop'],('shell','am','force-stop',smoke.PACKAGE))
            self.assertEqual(commands['cold-launch'],('shell','am','start','-W','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',smoke.PACKAGE+'/MainActivity'))
            self.assertEqual(len([c for c in r.adb.call_args_list if c.args[0]=='cold-stop']),1)
            self.assertFalse(any('input' in c.args for c in r.adb.call_args_list),'no repeated gesture or preference injection')
            self.assertTrue((r.evidence/'14-cold-games.xml').is_file());self.assertEqual(r.write.call_args_list[-1].args[1]['afterPID'],'456')
    def test_cold_relaunch_refuses_wrong_route_live_old_process_or_unproven_new_pid(self):
        for mode in ['wrong-route','still-alive','same-pid']:
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as t:
                r=mock.Mock(evidence=pathlib.Path(t));ui=smoke.UI(r);players=smoke.ET.Element('hierarchy');players.extend([self.node('Имя игрока'),self.node(desc='Свайп — просмотр игроков карточками')])
                results={'cold-before-pid':b'123','cold-stopped-pid':b'123' if mode=='still-alive' else b'','cold-launcher':(smoke.PACKAGE+'/MainActivity\n').encode(),'cold-after-pid':b'123'}
                r.adb.side_effect=lambda name,*a,**k:results.get(name,b'')
                with mock.patch.object(ui,'read',return_value=self.cold_games() if mode=='wrong-route' else players),mock.patch.object(ui,'wait'):
                    with self.assertRaises(smoke.Hold):ui.cold_relaunch()
                calls=[c.args[0] for c in r.adb.call_args_list]
                if mode=='wrong-route':r.adb.assert_not_called()
                if mode=='still-alive':self.assertNotIn('cold-launch',calls)
                self.assertLessEqual(calls.count('cold-stop'),1);self.assertLessEqual(calls.count('cold-launch'),1)
    def test_cold_games_requires_settled_moscow_and_excludes_onboarding_finder(self):
        self.assertTrue(smoke.route(self.cold_games(),'cold-games'))
        for extra in [('Название города',''),('Знакомство, шаг 1 из 3',''),('','Закрыть подсказку'),('','Закрыть свайп и вернуться к игрокам'),('Загружаем игры…','')]:
            root=self.cold_games();root.append(self.node(*extra))
            if extra[0]=='Знакомство, шаг 1 из 3':root.append(self.node('Пропустить'))
            if extra[1]=='Закрыть свайп и вернуться к игрокам':root.append(self.node('Пропустить игрока'))
            self.assertFalse(smoke.route(root,'cold-games'),extra)
        root=self.cold_games();root.remove(root[2]);self.assertFalse(smoke.route(root,'cold-games'))
    def layout_device(self, directory, settings=None, override=None):
        root=pathlib.Path(directory);r=smoke.Runtime(root,root,{})
        r.installed=r.bridge=True
        state=dict(settings=dict(settings or {'font_scale':'1.0','user_rotation':'0','accelerometer_rotation':'1'}),override=override)
        def adb(name,*args,**kwargs):
            if args[:2]==('shell','settings'):
                verb,key=args[2],args[4]
                if verb=='get':return (state['settings'][key] or 'null').encode()
                if name.startswith('layout-restore-'):self.assertGreater(r.deadline,smoke.time.monotonic())
                state['settings'][key]=None if verb=='delete' else args[5];return b''
            if args[:3]==('shell','wm','density'):
                if len(args)==3:return ('Physical density: 440\n'+('' if state['override'] is None else 'Override density: '+str(state['override'])+'\n')).encode()
                state['override']=None if args[3]=='reset' else int(args[3]);return b''
            if args==('shell','pidof',smoke.PACKAGE):return b'123'
            if args==('shell','am','get-current-user'):return b'0'
            if args==('shell','dumpsys','input_method'):return b'mInputShown=false'
            if args==('shell','dumpsys','window','windows'):return b'unknown window selector fixture'
            return b''
        r.adb=mock.Mock(side_effect=adb);return r,state
    def test_layout_failure_restores_absence_and_exact_override_without_replay(self):
        for settings,override in [({'font_scale':None,'user_rotation':None,'accelerometer_rotation':'1'},None),({'font_scale':'1.0','user_rotation':'2','accelerometer_rotation':None},520)]:
            with self.subTest(settings=settings,override=override),tempfile.TemporaryDirectory() as t:
                r,state=self.layout_device(t,settings,override);ui=smoke.UI(r);original=dict(settings=state['settings'].copy(),override=override)
                def compact_failure():
                    r.adb('fixture-font','shell','settings','put','system','font_scale','1.3');r.adb('fixture-density','shell','wm','density','480')
                    r.deadline=0;raise smoke.Hold('actual-style capture failure')
                with mock.patch.object(ui,'portrait_probe'),mock.patch.object(ui,'compact_probe',side_effect=compact_failure),mock.patch.object(ui,'tap') as tap:
                    with self.assertRaisesRegex(smoke.Hold,'capture failure'):ui.layout_checks('123')
                    tap.assert_not_called()
                self.assertEqual(state,original);self.assertEqual(r.deadline,0)
                self.assertIn('capture failure',json.loads((pathlib.Path(t)/'layout-primary-failure.json').read_text())['error'])
                restored=json.loads((pathlib.Path(t)/'layout-restoration.json').read_text());self.assertTrue(restored['exact']);self.assertEqual(restored['errors'],[])
                for key,value in settings.items():
                    call=next(c for c in r.adb.call_args_list if c.args[0]=='layout-restore-'+key)
                    self.assertEqual(call.args[3],'delete' if value is None else 'put')
                density=next(c for c in r.adb.call_args_list if c.args[0]=='layout-restore-density');self.assertEqual(density.args[-1],'reset' if override is None else str(override))
    def test_layout_restore_attempts_every_field_when_one_command_fails(self):
        with tempfile.TemporaryDirectory() as t:
            r,state=self.layout_device(t);ui=smoke.UI(r);baseline=ui.layout_snapshot('before');original=r.adb.side_effect
            def adb(name,*args,**kwargs):
                if name=='layout-restore-font_scale':raise smoke.Hold('one restore failed')
                return original(name,*args,**kwargs)
            r.adb.side_effect=adb
            with self.assertRaisesRegex(smoke.Hold,'restoration failed'):ui.restore_layout(baseline)
            calls=[c.args[0] for c in r.adb.call_args_list]
            self.assertTrue(all('layout-restore-'+key in calls for key in ('font_scale','user_rotation','accelerometer_rotation','density')))
            result=json.loads((pathlib.Path(t)/'layout-restoration.json').read_text());self.assertFalse(result['exact']);self.assertEqual(len(result['errors']),1)
    def test_portrait_requires_owned_focused_window_not_physical_size_or_other_frame(self):
        ui=smoke.UI(mock.Mock());prefix='mCurrentFocus=Window{abc u0 '+smoke.PACKAGE+'/'+smoke.PACKAGE+'.MainActivity}\n'
        frame='  Window #0 Window{abc u0 '+smoke.PACKAGE+'/'+smoke.PACKAGE+'.MainActivity}:\n    mFrame=[0,63][1080,2253]\n'
        self.assertEqual(ui.portrait_window(prefix+frame)['height'],2190)
        self.assertIsNone(ui.portrait_window('Physical size: 1080x2340\nmRotation=0\n'))
        self.assertIsNone(ui.portrait_window(prefix+frame.replace('Window{abc','Window{def')))
        self.assertIsNone(ui.portrait_window(prefix+frame+'    mFrame=[0,0][2340,1080]\n'))
        self.assertIsNone(ui.portrait_window(prefix.replace(smoke.PACKAGE,'other.package')+frame))
    def test_portrait_unknown_is_hold_and_observed_landscape_is_failure(self):
        for mode in ('unknown','portrait','landscape'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as t:
                r,state=self.layout_device(t);ui=smoke.UI(r);original=r.adb.side_effect
                width,height=(2340,1080) if mode=='landscape' else (1080,2340)
                raw='unknown' if mode=='unknown' else 'mCurrentFocus=Window{abc u0 '+smoke.PACKAGE+'/'+smoke.PACKAGE+'.MainActivity}\n  Window #0 Window{abc u0 '+smoke.PACKAGE+'/'+smoke.PACKAGE+'.MainActivity}:\n    Frames: parent=[0,0][1080,2340] frame=[0,0]['+str(width)+','+str(height)+']\n'
                def adb(name,*args,**kwargs):return raw.encode() if name=='portrait-window' else original(name,*args,**kwargs)
                r.adb.side_effect=adb
                (pathlib.Path(t)/'15-portrait-games.png').write_bytes(b'\x89PNG\r\n\x1a\n'+(13).to_bytes(4,'big')+b'IHDR'+width.to_bytes(4,'big')+height.to_bytes(4,'big')+b'fixture')
                with mock.patch.object(ui,'wait'):
                    if mode=='landscape':
                        with self.assertRaisesRegex(smoke.Hold,'not portrait'):ui.portrait_probe()
                    else:ui.portrait_probe()
                result=json.loads((pathlib.Path(t)/'portrait.json').read_text())
                self.assertTrue(result['physicalSizeNotProof'])
                self.assertEqual(result['status'],'HOLD_NOT_TESTED_WINDOW_SELECTOR_UNAVAILABLE' if mode=='unknown' else 'FAIL_WINDOW_GEOMETRY_MISMATCH' if mode=='landscape' else 'CAPTURED_PORTRAIT_GEOMETRY_REVIEW_PENDING')
                self.assertEqual(state['settings']['user_rotation'],'1')
    def compact_root(self, kind):
        # Relevant real F7 public node identities/bounds; altered cases exercise overlap guards.
        root=smoke.ET.Element('hierarchy');root.append(self.node(desc='Основная навигация',bounds='[0,2062][1080,2340]'))
        for name,b in [('Игры','[11,2084][276,2260]'),('Мои игры','[540,2084][805,2260]'),('Сообщения','[805,2084][1069,2260]')]:root.append(self.node(desc=name,bounds=b,clickable='true'))
        if kind=='players':
            root.append(self.node(desc='Свайп — просмотр игроков карточками',bounds='[155,1886][925,2018]',clickable='true'))
            field=self.node('Найти игрока',desc='Имя игрока',bounds='[179,996][995,1128]',clickable='true');field.set('class','android.widget.EditText');root.append(field)
        else:
            root.append(self.node(desc='Показать на карте',bounds='[279,1881][801,2018]',clickable='true'));root.append(self.node(desc='Выбрать другой город',bounds='[44,762][486,987]',clickable='true'))
        return root
    def test_compact_geometry_rejects_obscured_disabled_and_outside_navigation(self):
        ui=smoke.UI(mock.Mock())
        for kind in ('games','players'):self.assertTrue(ui.compact_geometry(self.compact_root(kind),kind)['geometryOnly'])
        for mode in ('dock-overlap','field-overlap','disabled-nav','outside-nav'):
            with self.subTest(mode=mode):
                root=self.compact_root('players')
                if mode=='dock-overlap':root[4].set('bounds','[155,2050][925,2130]')
                if mode=='field-overlap':root[5].set('bounds','[179,1900][995,2050]')
                if mode=='disabled-nav':root[1].set('enabled','false')
                if mode=='outside-nav':root[1].set('bounds','[0,20][200,100]')
                with self.assertRaises(smoke.Hold):ui.compact_geometry(root,'players')
    def test_compact_applies_real_setting_contract_and_records_both_qualified_states(self):
        with tempfile.TemporaryDirectory() as t:
            r,state=self.layout_device(t);ui=smoke.UI(r)
            with mock.patch.object(ui,'wait',side_effect=[self.compact_root('games'),self.compact_root('players')]) as wait,mock.patch.object(ui,'tap') as tap,mock.patch.object(ui,'png_size',return_value=(1080,2340)):
                ui.compact_probe();self.assertEqual(wait.call_args_list,[mock.call('games','16-compact-games'),mock.call('players','17-compact-players')]);tap.assert_called_once_with('games','Игроки','compact-players')
            self.assertEqual(state['override'],480);self.assertEqual(state['settings']['font_scale'],'1.3')
            result=json.loads((pathlib.Path(t)/'compact.json').read_text());self.assertEqual(result['nominalWidthDp'],360);self.assertIn('PENDING',result['visualReview'])
    def test_native_receipt_retains_portrait_hold_separately_from_compact_capture(self):
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t);evidence=root/'evidence';evidence.mkdir()
            for name,data in [('portrait.json',dict(status='HOLD_NOT_TESTED_WINDOW_SELECTOR_UNAVAILABLE')),('compact.json',dict(status='CAPTURED_CONTROL_GEOMETRY_REVIEW_PENDING')),('layout-restoration.json',dict(exact=True,errors=[]))]:(evidence/name).write_text(json.dumps(data))
            smoke.pack(evidence,root/'public.zip','CAPTURED_INDEPENDENT_VISUAL_REVIEW_PENDING',None,True)
            with zipfile.ZipFile(root/'public.zip') as archive:receipt=json.loads(archive.read('receipt.json'))
            self.assertEqual(receipt['cases']['portrait'],'HOLD_NOT_TESTED_WINDOW_SELECTOR_UNAVAILABLE')
            self.assertEqual(receipt['cases']['compact360Font130'],'CAPTURED_CONTROL_GEOMETRY_REVIEW_PENDING')
            self.assertEqual(receipt['cases']['settingsRestore'],'EXACT_RESTORED');self.assertEqual(receipt['cases']['coldRelaunch'],'NOT_REACHED')
            self.assertIn('does not mean all scenarios passed',receipt['caseLimits'])
    def test_private_child_environment_does_not_replace_home(self):
        with tempfile.TemporaryDirectory() as t:
            env=dict(HOME='/original',CODEX_HOME='/original-codex',ANDROID_HOME='/sdk');r=smoke.Runtime(pathlib.Path(t),pathlib.Path(t),env)
            self.assertEqual(env,dict(HOME='/original',CODEX_HOME='/original-codex',ANDROID_HOME='/sdk'));self.assertEqual(r.env['HOME'],'/original');self.assertEqual(r.env['CODEX_HOME'],'/original-codex');self.assertTrue(r.env['ANDROID_PREFS_ROOT'].startswith(t))
    def test_artifact_excludes_apk_and_existing_output(self):
        with tempfile.TemporaryDirectory() as t:
            t=pathlib.Path(t);e=t/'e';e.mkdir();(e/'app.apk').write_bytes(b'no')
            with self.assertRaisesRegex(smoke.Hold,'unexpected evidence'):smoke.pack(e,t/'out.zip','FAILED','test',True)
    def test_workflow_no_dispatch_pinned_head_readonly_bounds(self):
        w=pathlib.Path(__file__).parents[2]/'.github/workflows/android-emulator-smoke.yml';text=w.read_text()
        for required in ['ubuntu-24.04','timeout-minutes: 30','contents: read','github.event.pull_request.head.sha','persist-credentials: false','retention-days: 3','11bd71901bbe5b1630ceea73d27597364c9af683','ea165f8d65b6e75b540449e92b4886f43607fa02']:
            self.assertIn(required,text)
        self.assertNotIn('workflow_dispatch',text);self.assertNotIn('GITHUB_SHA',text);self.assertNotIn('secrets.',text)

if __name__=='__main__':unittest.main()
