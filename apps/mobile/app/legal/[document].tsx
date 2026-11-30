import { useLocalSearchParams } from 'expo-router';
import { LegalDocumentScreen } from '../../src/components/public-content.tsx';
import { resolveLegalDocumentSlug } from '../../src/public-content.ts';

export default function LegalDocumentRoute() {
  const params = useLocalSearchParams<{ document?: string | string[] }>();
  return <LegalDocumentScreen slug={resolveLegalDocumentSlug(params.document)} />;
}
