// The web top bar for tablet and desk layouts: brand, household switcher, history search, Repay,
// New expense and the account avatar. It also owns the global keyboard shortcuts: N adds an expense,
// / searches history, R records a repayment. Shortcuts are ignored while typing or while a sheet is open.
import { pageKey } from './shortcuts';
import { SearchField } from '../history/search-field';
import { closeHistorySearch, requestHistorySearch, useHistorySearchOpen } from '@/features/history/search';
import { useEffect } from 'react';
import { View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { activeHousehold, useStore, yourGroup } from '@/store/store';
import { openSheet, useUI } from '@/store/ui';
import { ChevDown, Plus, Repay, Search } from '@/ui/icons';
import { Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts, isWeb } from '@/ui/tokens';
import { MiniOrb } from '@/features/onboarding/chrome';
import { Kbd } from './kbd';

type Commands = { search: () => void; close?: () => void; edit?: () => void };

export function useWebShortcuts({ search, close, edit }: Commands) {
  const focused = useIsFocused();
  const busy = useUI((u) => !!u.sheets.length || !!u.celebrate);
  const canRepay = useStore((s) => (activeHousehold(s)?.groups.length ?? 0) > 1);
  useEffect(() => {
    if (!isWeb || !focused || busy || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      const k = pageKey(e);
      if (!k || document.querySelector('[data-fb-self]')) return;
      if (k === 'r' && !canRepay) return;
      if (k === 'n') { e.preventDefault(); openSheet({ type: 'add' }); }
      else if (k === '/') { e.preventDefault(); search(); }
      else if (k === 'r') { e.preventDefault(); openSheet({ type: 'repay' }); }
      else if (k === 'e' && edit) { e.preventDefault(); edit(); }
      else if (k === 'escape' && close) { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, focused, canRepay, search, close, edit]);
}

export function WebTopBar({ home, closeDetail, edit }: { home?: boolean; closeDetail?: () => void; edit?: () => void }) {
  const { c, tone, layout } = useTheme();
  const router = useRouter();
  const h = useStore(activeHousehold);
  const desk = layout === 'desk';
  const top = useSafeAreaInsets().top;
  const searchOpen = useHistorySearchOpen();
  const focused = useIsFocused();
  const searching = home && focused && searchOpen;
  const search = () => {
    if (isWeb && searching) document.getElementById('history-query')?.focus();
    else {
      requestHistorySearch();
      if (!home) router.navigate('/home');
    }
  };
  const closeSearch = () => {
    closeHistorySearch();
    if (isWeb) requestAnimationFrame(() => document.getElementById('history-open')?.focus());
  };
  useWebShortcuts({ search, edit, close: closeDetail ?? (searching ? closeSearch : undefined) });

  if (!h) return null;
  const mine = tone(yourGroup(h));
  return (
    <View role={isWeb ? 'navigation' : undefined} accessibilityLabel={isWeb ? 'Household' : undefined} style={{ height: 60 + top, paddingTop: top, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20,
      borderBottomWidth: 1, borderBottomColor: c.hair, backgroundColor: c.bg }}>
      <Press noScale onPress={() => router.navigate('/home')} accessibilityRole="link" accessibilityLabel="Numa Shared, Home"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
        <MiniOrb size={30} />
        {desk ? <T style={{ fontFamily: fonts.display, fontSize: 19, letterSpacing: -0.4 }}>Numa Shared</T> : null}
      </Press>
      <Press onPress={() => openSheet({ type: 'households' })} accessibilityLabel={`Household: ${h.name}. Switch`}
        style={{ height: 44, paddingLeft: 16, paddingRight: 12, borderRadius: 22, backgroundColor: c.chip, flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: desk ? 260 : 148 }}>
        <T numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 16, flexShrink: 1 }}>{h.name}</T>
        <ChevDown size={16} color={c.ink} />
      </Press>
      <View style={{ flex: 1 }} />
      <View style={{ width: 280, minWidth: 106, flexShrink: 1, height: 44 }}>
        {searching ? <SearchField onDone={closeSearch} /> : (
          <Press noScale nativeID={home ? 'history-open' : undefined} onPress={search} accessibilityLabel="Search history" accessibilityHint="Shortcut: slash"
            style={{ height: 44, borderRadius: 22, backgroundColor: c.card, borderWidth: 1, borderColor: c.hair,
              flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 9 }}>
            <Search size={18} color={c.ink2} />
            <T numberOfLines={1} style={{ flex: 1, fontSize: 14.5, color: c.ink2 }}>Search history</T>
            <Kbd k="/" />
          </Press>
        )}
      </View>
      <Press onPress={() => openSheet({ type: 'repay' })} disabled={h.groups.length < 2}
        accessibilityLabel={h.groups.length < 2 ? 'Repay, needs another group' : 'Repay, record a repayment'} accessibilityHint="Shortcut: R"
        style={{ height: 44, minWidth: 44, paddingLeft: 14, paddingRight: 10, borderRadius: 22, backgroundColor: c.card, borderWidth: 1, borderColor: c.hair,
          flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Repay size={18} color={c.ink} />
        <T style={{ fontFamily: fonts.semibold, fontSize: 16 }}>Repay</T>
        <Kbd k="R" />
      </Press>
      <Press onPress={() => openSheet({ type: 'add' })} accessibilityLabel="New expense" accessibilityHint="Shortcut: N"
        style={{ height: 44, paddingLeft: 14, paddingRight: 10, borderRadius: 22, backgroundColor: c.ink, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Plus size={18} color={c.bg} />
        <T style={{ fontFamily: fonts.semibold, fontSize: 16, color: c.bg }}>New expense</T>
        <Kbd k="N" onInk />
      </Press>
      <Press onPress={() => router.navigate('/settings')} accessibilityLabel="Settings and account"
        style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: mine.band, alignItems: 'center', justifyContent: 'center' }}>
        <T maxFontSizeMultiplier={1} style={{ fontFamily: fonts.display, fontSize: 16, color: mine.ink }}>Y</T>
      </Press>
    </View>
  );
}
