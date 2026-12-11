import { Linking, Platform, View } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import {
  ABOUT_PAGE,
  HELP_PAGE,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_SLUGS,
  LEGAL_PAGE,
  PUBLIC_CONTENT_UPDATE_LIMITS,
  publicContentBack,
  publicDevContentUrl,
  type LegalDocumentSlug,
} from '../public-content.ts';
import { colors } from '../theme.ts';
import { BackLink, Header, Label, Page, TextButton, styles } from './ui.tsx';

function ReadingNav({ current }: { current: 'help' | 'about' | 'legal' }) {
  const router = useRouter();
  return <View style={{ gap: 8 }} accessibilityRole="summary" accessibilityLabel="Навигация по материалам">
    <TextButton title="← К играм" onPress={() => router.push('/games')} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {current !== 'legal' && <TextButton title="Документы" onPress={() => router.push('/legal')} />}
      {current !== 'help' && <TextButton title="Помощь" onPress={() => router.push('/help')} />}
    </View>
  </View>;
}

function DevSiteLink({ path }: { path: '/help' | '/about' | '/legal' | `/legal/${LegalDocumentSlug}` }) {
  const url = publicDevContentUrl(path);
  return <View style={[styles.card, { gap: 8 }]}>
    <Label style={{ color: colors.secondary, fontSize: 14, lineHeight: 20 }}>{PUBLIC_CONTENT_UPDATE_LIMITS.note}</Label>
    <TextButton title="Открыть актуальную страницу в браузере (DEV)" onPress={() => { void Linking.openURL(url); }} />
  </View>;
}

function EditorialBody({ help }: { help: boolean }) {
  const router = useRouter();
  const page = help ? HELP_PAGE : ABOUT_PAGE;
  return <>
    <Label style={{ color: colors.secondary, fontWeight: '600' }}>{page.eyebrow}</Label>
    <Label accessibilityRole="header" style={styles.title}>{page.title}</Label>
    <Label>{page.lead}</Label>
    {page.articles.map((article, index) => <View key={article.title} style={[styles.card, { gap: 8 }]}>
      <Label style={{ color: colors.secondary, fontSize: 14, lineHeight: 20 }}>{article.indexLabel}</Label>
      <Label accessibilityRole="header" style={styles.subtitle}>{article.title}</Label>
      <Label>{article.body}</Label>
      {article.link && <TextButton title={article.link.label} onPress={() => router.push(article.link!.href as '/games')} />}
      {index === 1 && <Label style={{ fontWeight: '700' }}>{page.imageBlock.strongLines[0]}{'\n'}{page.imageBlock.strongLines[1]}</Label>}
    </View>)}
    <View style={[styles.card, { gap: 8 }]}>
      <Label style={{ color: colors.secondary, fontSize: 14, lineHeight: 20 }}>{page.aside.eyebrow}</Label>
      <Label accessibilityRole="header" style={styles.subtitle}>{page.aside.title}</Label>
      <Label>{page.aside.body}</Label>
      {page.aside.links.map(link => <TextButton key={link.href} title={link.label} onPress={() => router.push(link.href as '/help')} />)}
    </View>
  </>;
}

export function HelpScreen() {
  const router = useRouter();
  return <Page header={<Header />}>
    <BackLink title="← На главную" onPress={() => publicContentBack(router.canGoBack(), () => router.back(), '/games', path => router.replace(path))} />
    <EditorialBody help />
    <ReadingNav current="help" />
    <DevSiteLink path="/help" />
  </Page>;
}

export function AboutScreen() {
  const router = useRouter();
  return <Page header={<Header />}>
    <BackLink title="← К помощи" onPress={() => publicContentBack(router.canGoBack(), () => router.back(), '/help', path => router.replace(path))} />
    <Label>{`GoBadminton DEV · ${Constants.expoConfig?.version ?? 'версия неизвестна'} (${(Platform.OS === 'android' ? Constants.platform?.android?.versionCode ?? Constants.expoConfig?.android?.versionCode : Constants.platform?.ios?.buildNumber ?? Constants.expoConfig?.ios?.buildNumber) ?? 'сборка неизвестна'})`}</Label>
    <EditorialBody help={false} />
    <ReadingNav current="about" />
    <DevSiteLink path="/about" />
  </Page>;
}

export function LegalIndexScreen() {
  const router = useRouter();
  return <Page header={<Header />}>
    <BackLink title="← К помощи" onPress={() => publicContentBack(router.canGoBack(), () => router.back(), '/help', path => router.replace(path))} />
    <Label style={{ color: colors.secondary, fontWeight: '600' }}>{LEGAL_PAGE.documentEyebrow}</Label>
    <Label accessibilityRole="header" style={styles.title}>{LEGAL_PAGE.listTitle}</Label>
    <Label accessibilityRole="text" style={{ fontWeight: '700' }}>{LEGAL_PAGE.statusBadge}</Label>
    <Label>{LEGAL_PAGE.statusLead}</Label>
    <View style={[styles.card, { gap: 8 }]} accessibilityRole="summary" accessibilityLabel={LEGAL_PAGE.tocLabel}>
      <Label style={{ fontWeight: '700' }}>{LEGAL_PAGE.tocLabel}</Label>
      <Label>1. {LEGAL_PAGE.availabilityTitle}</Label>
      <Label>2. {LEGAL_PAGE.operatorTitle}</Label>
    </View>
    <View style={[styles.card, { gap: 8 }]} nativeID="availability">
      <Label accessibilityRole="header" style={styles.subtitle}>{LEGAL_PAGE.availabilityTitle}</Label>
      <Label accessibilityLiveRegion="polite" accessibilityRole="text" style={{ fontWeight: '700' }}>{LEGAL_PAGE.availabilityNoteTitle.list}</Label>
      <Label>{LEGAL_PAGE.availabilityNoteBody}</Label>
    </View>
    <View style={[styles.card, { gap: 8 }]} nativeID="contacts">
      <Label accessibilityRole="header" style={styles.subtitle}>{LEGAL_PAGE.operatorTitle}</Label>
      <Label>{LEGAL_PAGE.operatorBody}</Label>
    </View>
    <View style={{ gap: 8 }}>
      <Label accessibilityRole="header" style={styles.subtitle}>{LEGAL_PAGE.listTitle}</Label>
      {LEGAL_DOCUMENT_SLUGS.map(slug => <TextButton key={slug} title={LEGAL_DOCUMENTS[slug]} onPress={() => router.push(`/legal/${slug}`)} />)}
    </View>
    <ReadingNav current="legal" />
    <DevSiteLink path="/legal" />
  </Page>;
}

export function LegalDocumentScreen({ slug }: { slug: LegalDocumentSlug | null }) {
  const router = useRouter();
  if (!slug) {
    return <Page header={<Header />}>
      <BackLink title="← К документам" onPress={() => publicContentBack(router.canGoBack(), () => router.back(), '/legal', path => router.replace(path))} />
      <Label accessibilityRole="header" style={styles.title}>Документ не найден</Label>
      <Label>Такой страницы нет. Откройте список документов сервиса.</Label>
      <TextButton title="Все документы" onPress={() => router.replace('/legal')} />
    </Page>;
  }
  const title = LEGAL_DOCUMENTS[slug];
  const others = LEGAL_DOCUMENT_SLUGS.filter(key => key !== slug);
  return <Page header={<Header />}>
    <BackLink title="← К документам" onPress={() => publicContentBack(router.canGoBack(), () => router.back(), '/legal', path => router.replace(path))} />
    <Label style={{ color: colors.secondary, fontWeight: '600' }}>{LEGAL_PAGE.documentEyebrow}</Label>
    <Label accessibilityRole="header" style={styles.title}>{title}</Label>
    <Label accessibilityRole="text" style={{ fontWeight: '700' }}>{LEGAL_PAGE.statusBadge}</Label>
    <Label>{LEGAL_PAGE.statusLead}</Label>
    <View style={[styles.card, { gap: 8 }]} accessibilityRole="summary" accessibilityLabel={LEGAL_PAGE.tocLabel}>
      <Label style={{ fontWeight: '700' }}>{LEGAL_PAGE.tocLabel}</Label>
      <Label>{LEGAL_PAGE.toc[0].label}</Label>
      <Label>{LEGAL_PAGE.toc[1].label}</Label>
    </View>
    <View style={[styles.card, { gap: 8 }]}>
      <Label accessibilityRole="header" style={styles.subtitle}>{LEGAL_PAGE.availabilityTitle}</Label>
      <Label accessibilityLiveRegion="polite" style={{ fontWeight: '700' }}>{LEGAL_PAGE.availabilityNoteTitle.indexed}</Label>
      <Label>{LEGAL_PAGE.availabilityNoteBody}</Label>
    </View>
    <View style={[styles.card, { gap: 8 }]}>
      <Label accessibilityRole="header" style={styles.subtitle}>{LEGAL_PAGE.operatorTitle}</Label>
      <Label>{LEGAL_PAGE.operatorBody}</Label>
    </View>
    <TextButton title={LEGAL_PAGE.allDocumentsLabel} onPress={() => router.push('/legal')} />
    <View style={{ gap: 8 }} accessibilityLabel={LEGAL_PAGE.otherDocumentsLabel}>
      {others.map(key => <TextButton key={key} title={LEGAL_DOCUMENTS[key]} onPress={() => router.push(`/legal/${key}`)} />)}
    </View>
    <ReadingNav current="legal" />
    <DevSiteLink path={`/legal/${slug}`} />
  </Page>;
}
