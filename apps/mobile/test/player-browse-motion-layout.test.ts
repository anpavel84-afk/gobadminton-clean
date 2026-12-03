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
