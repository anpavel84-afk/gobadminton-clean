import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  ABOUT_PAGE,
  HELP_PAGE,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_SLUGS,
  LEGAL_PAGE,
  PUBLIC_CONTENT_UPDATE_LIMITS,
  isLegalDocumentSlug,
  publicContentBack,
  publicDevContentUrl,
  resolveLegalDocumentSlug,
} from '../src/public-content.ts';
import { NATIVE_ORIGIN } from '../src/native-auth-protocol.ts';
import {
  ABOUT_PAGE as ContractAbout,
  HELP_PAGE as ContractHelp,
  LEGAL_PAGE as ContractLegal,
  documents as ContractDocuments,
} from '@gobadminton/contracts/public-content';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('#522 shared public-content: three known slugs, unknown rejected, titles match contracts', () => {
  assert.deepEqual([...LEGAL_DOCUMENT_SLUGS], ['terms', 'privacy', 'rules']);
  assert.equal(LEGAL_DOCUMENTS.terms, 'Пользовательское соглашение');
  assert.equal(LEGAL_DOCUMENTS.privacy, 'Политика конфиденциальности');
  assert.equal(LEGAL_DOCUMENTS.rules, 'Правила сервиса');
  assert.deepEqual(LEGAL_DOCUMENTS, ContractDocuments);
  for (const slug of LEGAL_DOCUMENT_SLUGS) assert.equal(isLegalDocumentSlug(slug), true);
  assert.equal(isLegalDocumentSlug('cookie'), false);
  assert.equal(isLegalDocumentSlug('terms/../privacy'), false);
  assert.equal(resolveLegalDocumentSlug('privacy'), 'privacy');
  assert.equal(resolveLegalDocumentSlug(['rules']), 'rules');
  assert.equal(resolveLegalDocumentSlug('unknown'), null);
  assert.equal(resolveLegalDocumentSlug(['terms', 'privacy']), 'terms');
  assert.equal(resolveLegalDocumentSlug(undefined), null);
});

test('#522 shared copy parity: help/about/legal unpublished honesty matches contracts package', () => {
  assert.equal(HELP_PAGE.title, ContractHelp.title);
  assert.equal(HELP_PAGE.aside.title, 'Контакт пока не опубликован');
  assert.equal(ABOUT_PAGE.title, ContractAbout.title);
  assert.equal(LEGAL_PAGE.statusBadge, ContractLegal.statusBadge);
  assert.equal(LEGAL_PAGE.statusBadge, 'Не опубликовано');
  assert.match(LEGAL_PAGE.operatorBody, /не опубликованы/);
  assert.equal(PUBLIC_CONTENT_UPDATE_LIMITS.delivery, 'source-build');
  assert.equal(PUBLIC_CONTENT_UPDATE_LIMITS.notStoreReady, true);
});

test('#522 public DEV browser URLs use existing NATIVE_ORIGIN, never invent PROD host', () => {
  assert.equal(NATIVE_ORIGIN, 'https://dev.gobadminton.ru');
  assert.equal(publicDevContentUrl('/help'), 'https://dev.gobadminton.ru/help');
  assert.equal(publicDevContentUrl('/legal/terms'), 'https://dev.gobadminton.ru/legal/terms');
  assert.doesNotMatch(publicDevContentUrl('/legal'), /prod|www\.gobadminton/);
});

test('#522 native back uses history when present, else safe fallback', () => {
  const calls: string[] = [];
  publicContentBack(true, () => calls.push('back'), '/legal', path => calls.push(`replace:${path}`));
  assert.deepEqual(calls, ['back']);
  calls.length = 0;
  publicContentBack(false, () => calls.push('back'), '/help', path => calls.push(`replace:${path}`));
  assert.deepEqual(calls, ['replace:/help']);
});

test('#522 profile guest-safe help/legal entries without auth writes; settings parity', () => {
  const profile = read('../app/profile.tsx');
  assert.match(profile, /router\.push\('\/help'\)/);
  assert.match(profile, /router\.push\('\/legal'\)/);
  assert.match(profile, /Помощь и документы/);
  assert.match(profile, /!settingsOpen &&/);
  assert.doesNotMatch(profile, /auth\.logout\(\).*\/help|\/help.*auth\.logout/);
  // Guest path reaches help without requiring authenticated settingsOpen-only gate.
  const guestBlock = profile.indexOf("auth.status === 'guest'");
  const helpAlways = profile.indexOf('!settingsOpen &&');
  assert.ok(guestBlock >= 0 && helpAlways > guestBlock);
});

test('#522 native routes and screens: no WebView, guest screens, unknown document reject', () => {
  for (const rel of [
    '../app/help.tsx',
    '../app/about.tsx',
    '../app/legal/index.tsx',
    '../app/legal/[document].tsx',
    '../src/components/public-content.tsx',
  ]) {
    const source = read(rel);
    assert.doesNotMatch(source, /WebView|ContentPages|next\/link|requirePrincipal/);
  }
  const documentRoute = read('../app/legal/[document].tsx');
  assert.match(documentRoute, /resolveLegalDocumentSlug/);
  const ui = read('../src/components/public-content.tsx');
  assert.match(ui, /Документ не найден/);
  assert.match(ui, /Не опубликовано|LEGAL_PAGE\.statusBadge/);
  assert.match(ui, /publicContentBack/);
  assert.match(ui, /Linking\.openURL/);
  assert.doesNotMatch(ui, /useAuth/);
});

test('About shows the installed Android build before the long editorial content', () => {
  const ui=read('../src/components/public-content.tsx');
  const about=ui.slice(ui.indexOf('export function AboutScreen()'),ui.indexOf('export function LegalIndexScreen()'));
  const label=about.match(/<Label>\{(`GoBadminton DEV[^\n]+`)\}<\/Label>/)?.[1];
  assert.ok(label);assert.ok(about.indexOf(label)<about.indexOf('<EditorialBody'));
  const render=new Function('Constants','Platform',`return ${label};`) as (constants:unknown,platform:unknown)=>string;
  assert.equal(render({platform:{android:{versionCode:86}},expoConfig:{version:'0.1.0',android:{versionCode:85}}},{OS:'android'}),'GoBadminton DEV · 0.1.0 (86)');
  assert.equal(render({platform:null,expoConfig:{version:'0.1.0',android:{versionCode:86}}},{OS:'android'}),'GoBadminton DEV · 0.1.0 (86)');
  assert.equal(render({platform:null,expoConfig:null},{OS:'android'}),'GoBadminton DEV · версия неизвестна (сборка неизвестна)');
});
