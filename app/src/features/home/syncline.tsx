import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { UNDO_WINDOW_MS } from '@/core/undo';
import { putHousehold, useStore } from '@/store/store';
import { Checks, Clock, CloudOff, Warn } from '@/ui/icons';
import { Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts, thisDevice } from '@/ui/tokens';
import { online, useSyncStatus } from '@/sync/runtime';
import { explainFailure } from '../account/session';
import { useHousehold } from '../hooks';

/** One quiet line under "Latest" that says where the data is. */
export function SyncLine() {
  const { c } = useTheme();
  const { h } = useHousehold();
  const recent = useStore((s) => s.recent);
  const status = useSyncStatus();
  // Re-render when the undo window closes, so the line doesn't keep promising an undo.
  const latest = h ? Math.max(0, ...recent.filter((r) => r.householdId === h.id).map((r) => r.at)) : 0;
  const [, tick] = useState(0);
  useEffect(() => {
    const left = latest + UNDO_WINDOW_MS - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(t);
  }, [latest]);
  if (!h) return null;
  const undoOpen = Date.now() - latest < UNDO_WINDOW_MS;
  const queued = h.events.filter((e) => e.seq === undefined).length;
  const rejected = h.sync?.rejected ?? [];

  let icon = <Checks size={15} color={c.ink2} />;
  let text = 'Saved on this device';
  let onPress: (() => void) | undefined;
  if (h.sync?.frozen) {
    text = 'Read-only history';
  } else if (undoOpen && !h.sync?.paused) {
    icon = <Clock size={15} color={c.ink2} />;
    text = 'Saved · Undo is open for a few seconds';
  } else if (h.sync?.paused) {
    icon = <Warn size={15} color={c.warnInk} />;
    text = `Sync paused: ${explainFailure(h.sync.paused.code)} Retry sync`;
    onPress = () => { void online.retry(h); };
  } else if (h.sync && (!status.signedIn || !status.connected) && (queued > 0 || h.sync.setup)) {
    icon = <CloudOff size={15} color={c.ink2} />;
    const changes = queued === 1 ? '1 change' : queued ? `${queued} changes` : 'Changes';
    text = status.signedIn ? `Offline · ${changes} waiting to send` : `Signed out · changes wait in ${thisDevice}`;
  } else if (h.sync && queued > 0 && status.throttled?.split(',').includes(h.id)) {
    icon = <Clock size={15} color={c.ink2} />;
    text = `${queued} changes left to upload. The server takes 2,000 an hour, so the rest follow by themselves.`;
  } else if (h.sync && (queued > 0 || h.sync.setup)) {
    icon = <Clock size={15} color={c.ink2} />;
    text = queued > 1 ? `Sending ${queued} changes…` : 'Sending…';
  } else if (h.sync) {
    text = status.connected ? 'Shared · connected' : 'Offline · showing the last saved balance';
  }

  const failure = rejected.length === 1 ? `${rejected[0].label} couldn’t be saved` : `${rejected.length} changes couldn’t be saved`;
  const recovery = 'Someone changed the same thing at the same time. Check the history and add it again if needed.';
  const line = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 22 }} accessibilityLiveRegion="polite">
      {icon}
      <T style={{ fontSize: 13, color: c.ink2, fontFamily: fonts.medium, flexShrink: 1 }}>{text}</T>
    </View>
  );

  return (
    <View>
      {onPress ? <Press noScale onPress={onPress} accessibilityLabel={text} style={{ minHeight: 44, justifyContent: 'center' }}>{line}</Press> : line}
      {rejected.length ? (
        <Press noScale accessibilityLabel={`${failure}. ${recovery} Dismiss`}
          onPress={() => putHousehold({ ...h, sync: { ...h.sync!, rejected: [] } })}
          style={{ marginTop: 6, padding: 12, borderRadius: 14, backgroundColor: c.warnBg, gap: 2 }}>
          <T style={{ fontFamily: fonts.semibold, fontSize: 14, color: c.warnInk }}>
            {failure}
          </T>
          <T style={{ fontSize: 13, color: c.warnInk }}>{recovery} Dismiss</T>
        </Press>
      ) : null}
    </View>
  );
}
