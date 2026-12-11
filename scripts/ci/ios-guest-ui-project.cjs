// Add one temporary UI-testing target to the owned generated project. No app injection.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const IDS = Object.fromEntries(['target','source','product','buildfile','sources','frameworks','resources','configs','debug','release','dependency','proxy'].map((k,i)=>[k,'F522'+String(i+1).padStart(20,'0')]));
const unquote = v => String(v).replace(/^"|"$/g,'');
const q = v => JSON.stringify(String(v));
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function requireThat(ok,message) { if (!ok) throw new Error(message); }
function assemble(project, identity) {
  const o=project.hash.project.objects;
  const entries=Object.entries(o.PBXNativeTarget).filter(([id,t])=>!id.endsWith('_comment') && unquote(t.productType)==='com.apple.product-type.application');
  requireThat(entries.length===1,'Expected one generated application target');
  const [appID,app]=entries[0]; const appName=unquote(app.name); const appSnapshot=JSON.stringify(app);
  requireThat(/^[A-Za-z0-9_]+$/.test(appName) && identity.bundleIdentifier==='ru.gobadminton.mobile.dev','Generated application identity');
  requireThat(/^\d+(?:\.\d+){0,2}$/.test(identity.nativeVersion) && /^\d+(?:\.\d+){0,2}$/.test(identity.nativeBuild),'Actual compiled native version/build required');
  const first=project.getFirstProject();const rootID=first.uuid;const root=o.PBXProject[rootID];
  const configs=o.XCConfigurationList[app.buildConfigurationList].buildConfigurations.map(ref=>o.XCBuildConfiguration[ref.value]);
  const deployments=new Set(configs.map(c=>unquote(c.buildSettings.IPHONEOS_DEPLOYMENT_TARGET)));
  requireThat(deployments.size===1 && /^\d+\.\d+$/.test([...deployments][0]),'One actual application deployment target');
  const before=Object.fromEntries(Object.entries(o).map(([section,records])=>[section,new Set(Object.keys(records))]));
  for(const id of Object.values(IDS)) requireThat(!Object.values(o).some(records=>Object.hasOwn(records,id)),'UI target ID collision');
  function add(section,id,value,comment) { o[section] ||= {};o[section][id]=value;o[section][id+'_comment']=comment; }
  add('PBXFileReference',IDS.source,{isa:'PBXFileReference',lastKnownFileType:'sourcecode.swift',path:q('GuestRoute.swift'),sourceTree:q('<group>')},'GuestRoute.swift');
  add('PBXFileReference',IDS.product,{isa:'PBXFileReference',explicitFileType:'wrapper.cfbundle',includeInIndex:0,path:q('GuestUITests.xctest'),sourceTree:'BUILT_PRODUCTS_DIR'},'GuestUITests.xctest');
  add('PBXBuildFile',IDS.buildfile,{isa:'PBXBuildFile',fileRef:IDS.source,fileRef_comment:'GuestRoute.swift'},'GuestRoute.swift in Sources');
  add('PBXSourcesBuildPhase',IDS.sources,{isa:'PBXSourcesBuildPhase',buildActionMask:2147483647,files:[{value:IDS.buildfile,comment:'GuestRoute.swift in Sources'}],runOnlyForDeploymentPostprocessing:0},'Sources');
  for(const [section,id] of [['PBXFrameworksBuildPhase',IDS.frameworks],['PBXResourcesBuildPhase',IDS.resources]]) add(section,id,{isa:section,buildActionMask:2147483647,files:[],runOnlyForDeploymentPostprocessing:0},section==='PBXFrameworksBuildPhase'?'Frameworks':'Resources');
  for(const [id,name] of [[IDS.debug,'Debug'],[IDS.release,'Release']]) add('XCBuildConfiguration',id,{isa:'XCBuildConfiguration',buildSettings:{CLANG_ENABLE_MODULES:'YES',ENABLE_TESTABILITY:'YES',ENABLE_TESTING_SEARCH_PATHS:'YES',GENERATE_INFOPLIST_FILE:'YES',IPHONEOS_DEPLOYMENT_TARGET:[...deployments][0],PRODUCT_BUNDLE_IDENTIFIER:'ru.gobadminton.mobile.dev.guestuitests',PRODUCT_NAME:q('$(TARGET_NAME)'),SDKROOT:'iphonesimulator',SUPPORTED_PLATFORMS:'iphonesimulator',SWIFT_VERSION:'5.0',TARGETED_DEVICE_FAMILY:q('1,2'),TEST_TARGET_NAME:q(appName)},name},name);
  add('XCConfigurationList',IDS.configs,{isa:'XCConfigurationList',buildConfigurations:[{value:IDS.debug,comment:'Debug'},{value:IDS.release,comment:'Release'}],defaultConfigurationIsVisible:0,defaultConfigurationName:'Release'},'Build configuration list for GuestUITests');
  add('PBXContainerItemProxy',IDS.proxy,{isa:'PBXContainerItemProxy',containerPortal:rootID,containerPortal_comment:'Project object',proxyType:1,remoteGlobalIDString:appID,remoteInfo:q(appName)},'PBXContainerItemProxy');
  add('PBXTargetDependency',IDS.dependency,{isa:'PBXTargetDependency',target:appID,target_comment:appName,targetProxy:IDS.proxy,targetProxy_comment:'PBXContainerItemProxy'},'PBXTargetDependency');
  add('PBXNativeTarget',IDS.target,{isa:'PBXNativeTarget',buildConfigurationList:IDS.configs,buildConfigurationList_comment:'Build configuration list for GuestUITests',buildPhases:[{value:IDS.sources,comment:'Sources'},{value:IDS.frameworks,comment:'Frameworks'},{value:IDS.resources,comment:'Resources'}],buildRules:[],dependencies:[{value:IDS.dependency,comment:'PBXTargetDependency'}],name:'GuestUITests',productName:'GuestUITests',productReference:IDS.product,productReference_comment:'GuestUITests.xctest',productType:q('com.apple.product-type.bundle.ui-testing')},'GuestUITests');
  o.PBXGroup[root.mainGroup].children.push({value:IDS.source,comment:'GuestRoute.swift'});
  o.PBXGroup[root.productRefGroup].children.push({value:IDS.product,comment:'GuestUITests.xctest'});
  root.targets.push({value:IDS.target,comment:'GuestUITests'});
  root.attributes ||= {};root.attributes.TargetAttributes ||= {};root.attributes.TargetAttributes[IDS.target]={TestTargetID:appID};
  requireThat(JSON.stringify(app)===appSnapshot,'Application target mutated');
  const additions=Object.entries(o).flatMap(([s,records])=>Object.keys(records).filter(id=>!id.endsWith('_comment') && !before[s]?.has(id)).map(id=>s+':'+id));
  requireThat(additions.length===12 && Object.values(IDS).every(id=>additions.some(v=>v.endsWith(':'+id))),'Exactly twelve UI objects required');
  requireThat(!app.dependencies.some(ref=>ref.value===IDS.dependency),'Reverse application dependency');
  const pbx=project.writeSync();
  requireThat(!/\b(?:TEST_HOST|BUNDLE_LOADER)\s*=/.test(pbx),'No injected test host/loader');
  return {pbx,appID,appName,uiID:IDS.target,additions,appSnapshot,expectedVersion:identity.nativeVersion,expectedBuild:identity.nativeBuild,deployment:[...deployments][0]};
}
function escapeXML(v) { return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c])); }
function scheme(record,projectName) {
  requireThat(/^[A-Za-z0-9_]+\.xcodeproj$/.test(projectName),'Generated project name');
  const ref=(id,name,product)=>`<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="${id}" BuildableName="${escapeXML(product)}" BlueprintName="${escapeXML(name)}" ReferencedContainer="container:${escapeXML(projectName)}"/>`;
  const app=ref(record.appID,record.appName,record.appName+'.app');const test=ref(record.uiID,'GuestUITests','GuestUITests.xctest');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2640" version="1.3">
<BuildAction parallelizeBuildables="NO" buildImplicitDependencies="YES"><BuildActionEntries>
<BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="NO" buildForArchiving="NO" buildForAnalyzing="NO">${app}</BuildActionEntry>
<BuildActionEntry buildForTesting="YES" buildForRunning="NO" buildForProfiling="NO" buildForArchiving="NO" buildForAnalyzing="NO">${test}</BuildActionEntry>
</BuildActionEntries></BuildAction>
<TestAction buildConfiguration="Release" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="NO"><Testables><TestableReference skipped="NO">${test}</TestableReference></Testables><MacroExpansion>${app}</MacroExpansion><EnvironmentVariables>
<EnvironmentVariable key="EXPECTED_NATIVE_VERSION" value="${escapeXML(record.expectedVersion)}" isEnabled="YES"/>
<EnvironmentVariable key="EXPECTED_NATIVE_BUILD" value="${escapeXML(record.expectedBuild)}" isEnabled="YES"/>
</EnvironmentVariables></TestAction>
<LaunchAction buildConfiguration="Release" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB"><BuildableProductRunnable runnableDebuggingMode="0">${app}</BuildableProductRunnable></LaunchAction>
<AnalyzeAction buildConfiguration="Release"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="NO"/>
</Scheme>\n`;
}
function main(args) {
  requireThat(args.length===3,'Owned source, generated identity and evidence path required');
  const work=fs.realpathSync(args[0]);const temporary=fs.realpathSync(process.env.RUNNER_TEMP || '/missing');
  requireThat(path.dirname(path.dirname(work))===temporary && path.basename(work)==='source' && /^ios-simulator-522\.[A-Za-z0-9]+$/.test(path.basename(path.dirname(work))),'Only own generated worktree admitted');
  const evidence=path.join(path.dirname(work),'evidence');const output=path.resolve(args[2]);
  requireThat(path.dirname(output)===evidence && !fs.existsSync(output),'Only new own evidence output');
  requireThat(path.resolve(args[1])===path.join(evidence,'generated.json'),'Actual generated identity path');
  const identity=JSON.parse(fs.readFileSync(args[1],'utf8'));
  const mobile=path.join(work,'apps/mobile');const ios=fs.realpathSync(path.join(mobile,'ios'));
  requireThat(ios===path.join(mobile,'ios'),'Generated iOS symlink refused');
  const projects=fs.readdirSync(ios).filter(n=>/^[A-Za-z0-9_]+\.xcodeproj$/.test(n));requireThat(projects.length===1,'One generated project');
  const projectPath=path.join(ios,projects[0]);const pbxPath=path.join(projectPath,'project.pbxproj');
  const expo=path.dirname(require.resolve('expo/package.json',{paths:[mobile]}));
  const plugin=require.resolve('@expo/config-plugins/build/ios/utils/Xcodeproj.js',{paths:[expo]});const xcodePath=require.resolve('xcode',{paths:[path.dirname(plugin)]});
  requireThat(require(require.resolve('xcode/package.json',{paths:[path.dirname(plugin)]})).version==='4.0.0','Pinned installed parser');
  const xcode=require(xcodePath);const parser=require(path.join(path.dirname(xcodePath),'lib/parser/pbxproj'));
  const project=xcode.project(pbxPath);project.parseSync();const before=fs.readFileSync(pbxPath);const record=assemble(project,identity);const parsed=parser.parse(record.pbx);
  requireThat(JSON.stringify(parsed.project.objects.PBXNativeTarget[record.appID])===record.appSnapshot,'Serialized application target mutated');
  const swift=path.join(ios,'GuestRoute.swift');const shared=path.join(projectPath,'xcshareddata/xcschemes');const schemePath=path.join(shared,'GuestUI.xcscheme');
  requireThat(!fs.existsSync(swift) && !fs.existsSync(schemePath),'No guest target overwrite/retry');
  const swiftBytes=fs.readFileSync(path.join(__dirname,'ios-guest-route-ui-test.swift'));const schemeBytes=scheme(record,projects[0]);
  fs.mkdirSync(shared,{recursive:true});fs.writeFileSync(swift,swiftBytes,{flag:'wx'});fs.writeFileSync(schemePath,schemeBytes,{flag:'wx'});fs.writeFileSync(pbxPath,record.pbx);
  fs.writeFileSync(output,JSON.stringify({schema:'OWN_GENERATED_IOS_GUEST_UI_TARGET_V1',appTarget:record.appID,uiTarget:record.uiID,appName:record.appName,addedObjects:record.additions,originalPBXSHA256:digest(before),generatedPBXSHA256:digest(record.pbx),swiftSHA256:digest(swiftBytes),schemeSHA256:digest(schemeBytes),expectedNativeVersion:record.expectedVersion,expectedNativeBuild:record.expectedBuild,deploymentTarget:record.deployment,nativeBuildOrRun:'NOT_PROVEN_BY_PROJECT_GENERATION'},null,2)+'\n',{flag:'wx'});
}
module.exports={IDS,assemble,scheme};
if(require.main===module) { try { main(process.argv.slice(2)); } catch(error) { console.error(error.message);process.exitCode=1; } }
