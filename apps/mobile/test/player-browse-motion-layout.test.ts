import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { URL } from 'node:url';

type Element = {type:string;props:Record<string,unknown>;children:Element[]};
const createElement=(type:string,props:Record<string,unknown>|null,...children:Element[]):Element=>({type,props:props??{},children:children.flat().filter(Boolean)});
const find=(node:Element,predicate:(n:Element)=>boolean):Element[]=>[...(predicate(node)?[node]:[]),...node.children.flatMap(n=>typeof n==='object'&&n!==null?find(n,predicate):[])];
const source=()=>readFileSync(new URL('../src/components/player-browse.tsx',import.meta.url),'utf8');

test('status occupies measured natural footer geometry with hidden, inaccessible samples',async()=>{
  const ts=await import('typescript'),s=source();
  const code=s.slice(s.indexOf('function BrowseStatusSlot('),s.indexOf('// Exact existing canonical/ce252.svg'));
  const js=ts.transpileModule(code,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2020}}).outputText;
  let heights:number[]=[];
  const ctx={React:{createElement},View:'View',Label:'Label',colors:{card:'#fff'},useState:()=>[heights,(f:(old:number[])=>number[])=>{heights=f(heights);} ]};
  const render=runInNewContext(`${js}; BrowseStatusSlot`,ctx) as (props:{text:string|null})=>Element;
  const initial=render({text:'Проверяем доступность предложения…'});
  const samples=find(initial,n=>n.type==='View'&&n.props.accessibilityElementsHidden===true);
  assert.equal(samples.length,3);assert.ok(samples.every(n=>n.props.pointerEvents==='none'&&n.props.importantForAccessibility==='no-hide-descendants'));
  samples.forEach((n,i)=>(n.props.onLayout as (event:unknown)=>void)({nativeEvent:{layout:{height:[36,18,24][i]}}}));
  for(const text of ['Проверяем доступность предложения…','Предложение уже отправлено.','Вы оба хотите сыграть.',null]) {
    const tree=render({text});assert.equal((tree.props.style as {minHeight:number}).minHeight,36);
    assert.equal(find(tree,n=>n.type==='Label'&&n.props.accessibilityLiveRegion==='polite').length,text?1:0);
  }
  assert.doesNotMatch(s, /position:'absolute',top:64,left:16,right:16/);
});

test('actual footer keeps compact request and withdrawal variants accessible at natural size',async()=>{
  const ts=await import('typescript'),s=source();const begin=s.indexOf('<ScrollView style={{flexGrow:0,maxHeight:',s.indexOf('{/* Fixed pager and action slots'));
  const jsx=s.slice(begin,s.indexOf('</ScrollView>',begin)+'</ScrollView>'.length);assert.ok(jsx.startsWith('<ScrollView'));
  const js=ts.transpileModule(`function renderFooter(state,view,requestTitle,requestStatus,actionNotice) { return (${jsx}); }`,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2020}}).outputText;
  const noop=()=>{};const ctx={React:{createElement,Fragment:'Fragment'},ScrollView:'ScrollView',View:'View',Pressable:'Pressable',Label:'Label',TextButton:'TextButton',PrimaryButton:'PrimaryButton',BrowseStatusSlot:'Status',colors:{card:'#fff'},info:null as number|null,infoLast:3,blocked:false,current:()=>true,openInfo:noop,vertical:noop,skipped:[],undo:noop,holding:false,self:{publicPlayerId:'self'},action:noop,confirmWithdraw:noop,detail:{id:'',status:'idle'},card:'peer',onDetail:noop,onProfileRetry:noop,status:'ready',onRetry:noop,owner:{refresh:noop,reconcile:noop}};
  const render=runInNewContext(`${js}; renderFooter`,ctx) as (state:object,view:unknown,title:string,status:string|null,notice:string|null)=>Element;
  const state={actor:{},reading:false,command:null,notice:null};
  const views=[{relationship:'none',capabilities:{canSend:true,canWithdraw:false}},{relationship:'outgoing',capabilities:{canSend:false,canWithdraw:true}},{relationship:'mutual',capabilities:{canSend:false,canWithdraw:false}}];
  const trees=views.map(v=>render(state,v,'Давай сыграем',null,null));
  for(const tree of trees){assert.equal((tree.props.style as {maxHeight:string}).maxHeight,'45%');const hidden=find(tree,n=>n.type==='View'&&n.props.accessibilityElementsHidden===true);assert.equal(hidden.length,2);assert.ok(hidden.every(n=>n.props.pointerEvents==='none'&&n.props.importantForAccessibility==='no-hide-descendants'));assert.equal(find(tree,n=>n.type==='Status').length,1);}
  const visible=(tree:Element,type:string,title:string)=>find(tree,n=>n.type===type&&n.props.title===title).length-1;
  assert.equal(visible(trees[0]!,'PrimaryButton','Давай сыграем'),1);
  assert.equal(visible(trees[1]!,'TextButton','Отозвать'),1);
  assert.equal(visible(trees[2]!,'TextButton','Отозвать'),0);
  const checking=render({...state,reading:true},undefined,'Давай сыграем','Проверяем доступность предложения…',null);
  assert.equal(find(checking,n=>n.type==='PrimaryButton'&&n.props.disabled===true).length,2);
  for(const page of [1,2]){ctx.info=page;const pending=render(state,views[1],'Предложение отправлено','Предложение уже отправлено.',null);assert.equal(find(pending,n=>n.type==='Status').length,1);assert.equal(visible(pending,'TextButton','Отозвать'),1);}
  assert.doesNotMatch(jsx,/Предложение отправлено|Отозвать предложение|numberOfLines|maxFontSizeMultiplier/);
});
