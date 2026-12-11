#!/usr/bin/env bash
# One optional public-repository unsigned Simulator smoke; no signing or account access.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
source_check() {
  python3 - "$ROOT" <<'PY_SOURCE'
import hashlib,json,os,pathlib,re,subprocess,sys
# PY_SOURCE_BEGIN
BASE = '32290260b1817b68397935d98e2a4a2636518c1e'
BASE_TREE = '1285991bf1df67b91274680c33cc6d989d61af8f'
ALLOWED = {'.github/workflows/ios-simulator-smoke.yml','scripts/ci/ios-simulator-smoke.sh','scripts/ci/test_ios_simulator_smoke.py','apps/mobile/IOS.md'}
PAYLOAD = {'package.json':'6cc359e6ae89f0c4b67ac8ba600bf71b985277cc2598beb584f946aad7fce1ed','pnpm-lock.yaml':'58d7f4bae15a834bc1d3746f77e914087b046f72a2fd04254ea65adaeeb23160','apps/mobile/package.json':'903ecf8139e05963a784903b188f68da64453f8392fe266a58985946b5ad47ba','apps/mobile/app.json':'5ed3d1c21d98d3af43c430dd0449b46e9003c068783ee4ab1dd72b37891746dc','.github/workflows/ci.yml':'5113da5c3dcdf943290da5a45e12c1571de59b8ff029845be28cc66c539226f0'}
def require(value):
    if not value: raise ValueError('Unadmitted iOS simulator source/event')
def validate_event(event, context):
    repo=event['repository'];pr=event['pull_request'];head=pr['head'];base=pr['base']
    require(context.get('GITHUB_EVENT_NAME')=='pull_request' and context.get('GITHUB_REPOSITORY')=='anpavel84-afk/gobadminton-clean')
    require(event['action'] in ['opened','synchronize','reopened'] and repo['id']==1416250340 and repo['private'] is False)
    require(repo['full_name']=='anpavel84-afk/gobadminton-clean' and repo.get('visibility')=='public')
    require(head['repo']['id']==base['repo']['id']==repo['id'] and head['repo']['full_name']==repo['full_name'] and head['repo']['fork'] is False)
    require(head['ref']=='automation/ios-simulator-522' and base['ref']=='dev' and pr['state']=='open' and pr['draft'] is False)
    require(context.get('GITHUB_HEAD_REF')==head['ref'] and context.get('GITHUB_BASE_REF')==base['ref'])
    require(isinstance(head['sha'],str) and re.fullmatch('[0-9a-f]{40}',head['sha']) is not None)
    return head['sha']
def validate_snapshot(head, expected, base_tree, ancestor, changed, dirty, hashes):
    require(head==expected and re.fullmatch('[0-9a-f]{40}',head) is not None)
    require(base_tree==BASE_TREE and ancestor and set(changed)==ALLOWED and len(changed)==4 and not dirty)
    require(hashes==PAYLOAD)
# PY_SOURCE_END
root=pathlib.Path(sys.argv[1])
event=json.loads(pathlib.Path(os.environ['GITHUB_EVENT_PATH']).read_bytes())
expected=validate_event(event,os.environ)
git=lambda *args:subprocess.check_output(['git','-C',str(root),*args],text=True).strip()
hashes={p:hashlib.sha256((root/p).read_bytes()).hexdigest() for p in PAYLOAD}
validate_snapshot(git('rev-parse','HEAD'),expected,git('rev-parse',BASE+'^{tree}'),subprocess.run(['git','-C',str(root),'merge-base','--is-ancestor',BASE,expected],stdout=subprocess.DEVNULL).returncode==0,git('diff','--name-only',BASE,expected).splitlines(),git('status','--porcelain'),hashes)
print(json.dumps({'head':expected,'tree':git('rev-parse','HEAD^{tree}'),'base':BASE,'baseTree':BASE_TREE,'mobileTree':git('rev-parse','HEAD:apps/mobile'),'payloadSHA256':hashes,'workflowSHA256':hashlib.sha256((root/'.github/workflows/ios-simulator-smoke.yml').read_bytes()).hexdigest(),'scriptSHA256':hashlib.sha256((root/'scripts/ci/ios-simulator-smoke.sh').read_bytes()).hexdigest(),'run':os.environ.get('GITHUB_RUN_ID'),'attempt':os.environ.get('GITHUB_RUN_ATTEMPT'),'job':os.environ.get('GITHUB_JOB')}))
PY_SOURCE
}
if [[ "${1:-}" == --source-check ]]; then source_check; exit; fi
[[ $# == 0 ]]
: "${RUNNER_TEMP:?GitHub runner temporary directory required}"
ARTIFACT="$RUNNER_TEMP/ios-simulator-522-evidence.zip"
[[ ! -e "$ARTIFACT" && ! -L "$ARTIFACT" ]]
TMP_ROOT="$(mktemp -d "$RUNNER_TEMP/ios-simulator-522.XXXXXX")"
EVIDENCE="$TMP_ROOT/evidence"; WORK="$TMP_ROOT/source"; DERIVED="$TMP_ROOT/DerivedData"
mkdir -p "$EVIDENCE" "$WORK"
OWN_SIMULATOR=''
bounded() {
  python3 - "$@" <<'PY_BOUNDED'
import contextlib,os,signal,subprocess,sys
log,seconds,command=sys.argv[1],float(sys.argv[2]),sys.argv[3:]
with contextlib.ExitStack() as stack:
    stream=stack.enter_context(open(log,'ab'))
    # Machine-readable stdout must remain JSON even when Xcode prints diagnostics.
    diagnostics=stack.enter_context(open(log[:-5]+'.stderr.log','ab')) if log.endswith('.json') else subprocess.STDOUT
    process=subprocess.Popen(command,stdout=stream,stderr=diagnostics,start_new_session=True)
    try:code=process.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid,signal.SIGTERM)
        try:process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid,signal.SIGKILL);process.wait()
        (stream if diagnostics==subprocess.STDOUT else diagnostics).write(b'\nOWNED_COMMAND_TIMEOUT_NO_RETRY\n');code=124
raise SystemExit(code if code>=0 else 128-code)
PY_BOUNDED
}
finish() {
  original=$?; trap - EXIT INT TERM; set +e
  cleanup=0
  if [[ "$OWN_SIMULATOR" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
    bounded "$EVIDENCE/cleanup.log" 120 xcrun simctl shutdown "$OWN_SIMULATOR"
    bounded "$EVIDENCE/cleanup.log" 30 xcrun simctl delete "$OWN_SIMULATOR" || cleanup=$?
  fi
  python3 - "$EVIDENCE" "$ARTIFACT" "$original" "$cleanup" <<'PY_PACK'
import hashlib,json,os,pathlib,sys,tempfile,zipfile
evidence=pathlib.Path(sys.argv[1]);output=pathlib.Path(sys.argv[2]);original=int(sys.argv[3]);cleanup=int(sys.argv[4])
allowed={'source.json','policy.log','inventory.log','resources.log','dependencies.log','prebuild.log','pods.log','workspace.json','workspace.stderr.log','xcodebuild.log','Podfile.lock','generated.json','launch.log','process.log','startup-errors.log','startup.png','crash.ips','cleanup.log','simulator.json'}
files=[]
for p in sorted(evidence.iterdir()):
    if p.name not in allowed or not p.is_file() or p.is_symlink(): raise ValueError('Unexpected evidence')
    if p.suffix=='.log':
        raw=p.read_bytes()
        if len(raw)>2*1024*1024:p.write_bytes(b'TRIMMED_TO_FINAL_2MIB\n'+raw[-2*1024*1024:])
    if p.stat().st_size>16*1024*1024: raise ValueError('Evidence file too large')
    files.append({'name':p.name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()})
receipt={'schema':'UNSIGNED_IOS_SIMULATOR_SMOKE_V1','originalExit':original,'ownSimulatorCleanupExit':cleanup,'status':'COMPILE_INSTALL_LAUNCH_CAPTURED_VISUAL_REVIEW_PENDING' if original==cleanup==0 else 'FAILED_RETAINED_NO_RETRY','files':files,'visualReview':'PENDING' if original==cleanup==0 else 'NOT_EVALUATED','claims':'Unsigned Simulator only. Screenshot requires independent visual review; launch exit0 alone is not rendered UI PASS. No physical iPhone/signing/account/auth/APNs/store/OTA claim.'}
(evidence/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
# The fixed upload path is published only after the complete archive passes its cap.
# Own staging is removed on success and every failure; existing output is never replaced.
with tempfile.TemporaryDirectory(prefix=output.name+'.',dir=output.parent) as staging:
    staged=pathlib.Path(staging)/'evidence.zip'
    with zipfile.ZipFile(staged,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for p in sorted(evidence.iterdir()):z.write(p,p.name)
    if staged.stat().st_size>99*1024*1024: raise ValueError('Compressed evidence exceeds safe100MiB upload bound')
    os.link(staged,output)
PY_PACK
  packed=$?
  [[ "$original" != 0 || "$packed" == 0 ]] || original=$packed
  [[ "$original" != 0 || "$cleanup" == 0 ]] || original=$cleanup
  # Only this mktemp-created directory and its generated source/Pods/DerivedData are removed.
  rm -rf -- "$TMP_ROOT"
  exit "$original"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
source_check >"$EVIDENCE/source.json"
python3 -B "$ROOT/scripts/ci/test_ios_simulator_smoke.py" >"$EVIDENCE/policy.log" 2>&1
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]]
export DEVELOPER_DIR=/Applications/Xcode_26.4.1.app/Contents/Developer
export EXPO_NO_TELEMETRY=1 CI=1 COCOAPODS_DISABLE_STATS=true
{
  sw_vers; xcodebuild -version; pod --version
  printf 'ImageVersion=%s\n' "${ImageVersion:-unknown}"
} >"$EVIDENCE/inventory.log" 2>&1
[[ "$(xcodebuild -version | head -n1)" == 'Xcode 26.4.1' ]]
[[ "$(sw_vers -productVersion)" == 26.* ]]
resources() {
  local stage="$1" minimum="$2"
  { printf '%s\n' "$stage"; df -k "$TMP_ROOT"; vm_stat; sysctl hw.memsize hw.ncpu; } >>"$EVIDENCE/resources.log"
  python3 - "$TMP_ROOT" "$minimum" <<'PY_DISK'
import shutil,sys
if shutil.disk_usage(sys.argv[1]).free<int(sys.argv[2])*1024**3:raise SystemExit('Insufficient free disk; no larger-runner fallback')
PY_DISK
}
xcrun simctl list --json >"$EVIDENCE/simulator.json"
RUNTIME="$(python3 - "$EVIDENCE/simulator.json" <<'PY_RUNTIME'
import json,re,sys
j=json.load(open(sys.argv[1]));r=[r for r in j['runtimes'] if r['isAvailable'] and re.fullmatch(r'26\.4(?:\.[0-9]+)?',r['version']) is not None and r['identifier']=='com.apple.CoreSimulator.SimRuntime.iOS-26-4']
assert len(r)==1 and any(x['identifier']=='com.apple.CoreSimulator.SimDeviceType.iPhone-17' for x in j['devicetypes']),'Exact installed iPhone17/iOS26.4 unavailable'
print(r[0]['identifier'])
PY_RUNTIME
)"
resources before-dependencies 10
git -C "$ROOT" archive HEAD | tar -xf - -C "$WORK"
[[ "$(node --version)" == v24.21.0 ]]
bounded "$EVIDENCE/dependencies.log" 480 bash -c 'set -euo pipefail; npm install --global pnpm@10.18.0; [[ "$(pnpm --version)" == 10.18.0 ]]; cd "$1"; pnpm install --frozen-lockfile --filter @gobadminton/mobile...; pnpm --filter @gobadminton/contracts run build' _ "$WORK"
resources before-pods 6
(cd "$WORK/apps/mobile"; bounded "$EVIDENCE/prebuild.log" 180 pnpm exec expo prebuild --platform ios --no-install)
(cd "$WORK/apps/mobile/ios"; bounded "$EVIDENCE/pods.log" 600 pod install)
cp "$WORK/apps/mobile/ios/Podfile.lock" "$EVIDENCE/Podfile.lock"
WORKSPACE="$(python3 - "$WORK/apps/mobile/ios" <<'PY_WORKSPACE'
import pathlib,sys
paths=[p for p in pathlib.Path(sys.argv[1]).glob('*.xcworkspace') if p.is_dir() and not p.is_symlink()]
assert len(paths)==1,'Expected one generated workspace'
print(paths[0])
PY_WORKSPACE
)"
[[ -n "$WORKSPACE" && "$WORKSPACE" != *$'\n'* ]]
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
[[ "$SCHEME" =~ ^[A-Za-z0-9_]+$ ]]
bounded "$EVIDENCE/workspace.json" 60 xcodebuild -list -json -workspace "$WORKSPACE"
python3 - "$EVIDENCE/workspace.json" "$SCHEME" <<'PY_SCHEME'
import json,sys
if sys.argv[2] not in json.load(open(sys.argv[1]))['workspace']['schemes']:raise SystemExit('Generated app scheme unavailable')
PY_SCHEME
resources before-compile 6
bounded "$EVIDENCE/xcodebuild.log" 2400 xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS=arm64 ONLY_ACTIVE_ARCH=YES -derivedDataPath "$DERIVED" -jobs 2 CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= DEVELOPMENT_TEAM= build
APP="$(python3 - "$DERIVED/Build/Products/Release-iphonesimulator" <<'PY_APP'
import pathlib,sys
paths=[p for p in pathlib.Path(sys.argv[1]).glob('*.app') if p.is_dir() and not p.is_symlink()]
assert len(paths)==1,'Expected one built app'
print(paths[0])
PY_APP
)"
[[ -n "$APP" && "$APP" != *$'\n'* ]]
BUNDLE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Info.plist")
EXECUTABLE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Info.plist")
[[ "$BUNDLE" == ru.gobadminton.mobile.dev && "$EXECUTABLE" =~ ^[A-Za-z0-9_]+$ ]]
python3 - "$APP" "$EXECUTABLE" "$BUNDLE" "$EVIDENCE/generated.json" <<'PY_GENERATED'
import hashlib,json,pathlib,subprocess,sys
app=pathlib.Path(sys.argv[1])
built_archs=subprocess.check_output(['xcrun','lipo','-archs',str(app/sys.argv[2])],text=True,timeout=30).split()
assert built_archs==['arm64'],'Built executable must contain exactly arm64'
pathlib.Path(sys.argv[4]).write_text(json.dumps({'bundleIdentifier':sys.argv[3],'executableSHA256':hashlib.sha256((app/sys.argv[2]).read_bytes()).hexdigest(),'InfoPlistSHA256':hashlib.sha256((app/'Info.plist').read_bytes()).hexdigest(),'platform':'iphonesimulator','configuration':'Release','arch':built_archs[0],'signed':False},indent=2)+'\n')
PY_GENERATED
OWN_SIMULATOR="$(xcrun simctl create "GoBadminton-522-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$RUNTIME")"
[[ "$OWN_SIMULATOR" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]
bounded "$EVIDENCE/launch.log" 30 xcrun simctl boot "$OWN_SIMULATOR"
bounded "$EVIDENCE/launch.log" 600 xcrun simctl bootstatus "$OWN_SIMULATOR" -b
bounded "$EVIDENCE/launch.log" 120 xcrun simctl install "$OWN_SIMULATOR" "$APP"
LAUNCH_TIME="$(date +%s)"
bounded "$EVIDENCE/launch.log" 30 xcrun simctl launch "$OWN_SIMULATOR" "$BUNDLE"
PID="$(sed -nE 's/^ru\.gobadminton\.mobile\.dev: ([0-9]+)$/\1/p' "$EVIDENCE/launch.log")"
[[ "$PID" =~ ^[0-9]+$ ]]
sleep 12
ps -p "$PID" -o pid=,comm=,args= >"$EVIDENCE/process.log"
grep -F "$EXECUTABLE" "$EVIDENCE/process.log" >/dev/null
bounded "$EVIDENCE/launch.log" 120 xcrun simctl io "$OWN_SIMULATOR" screenshot "$EVIDENCE/startup.png"
bounded "$EVIDENCE/startup-errors.log" 30 xcrun simctl spawn "$OWN_SIMULATOR" log show --style compact --last 1m --predicate "process == '$EXECUTABLE' AND (messageType == error OR messageType == fault)"
python3 - "$EXECUTABLE" "$LAUNCH_TIME" "$EVIDENCE" <<'PY_CRASH'
import pathlib,sys
name,start,evidence=sys.argv[1],int(sys.argv[2]),pathlib.Path(sys.argv[3])
reports=pathlib.Path.home()/'Library/Logs/DiagnosticReports'
crashes=[p for p in reports.glob(name+'*.ips') if p.is_file() and not p.is_symlink() and p.stat().st_mtime>=start] if reports.is_dir() else []
if crashes:
    latest=max(crashes,key=lambda p:p.stat().st_mtime)
    (evidence/'crash.ips').write_bytes(latest.read_bytes()[:2*1024*1024])
    raise SystemExit('Owned app startup crash; preserve evidence, no retry')
png=(evidence/'startup.png').read_bytes()
assert png.startswith(b'\x89PNG\r\n\x1a\n') and len(png)>1024,'Missing actual startup screenshot'
PY_CRASH
