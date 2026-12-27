import { View } from 'react-native';
import { Check, Pencil } from '@/ui/icons';
import { Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts } from '@/ui/tokens';

/** Keep the action in the same place while the keypad switches from total to share. */
export function SplitHeading({ title, hint, action, editing, problem, onEdit }: {
  title: string;
  hint?: string;
  action?: { label: string; press: () => void };
  editing: boolean;
  problem?: string;
  onEdit?: () => void;
}) {
  const { c } = useTheme();
  return (
    <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ flex: 1, gap: 2, paddingLeft: 2 }}>
        <T style={{ fontFamily: fonts.bold, fontSize: 16 }}>{title}</T>
        {problem ? (
          <T accessibilityRole="alert" style={{ fontFamily: fonts.semibold, color: c.bad, fontSize: 14 }}>{problem}</T>
        ) : action ? (
          <Press hitSlop={{ top: 10, bottom: 12 }} accessibilityLabel={action.label} onPress={action.press}
            style={{ minHeight: 22, alignSelf: 'flex-start', justifyContent: 'center' }}>
            <T style={{ fontFamily: fonts.semibold, fontSize: 14, color: c.ink2, textDecorationLine: 'underline' }}>{action.label}</T>
          </Press>
        ) : hint ? <T style={{ color: c.ink2, fontSize: 13 }}>{hint}</T> : null}
      </View>
      {onEdit ? (
        <Press accessibilityLabel={editing ? 'Done editing shares' : 'Edit shares'} onPress={onEdit}
          style={{ minHeight: 44, justifyContent: 'center' }}>
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', backgroundColor: editing ? c.ink : c.chip,
            minHeight: 36, borderRadius: 18, paddingHorizontal: 13 }}>
            {editing ? <Check size={16} color={c.bg} /> : <Pencil size={16} color={c.ink} />}
            <T style={{ fontFamily: fonts.semibold, fontSize: 14, color: editing ? c.bg : c.ink }}>{editing ? 'Done' : 'Edit shares'}</T>
          </View>
        </Press>
      ) : null}
    </View>
  );
}
