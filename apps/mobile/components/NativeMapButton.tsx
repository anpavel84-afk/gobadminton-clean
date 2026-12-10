import { Pressable, useWindowDimensions, View } from 'react-native';
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DiscoveryIcon } from '../src/components/discovery-icon.tsx';
import { Label } from '../src/components/ui.tsx';
import { colors } from '../src/theme.ts';

type NativeMapButtonProps = {
  accessibilityLabel: string;
  onPress: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  style?: StyleProp<ViewStyle>;
};

export function NativeMapButton({ accessibilityLabel, onPress, onLayout, style }: NativeMapButtonProps) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const availableWidth=Math.max(0,window.width-insets.left-insets.right-32);
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} onLayout={onLayout}
    style={[{minWidth:Math.min(190,availableWidth),maxWidth:availableWidth,minHeight:48,borderRadius:999,paddingVertical:6,paddingLeft:6,paddingRight:16,
      backgroundColor:colors.card,borderWidth:1,borderColor:colors.line,shadowColor:colors.ink,shadowOffset:{width:0,height:4},shadowOpacity:0.12,shadowRadius:12,elevation:4,
      flexDirection:'row',alignItems:'center',justifyContent:'center',gap:10},style]}>
    <View style={{width:36,height:36,borderRadius:10,backgroundColor:colors.lime,alignItems:'center',justifyContent:'center'}}><DiscoveryIcon name="map" color={colors.purple} /></View>
    <Label style={{flexShrink:1,fontWeight:'600'}}>На карте</Label>
  </Pressable>;
}
