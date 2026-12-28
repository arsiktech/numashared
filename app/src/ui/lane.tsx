// The undo lane: after a save, a dark pill offers Undo for 8 seconds with an emptying ring.
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { UNDO_WINDOW_MS as WINDOW } from '@/core/undo';
import { activeHousehold, undo, useStore } from '@/store/store';
import { quietOpens, showToast } from '@/store/ui';
import { haptic, Press, T } from './primitives';
import { useTheme } from './theme';
import { alpha, fonts, isWeb } from './tokens';
import { TEXT_CAP } from './textScale';

export function UndoLane() {
  const { c, layout } = useTheme();
  const insets = useSafeAreaInsets();
  const last = useStore((s) => {
    const h = activeHousehold(s);
    if (!h || h.sync?.frozen) return null;
    return s.recent.findLast((r) => r.householdId === h.id && h.events.some((e) => e.id === r.eventId && e.seq === undefined)) ?? null;
  });
  const busy = useRef(false);
  const undoAfter = useRef(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!last) return;
    const current = Date.now();
    setNow(current);
    if (current - last.at >= WINDOW) return;
    const t = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick - last.at >= WINDOW) clearInterval(t);
    }, 100);
    return () => clearInterval(t);
  }, [last]);
  if (!last) return null;
  const left = WINDOW - (now - last.at);
  if (left <= 0) return null;
  const frac = Math.min(1, Math.max(0, left / WINDOW));
  const C = 2 * Math.PI * 9;
  const decorative = isWeb ? ({ 'aria-hidden': true } as object) : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const };
  return (
    <View pointerEvents="box-none" style={{ backgroundColor: c.bg, paddingTop: 8, paddingBottom: insets.bottom + 12, alignItems: 'center' }}>
      <View accessibilityLiveRegion="polite" style={{ width: layout === 'phone' ? '92%' : 420, minHeight: 56, paddingVertical: 6, borderRadius: 28, backgroundColor: c.lane, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 6, gap: 10,
        shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 14, shadowOffset: { width: 0, height: 12 }, elevation: 10 }}>
        <T numberOfLines={2} maxFontSizeMultiplier={TEXT_CAP.label} style={{ flex: 1, color: c.laneInk, fontFamily: fonts.semibold, fontSize: 15 }}>{last.label}</T>
        <Press accessibilityLabel={`Undo ${last.label}`} onPress={async () => {
          if (busy.current || Date.now() < undoAfter.current) return;
          busy.current = true;
          quietOpens(500);
          try {
            const ok = await undo(last.eventId);
            // A fast save can expose the previous expense under the second tap.
            // A failed write leaves this same button immediately retryable.
            if (ok) undoAfter.current = Date.now() + 500;
            haptic.medium();
            showToast(ok ? 'Undone. Nothing was shared.' : 'Undo is no longer available. Check the entry in history.');
          } catch {
            haptic.warn();
            showToast('Couldn’t undo. The entry is still saved. Try again.');
          } finally {
            busy.current = false;
          }
        }} style={{ minHeight: 44, paddingLeft: 10, paddingRight: 16, borderRadius: 22, backgroundColor: alpha(c.laneInk, 0.14), flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Svg width={22} height={22} viewBox="0 0 24 24" {...decorative}>
            <Circle cx="12" cy="12" r="9" fill="none" stroke={c.laneInk} strokeOpacity={0.25} strokeWidth={2.6} />
            <Circle cx="12" cy="12" r="9" fill="none" stroke={c.laneInk} strokeWidth={2.6} strokeLinecap="round"
              strokeDasharray={`${C}`} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 12 12)" />
          </Svg>
          <T maxFontSizeMultiplier={TEXT_CAP.label} style={{ color: c.laneInk, fontFamily: fonts.bold, fontSize: 16 }}>Undo</T>
        </Press>
      </View>
    </View>
  );
}
