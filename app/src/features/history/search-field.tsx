import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { Close, Search } from '@/ui/icons';
import { Press } from '@/ui/primitives';
import { forwardSheetInputKey } from '@/ui/sheet-focus';
import { useTheme } from '@/ui/theme';
import { fonts, isWeb } from '@/ui/tokens';
import { onHistorySearchX, setHistoryQuery, useHistoryQuery } from './search';

export function SearchField({ onDone, onEscape = onDone }: { onDone: () => void; onEscape?: () => void }) {
  const query = useHistoryQuery();
  const [focused, setFocused] = useState(false);
  const { c } = useTheme();
  return (
    <View accessibilityRole={isWeb ? 'search' : undefined} accessibilityLabel="History"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, borderRadius: 22, backgroundColor: c.card,
        borderWidth: focused ? 2 : 1, borderColor: focused ? c.ink : c.hair, paddingLeft: focused ? 13 : 14, flex: 1 }}>
      <Search size={18} color={c.ink2} />
      <TextInput value={query} onChangeText={setHistoryQuery} nativeID="history-query" autoFocus
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyPress={isWeb ? (e) => forwardSheetInputKey(e, onEscape) : undefined} placeholder="Search history" placeholderTextColor={c.ink3}
        accessibilityLabel="Search history" returnKeyType="search" autoCorrect={false}
        style={{ flex: 1, minWidth: 0, height: 42, fontFamily: fonts.medium, fontSize: 16, color: c.ink, outlineStyle: 'none' } as never} />
      <Press accessibilityLabel="Close search" onPress={() => onHistorySearchX(query, onDone)}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <Close size={18} color={c.ink2} />
      </Press>
    </View>
  );
}
