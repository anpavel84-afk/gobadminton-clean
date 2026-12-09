import type { JsxElement, Node as TsNode } from 'typescript';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { URL } from 'node:url';

test('Games actual city/date selector layout adapts to measured width and font scale without changing actions', async()=>{
  const ts=await import('typescript');
  const source=readFileSync(new URL('../app/games/index.tsx',import.meta.url),'utf8');
  const tree=ts.createSourceFile('games.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const cityButtons: JsxElement[]=[];
  const visit=(node: TsNode)=>{
    if(ts.isJsxElement(node) && node.openingElement.tagName.getText(tree)==='Pressable' &&
      node.openingElement.attributes.properties.some(attribute=>ts.isJsxAttribute(attribute) &&
        attribute.name.getText(tree)==='accessibilityLabel' && attribute.initializer &&
        ts.isStringLiteral(attribute.initializer) && attribute.initializer.text==='Выбрать другой город')) cityButtons.push(node);
    ts.forEachChild(node,visit);
  };
  visit(tree);
  assert.equal(cityButtons.length,1);
  let selectors: TsNode | undefined=cityButtons[0]!.parent;
  while(selectors && !(ts.isJsxElement(selectors) && selectors.openingElement.tagName.getText(tree)==='View')) selectors=selectors.parent;
  assert.ok(selectors && ts.isJsxElement(selectors));
  const jsx=selectors.getText(tree);
  const decision=source.match(/const stackedSelectors = ([^;]+);/)?.[1] ?? 'false';
  const compiled=ts.transpileModule(`function render(selectorWidth,width,fontScale,city,sheet,dayLabel) { const stackedSelectors=${decision}; return (${jsx}); }`,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2020}}).outputText;
  type Node={type:string;props:Record<string,unknown>;children:Node[]};
  const createElement=(type:string,props:Record<string,unknown>|null,...children:Node[]):Node=>({type,props:props??{},children:children.flat().filter(Boolean)});
  let selectedSheet:string|null=null,measure=0;const cityCalls:string[]=[];
  const router={setParams:()=>{cityCalls.push('clear');},push:(path:string)=>{cityCalls.push(path);}};
  const selectCitySource=source.match(/const selectCity = \(\) => \{([^\n]+)\};/)?.[1];assert.ok(selectCitySource);
  const selectCity=runInNewContext(`(router)=>()=>{${selectCitySource}}`)(router) as ()=>void;
  const context={React:{createElement},View:'View',Pressable:'Pressable',Label:'Label',DiscoveryIcon:'Icon',feed:{selectors:{flexDirection:'row',gap:8},selector:{minHeight:82,flex:1,minWidth:0},hint:{},value:{}},dayTrigger:{current:null},hydrated:true,cities:{state:{status:'ready'}},preferences:{cityId:'city'},cityFieldLabel:()=> 'Длинное название города',selectCity,setSheet:(v:string)=>{selectedSheet=v;},setSelectorWidth:(v:number)=>{measure=v;}};
  const render=runInNewContext(`${compiled};render`,context) as (measured:number,width:number,scale:number,city:object|null,sheet:string|null,day:string)=>Node;
  const flatten=(style:unknown)=>Object.assign({},...(Array.isArray(style)?style.filter(Boolean):[style])) as Record<string,unknown>;
  const row=render(288,320,.8,{},null,'Все ближайшие'),stack=render(288,320,1.3,{},null,'Все ближайшие');
  assert.equal(flatten(row.props.style).flexDirection,'row');assert.equal(flatten(stack.props.style).flexDirection,'column');
  assert.equal(flatten(row.children[0]!.props.style).flex,.45);assert.equal(flatten(row.children[1]!.props.style).flex,.55);
  for(const card of stack.children){assert.equal(flatten(card.props.style).flex,0);assert.equal(flatten(card.props.style).minHeight,82);assert.equal(flatten(card.props.style).alignSelf,'stretch');}
  assert.equal(stack.children[0]!.props.accessibilityLabel,'Выбрать другой город');assert.equal(stack.children[1]!.props.accessibilityLabel,'Когда: Все ближайшие');
  (stack.children[0]!.props.onPress as ()=>void)();(stack.children[1]!.props.onPress as ()=>void)();assert.deepEqual(cityCalls,['clear','/city']);assert.equal(selectedSheet,'day');
  (stack.props.onLayout as (v:unknown)=>void)({nativeEvent:{layout:{width:240}}});assert.equal(measure,240);
  assert.equal(Array.isArray(render(240,320,.8,{},null,'Все ближайшие').props.style),true);
  assert.equal(flatten(render(240,320,1.3,{},null,'Все ближайшие').props.style).flexDirection,'column');
  assert.equal(flatten(render(400,432,1.3,{},null,'Все ближайшие').props.style).flexDirection,'row');
  const selected=render(288,320,1.3,{},'day','31 декабря 2026');
  assert.equal(selected.children[1]!.props.accessibilityLabel,'Когда: 31 декабря 2026');
  assert.equal((selected.children[1]!.props.accessibilityState as {expanded:boolean}).expanded,true);
  assert.equal(selected.children[1]!.props.ref,context.dayTrigger);
  assert.equal(render(288,320,1.3,null,null,'Все ближайшие').children[1]!.props.disabled,true);
  assert.match(source,/returnFocusRef=\{dayTrigger\}/);assert.doesNotMatch(jsx,/numberOfLines|maxFontSizeMultiplier|allowFontScaling=\{false\}|ellipsizeMode/);
});

test('Games loading skeleton appears only before the first page, not above retained pagination', async () => {
  const ts = await import('typescript');
  const source = readFileSync(new URL('../app/games/index.tsx', import.meta.url), 'utf8');
  const expression = source.match(/\{(state.status === 'loading'[^\n]*<TransitionSkeleton \/>)\}/)?.[1];
  assert.ok(expression);
  const compiled = ts.transpileModule(`const render = () => (${expression}); render()`, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const render = (state: object) => runInNewContext(compiled, {
    state, TransitionSkeleton: 'Skeleton', React: { createElement: (type: string) => ({ type }) },
  });
  assert.deepEqual(render({ status: 'loading' })?.type, 'Skeleton');
  assert.equal(render({ status: 'loading', data: { items: [{ id: 'existing' }], nextCursor: 'next' } }), false);
  assert.equal(render({ status: 'ready', data: { items: [] } }), false);
});
