import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { exactGameDate, exactGameTime, exactGameLocalValid, gameSchedule, gameStartIsFuture } from '../src/game-form.ts';

test('exact local date and minute retain city timezone and reject invalid calendar and DST gaps', () => {
  const date = exactGameDate('01.02.2027');
  const time = exactGameTime('18', '15');
  assert.equal(date, '2027-02-01');
  assert.equal(time, '18:15');
  assert.equal(exactGameLocalValid(date, time, 'Europe/Moscow'), true);
  const schedule = gameSchedule(`${date}T${time}`, '120', 'Europe/Moscow');
  assert.equal(schedule?.startsAt, '2027-02-01T15:15:00.000Z');
  assert.equal(gameStartIsFuture(schedule!.startsAt, Date.parse('2026-12-03T00:00:00Z')), true);
  assert.equal(gameStartIsFuture(schedule!.startsAt, Date.parse('2027-02-02T00:00:00Z')), false);
  for (const invalid of ['30.02.2027', '1.02.2027', '00.01.2027', '01.13.2027']) assert.equal(exactGameDate(invalid), null);
  for (const [hour, minute] of [['24','00'],['12','60'],['','15'],['1x','15']]) assert.equal(exactGameTime(hour!, minute!), null);
  assert.equal(exactGameTime('9', '5'), '09:05');
  assert.equal(exactGameLocalValid('2027-03-28', '02:30', 'Europe/Berlin'), false);
  assert.equal(exactGameLocalValid('2027-03-28', '03:30', 'Europe/Berlin'), true);
});

test('actual editor callbacks save only explicit valid input and retire stale context', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const { runInNewContext } = await import('node:vm');
  const src = readFileSync(new URL('../src/components/create-game-controls.tsx', import.meta.url).pathname, 'utf8');
  const close = src.slice(src.indexOf('  const closeDateTime ='), src.indexOf('\n  useFocusEffect', src.indexOf('  const closeDateTime =')));
  const handlers = src.slice(src.indexOf('  const openDateTime ='), src.indexOf('  const [formatOpen', src.indexOf('  const openDateTime =')));
  const script = `(function(exactGameDate, exactGameTime, exactGameLocalValid) {
    let form = { date: '2027-02-01', time: '18:15' }, timezone = 'Europe/Moscow';
    let dateDraft = '', hoursDraft = '', minutesDraft = '', error = null, live = true, dateOpen = false, timeOpen = false;
    const editorLease = { current: null }, updates = [];
    const captureDateTimeEdit = () => () => live;
    const setDateDraft = v => dateDraft = v, setHoursDraft = v => hoursDraft = v, setMinutesDraft = v => minutesDraft = v;
    const setDateTimeError = v => error = v, setDateOpen = v => dateOpen = v, setTimeOpen = v => timeOpen = v;
    const onUpdate = v => updates.push(v);
    ${close}\n${handlers}
    return { openDateTime, applyDateTime, closeDateTime, setDateDraft, setHoursDraft, setMinutesDraft,
      retire: () => live = false, updates, state: () => ({error, dateOpen, timeOpen}) };
  })`;
  const make = runInNewContext(stripTypeScriptTypes(script, { mode: 'strip' }))(exactGameDate, exactGameTime, exactGameLocalValid);
  make.openDateTime('time');
  make.setHoursDraft('19'); make.setMinutesDraft('17');
  assert.equal(make.updates.length, 0);
  make.applyDateTime('time');
  assert.equal(JSON.stringify(make.updates), '[{"time":"19:17"}]');
  make.openDateTime('date'); make.setDateDraft('30.02.2027'); make.applyDateTime('date');
  assert.equal(make.updates.length, 1); assert.ok(make.state().error);
  make.closeDateTime(); assert.equal(make.updates.length, 1);
  make.openDateTime('date'); make.setDateDraft('03.02.2027'); make.retire(); make.applyDateTime('date');
  assert.equal(make.updates.length, 1); assert.equal(make.state().dateOpen, false);
});

test('actual capture fence rejects changed actor, city, form revision and locked creation', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const { runInNewContext } = await import('node:vm');
  const src = readFileSync(new URL('../src/components/create-game.tsx', import.meta.url).pathname, 'utf8');
  const start = src.indexOf('  const captureDateTimeEdit =');
  const end = src.indexOf('  const cityTimezone =', start);
  assert.ok(start >= 0 && end > start);
  const script = `(function(owner, f, timezone, sheetVenue) { ${src.slice(start, end)}; return captureDateTimeEdit; })`;
  const form = { venueId: 'v' };
  let snapshot: { form: { venueId: string }; cityId: string; venues: { id: string; timezone: string }[]; context: string; command?: { status: string } } = { form, cityId: 'c', venues: [{ id: 'v', timezone: 'Europe/Moscow' }], context: 'ready' };
  let actorLive = true;
  const owner = { captureCreationActionLease: () => ({}), getSnapshot: () => snapshot, creationActionLive: () => actorLive };
  const capture = runInNewContext(stripTypeScriptTypes(script, { mode: 'strip' }))(owner, form, 'Europe/Moscow', null);
  const guard = capture(); assert.equal(guard(), true);
  actorLive = false; assert.equal(guard(), false); actorLive = true;
  snapshot = { ...snapshot, cityId: 'other' }; assert.equal(guard(), false);
  snapshot = { ...snapshot, cityId: 'c', form: { ...form } }; assert.equal(guard(), false);
  snapshot = { ...snapshot, form, command: { status: 'unknown' } }; assert.equal(guard(), false);
});
