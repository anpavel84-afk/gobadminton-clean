import type { TextProps } from 'react-native';

/** Android's accessibilityRole enum has no status; a polite live region carries its intent. */
export function nativeLabelAccessibility(
  role: TextProps['accessibilityRole'],
  liveRegion: TextProps['accessibilityLiveRegion'],
) {
  return role === 'status'
    ? { accessibilityRole: undefined, accessibilityLiveRegion: liveRegion ?? 'polite' as const }
    : { accessibilityRole: role, accessibilityLiveRegion: liveRegion };
}
