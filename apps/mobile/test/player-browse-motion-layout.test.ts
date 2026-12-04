import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The native footer owns its intrinsic height. A conditional status in this
// flow makes the card jump exactly when the RIGHT command becomes pending.
test('RIGHT pending status does not add a footer row or a second live region', () => {
  const source = readFileSync(new URL('../src/components/player-browse.tsx', import.meta.url).pathname, 'utf8');
  const footer = source.slice(source.indexOf('{/* Fixed pager and action slots'), source.indexOf('</ScrollView>', source.indexOf('{/* Fixed pager and action slots')));
  assert.ok(footer.length > 0);
  const cardEnd = source.indexOf('</Animated.View>');
  const liveStatus = source.indexOf('{(requestStatus || actionNotice) &&');
  const footerStart = source.indexOf('{/* Fixed pager and action slots');
  assert.ok(cardEnd < liveStatus && liveStatus < footerStart, 'pending status must stay fixed when the card moves');
  assert.doesNotMatch(footer, /requestStatus\s*\|\|\s*actionNotice/);
  assert.match(source, /accessibilityLiveRegion="polite"[^>]*>\{state\.command \? requestStatus : actionNotice \?\? requestStatus\}/);
  assert.doesNotMatch(source, /holding && state\.command && <View/);
  assert.match(footer, /title=\{holding \|\| state\.command\?\.packet\.kind==='send' \? 'Давай сыграем' : requestTitle\}/);
  assert.match(footer, /!holding && view\?\.capabilities\.canWithdraw/);
});

test('next card keeps the same request button title and geometry while availability loads', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../src/components/player-browse.tsx', import.meta.url).pathname, 'utf8');
  const expression = source.match(/const requestTitle=([^;]+);/)?.[1];
  const footer = source.slice(source.indexOf('{/* Fixed pager and action slots'));
  const title = footer.match(/<PrimaryButton title=\{([^\n]+)\}/)?.[1];
  const disabled = footer.match(/disabled=\{(blocked \|\| !!state\.command[^\n]+)\} onPress=\{\(\)=>action\('request'\)\}/)?.[1];
  assert.ok(expression && title && disabled);
  const evaluate = runInNewContext(`(state,self,view,holding,blocked) => {const requestTitle=${expression}; return {title:${title},disabled:${disabled}};}`);
  const actor = { actorId: 'synthetic' };
  const checking = evaluate({ actor, reading: true, command: null }, {}, undefined, false, false);
  const ready = evaluate({ actor, reading: false, command: null }, {}, { capabilities: { canSend: true } }, false, false);
  assert.equal(checking.title, 'Давай сыграем');
  assert.equal(checking.title, ready.title);
  assert.equal(checking.disabled, true);
  assert.equal(ready.disabled, false);
  assert.match(source, /if\(snapshot\.reading\)return 'Проверяем доступность предложения…'/);
  assert.match(source, /accessibilityLiveRegion="polite"[^>]*>\{state\.command \? requestStatus : actionNotice \?\? requestStatus\}/);
});

test('checking and outgoing reserve accessible-action geometry before availability resolves', () => {
  const source = readFileSync(new URL('../src/components/player-browse.tsx', import.meta.url).pathname, 'utf8');
  const footer = source.slice(source.indexOf('{/* Fixed pager and action slots'), source.indexOf('</ScrollView>', source.indexOf('{/* Fixed pager and action slots')));
  // The hidden natural-size examples keep the row geometry independent of server read timing.
  assert.match(footer, /accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"[\s\S]*?<PrimaryButton title="Предложение отправлено"/);
  assert.match(footer, /accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"[\s\S]*?<TextButton light title="Отозвать предложение"/);
  assert.match(footer, /!holding && view\?\.capabilities\.canWithdraw && <View[^\n]*><TextButton light title="Отозвать предложение" onPress=\{\(\)=>action\('withdraw'\)\}/);
});

test('rendered footer keeps reading→outgoing slots and action availability stable at compact widths and larger text', async () => {
  const { runInNewContext } = await import('node:vm');
  const ts = await import('typescript');
  const source = readFileSync(new URL('../src/components/player-browse.tsx', import.meta.url).pathname, 'utf8');
  const begin = source.indexOf('<ScrollView style={{flexGrow:0,maxHeight:', source.indexOf('{/* Fixed pager and action slots'));
  const jsx = source.slice(begin, source.indexOf('</ScrollView>', begin) + '</ScrollView>'.length);
  assert.ok(jsx.startsWith('<ScrollView'));
  const compiled = ts.transpileModule(`function renderFooter(state,view,requestTitle) { return (${jsx}); }`, {compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2020}}).outputText;
  type Node = {type:string;props:Record<string,unknown>;children:Node[]};
  const createElement=(type:string,props:Record<string,unknown>|null,...children:Node[]):Node=>({type,props:props??{},children:children.flat().filter(Boolean)});
  const noop=()=>{};
  const context={React:{createElement,Fragment:'Fragment'},ScrollView:'ScrollView',View:'View',Pressable:'Pressable',Label:'Label',TextButton:'TextButton',PrimaryButton:'PrimaryButton',colors:{card:'#fff'},info:null,infoLast:1,blocked:false,current:()=>true,openInfo:noop,vertical:noop,skipped:[],undo:noop,holding:false,self:{publicPlayerId:'self'},action:noop,detail:{id:'',status:'idle'},card:'peer',onDetail:noop,onProfileRetry:noop,status:'ready',onRetry:noop,owner:{refresh:noop,reconcile:noop}};
  const render=runInNewContext(`${compiled}; renderFooter`,context) as (state:unknown,view:unknown,title:string)=>Node;
  const find=(node:Node,predicate:(n:Node)=>boolean):Node[]=>[...(predicate(node)?[node]:[]),...node.children.flatMap(n=>typeof n==='object'&&n!==null?find(n,predicate):[])];
  const reading=render({actor:{},reading:true,command:null,notice:null},undefined,'Давай сыграем');
  const outgoing=render({actor:{},reading:false,command:null,notice:null},{relationship:'outgoing',capabilities:{canSend:false,canWithdraw:true}},'Предложение отправлено');
  const eligible=render({actor:{},reading:false,command:null,notice:null},{relationship:'none',capabilities:{canSend:true,canWithdraw:false}},'Давай сыграем');
  const mutual=render({actor:{},reading:false,command:null,notice:null},{relationship:'mutual',capabilities:{canSend:false,canWithdraw:true}},'Вы оба хотите сыграть');
  for(const tree of [reading,outgoing,eligible,mutual]){
    const hidden=find(tree,n=>n.type==='View'&&n.props.accessibilityElementsHidden===true);
    assert.equal(hidden.length,2);assert.ok(hidden.every(n=>n.props.importantForAccessibility==='no-hide-descendants'&&n.props.pointerEvents==='none'));
    assert.deepEqual(hidden.flatMap(n=>find(n,x=>x.type==='PrimaryButton'||x.type==='TextButton').map(x=>x.props.title)),['Предложение отправлено','Отозвать предложение']);
    assert.equal((tree.props.style as {maxHeight:string}).maxHeight,'45%');
    const requestRow=find(tree,n=>n.type==='View'&&(n.props.style as {flexDirection?:string}|undefined)?.flexDirection==='row' && n.children.some(c=>c?.props?.accessibilityElementsHidden===true && find(c,x=>x.type==='PrimaryButton').length>0))[0];
    assert.ok(requestRow);assert.equal(requestRow.children.length,2);
    const ghost=requestRow.children[0]!, actual=requestRow.children[1]!;
    assert.equal((ghost.props.style as {width:string}).width,'100%');
    const actualStyle=actual.props.style as {width:string;marginLeft:string;justifyContent:string};
    assert.equal(actualStyle.width,'100%');assert.equal(actualStyle.marginLeft,'-100%');assert.equal(actualStyle.justifyContent,'center');
    assert.equal(find(actual,n=>n.type==='PrimaryButton').length,1);
  }
  const visibleWithdraw=(tree:Node)=>find(tree,n=>n.type==='TextButton'&&n.props.title==='Отозвать предложение').length-1;
  assert.equal(visibleWithdraw(reading),0);assert.equal(visibleWithdraw(outgoing),1);assert.equal(visibleWithdraw(eligible),0);assert.equal(visibleWithdraw(mutual),1);
  // Deterministic wrap model compares the two actual labels at the same width/scale;
  // real Yoga/font rendering remains a device validation, not asserted here.
  const lines=(label:string,width:number,scale:number)=>label.split(' ').reduce((rows:string[],word:string)=>{const last=rows[rows.length-1]??'';if(!last||(`${last} ${word}`).length*8*scale>width)rows.push(word);else rows[rows.length-1]=`${last} ${word}`;return rows;},[]).length;
  for(const width of [64,96,160])for(const scale of [1,1.5,2])assert.ok(lines('Предложение отправлено',width,scale)>=lines('Давай сыграем',width,scale));
});
