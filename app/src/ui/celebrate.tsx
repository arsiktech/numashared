// The "All square" moment after a repayment settles everyone, plus the small toast.
import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { activeHousehold, useStore, yourGroup } from '@/store/store';
import { clearToast, endCelebrate, useUI } from '@/store/ui';
import { CTA, haptic, T } from './primitives';
import { useTheme } from './theme';
import { UndoLane } from './lane';
import { escapeSheet, takeSheetFocus } from './sheet-focus';
import { fonts, isWeb, orb } from './tokens';

const DOTS = [
  [300, 120, 14, 1], [340, 200, 9, 2], [250, 250, 11, 1], [190, 150, 8, 0], [318, 300, 12, 1], [230, 330, 7, 2],
  [40, 490, 12, 0], [120, 520, 8, 2], [300, 560, 14, 0], [350, 500, 9, 0], [210, 600, 10, 1], [80, 230, 10, 1],
];

export function Celebrate() {
  const root = useRef<View>(null);
  const h = useStore(activeHousehold);
  const { tone, width, height, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!h) endCelebrate();
  }, [h]);
  useEffect(() => {
    haptic.success();
    if (!isWeb || !root.current) return;
    const release = takeSheetFocus(root.current as unknown as HTMLElement, document.activeElement as HTMLElement | null);
    const onKey = (event: KeyboardEvent) => {
      // Keep keystrokes inside the dialog, including those handled by page shortcuts.
      event.stopPropagation();
      escapeSheet(event, endCelebrate);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      release();
    };
  }, []);
  if (!h) return null;
  const mine = yourGroup(h);
  const other = h.groups.find((g) => g.id !== mine.id) ?? mine;
  const a = tone(mine), b = tone(other);
  const big = Math.min(148, width * 0.38, height * 0.18);
  const artwork = (
    <Animated.View entering={reduceMotion ? undefined : FadeIn.duration(200)} style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: a.band, justifyContent: 'flex-end', paddingHorizontal: 22, paddingBottom: 34 }}>
        <Animated.Text entering={reduceMotion ? undefined : ZoomIn.springify()} style={{ fontFamily: fonts.cond, fontSize: big, lineHeight: big * 0.86, color: a.ink }}>All</Animated.Text>
      </View>
      <View style={{ flex: 1, minHeight: big + 222, backgroundColor: b.band, paddingHorizontal: 22, paddingTop: 30 }}>
        <Animated.Text entering={reduceMotion ? undefined : ZoomIn.delay(120).springify()} style={{ fontFamily: fonts.cond, fontSize: big, lineHeight: big * 0.86, color: b.ink }}>square</Animated.Text>
        {/* Leave room for the floating Undo action, including on narrow screens. */}
        <View style={{ marginTop: 'auto', paddingBottom: insets.bottom + 96, gap: 14, maxWidth: 520 }}>
          <T style={{ fontFamily: fonts.semibold, fontSize: 17, color: b.ink }}>Nobody owes anybody.</T>
          <CTA label="Done" onPress={endCelebrate} />
        </View>
      </View>
      {reduceMotion ? null : DOTS.map(([x, y, s, k], i) => (
        <Animated.View key={i} pointerEvents="none" entering={ZoomIn.delay(80 + i * 30)} style={{ position: 'absolute', left: (x / 390) * width, top: (y / 844) * height, width: s, height: s, borderRadius: s / 2,
          backgroundColor: k === 0 ? a.deep : k === 1 ? b.deep : orb.stops[2] }} />
      ))}
    </Animated.View>
  );
  return (
    // Reanimated hides an entering element for its first frame. Keep the
    // dialog and time-limited action outside the animation so focus can land.
    <View ref={root} role={isWeb ? 'dialog' : undefined} aria-modal={isWeb ? true : undefined}
      tabIndex={isWeb ? -1 : undefined} style={[StyleSheet.absoluteFill, { zIndex: 50 }]}
      accessibilityViewIsModal accessibilityLabel="All square. Nobody owes anybody.">
      {artwork}
      <UndoLane onUndone={endCelebrate} />
    </View>
  );
}

export function Toast() {
  const toast = useUI((u) => u.toast);
  const { c, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 2600);
    return () => clearTimeout(t);
  }, [toast]);
  if (!toast) return null;
  return (
    <Animated.View key={toast.key} entering={reduceMotion ? undefined : FadeIn} exiting={reduceMotion ? undefined : FadeOut} pointerEvents="none" accessibilityLiveRegion="polite"
      style={{ position: 'absolute', top: insets.top + 8, alignSelf: 'center', backgroundColor: c.lane, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10, zIndex: 60 }}>
      <T style={{ color: c.laneInk, fontFamily: fonts.semibold, fontSize: 14.5 }}>{toast.text}</T>
    </Animated.View>
  );
}
