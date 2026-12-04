import { View } from 'react-native';
import { colors } from '../theme.ts';

/** Decorative, static shapes indicate an unpopulated region without inventing records. */
export function TransitionSkeleton() {
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={{paddingVertical: 16, gap: 12}}>
    <View style={{height: 16, width: '48%', borderRadius: 8, backgroundColor: colors.line}} />
    <View style={{height: 72, borderRadius: 12, backgroundColor: colors.paper}} />
  </View>;
}
