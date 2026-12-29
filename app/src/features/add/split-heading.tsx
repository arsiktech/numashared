import { View } from 'react-native';
import { Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts } from '@/ui/tokens';

type Props = {
  title: string;
  hint?: string;
  onAction?: () => void;
  editing: boolean;
  onToggle?: () => void;
  problem?: string;
};

/** Keep the editor toggle in place when the secondary action or hint changes. */
export function SplitHeading({ title, hint, onAction, editing, onToggle, problem }: Props) {
  const { c } = useTheme();
  const label = editing ? 'Done' : 'Edit shares';
  const disabled = !onToggle || !!problem;
  const heading = <T style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{title}</T>;
  const secondary = { fontFamily: fonts.medium, fontSize: 13, color: c.ink2 };
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {onAction ? (
          <Press style={{ flex: 1, minHeight: 44, justifyContent: 'center', gap: 2 }} onPress={onAction}
            accessibilityLabel={`${title}. ${hint}`}>
            {heading}
            <T style={[secondary, { textDecorationLine: 'underline' }]}>{hint}</T>
          </Press>
        ) : (
          <View style={{ flex: 1, gap: 2 }}>
            {heading}
            {hint ? <T style={secondary}>{hint}</T> : null}
          </View>
        )}
        <Press accessibilityLabel={label} onPress={onToggle} disabled={disabled}
          style={{ minWidth: 104, minHeight: 44, paddingHorizontal: 14, opacity: disabled ? 0.6 : 1,
            borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: editing ? c.ink : c.chip }}>
          <T style={{ fontFamily: fonts.semibold, fontSize: 14, color: editing ? c.bg : c.ink }}>{label}</T>
        </Press>
      </View>
      {problem ? <T accessibilityRole="alert" style={{ fontFamily: fonts.semibold, fontSize: 14, color: c.bad }}>{problem}</T> : null}
    </View>
  );
}
