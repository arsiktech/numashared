// The undo lane: after a save, a dark pill offers Undo for 8 seconds with an emptying ring.
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { SAVE_FAILED_MESSAGE, SaveError, undo, useStore } from '@/store/store';
import { quietOpens, showToast } from '@/store/ui';
import { haptic, Press, T } from './primitives';
import { useTheme } from './theme';
import { alpha, fonts, isWeb } from './tokens';
import { TEXT_CAP } from './textScale';

const WINDOW = 8000;
const REPEAT_GUARD_MS = 500;

export function UndoLane() {
  const { c, layout } = useTheme();
  const insets = useSafeAreaInsets();
  const last = useStore((s) => (s.locked ? null : s.recent[s.recent.length - 1] ?? null));
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const guardRef = useRef({ inFlight: false, until: 0 });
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
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + (layout === 'phone' ? 12 : 24), alignItems: 'center' }}>
      <View accessibilityLiveRegion="polite" style={{ width: layout === 'phone' ? '92%' : 420, minHeight: 56, paddingVertical: 6, borderRadius: 28, backgroundColor: c.lane, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 6, gap: 10,
        shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 14, shadowOffset: { width: 0, height: 12 }, elevation: 10 }}>
        <T numberOfLines={2} maxFontSizeMultiplier={TEXT_CAP.label} style={{ flex: 1, color: c.laneInk, fontFamily: fonts.semibold, fontSize: 15 }}>{last.label}</T>
        <Press accessibilityLabel={`Undo ${last.label}`} disabled={busy} accessibilityState={{ busy, disabled: busy }} onPress={async () => {
          if (guardRef.current.inFlight || Date.now() < guardRef.current.until) return;
          guardRef.current.inFlight = true;
          setBusy(true);
          try {
            const ok = await undo(last.eventId);
            guardRef.current.until = Date.now() + REPEAT_GUARD_MS;
            quietOpens(REPEAT_GUARD_MS);
            haptic.medium();
            showToast(ok ? 'Undone. Nothing was shared.' : 'Already shared. Void it from history.');
          } catch (e) {
            guardRef.current.until = 0;
            haptic.warn();
            showToast(e instanceof SaveError ? e.message : SAVE_FAILED_MESSAGE);
          } finally {
            guardRef.current.inFlight = false;
            setBusy(false);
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
