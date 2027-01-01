// The card on Welcome that offers, once, to paste an invite link.
import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { CTA, haptic, Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts } from '@/ui/tokens';
import { pasteInvite, retireInviteOffer } from './inviteOffer';

export function InviteOfferCard() {
  const { c } = useTheme();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const paste = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // The same parameters app/join/[credential].tsx passes on: Join checks the link by itself.
    const message = await pasteInvite((link) => router.push({ pathname: '/join', params: { link } }));
    setBusy(false);
    if (message) { haptic.warn(); setError(message); }
  };

  return (
    <View style={{ borderRadius: 20, borderWidth: 1, borderColor: c.hair, backgroundColor: c.card, padding: 16, paddingBottom: 6, marginBottom: 16 }}>
      <T accessibilityRole="header" style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22 }}>Were you invited?</T>
      <T style={{ fontSize: 14.5, lineHeight: 20, color: c.ink2, marginTop: 4, marginBottom: 14 }}>
        Paste the link you copied to join.
      </T>
      <CTA label="Paste invite link" disabled={busy} onPress={paste} />
      {error ? (
        <View accessibilityLiveRegion="polite" accessibilityRole="alert" style={{ marginTop: 10 }}>
          <T style={{ fontSize: 14, lineHeight: 19, color: c.warnInk }}>{error}</T>
        </View>
      ) : null}
      <Press onPress={retireInviteOffer} accessibilityLabel="Not now. Hide the invite link offer"
        style={{ minHeight: 44, alignSelf: 'center', justifyContent: 'center', paddingHorizontal: 12 }}>
        <T style={{ fontFamily: fonts.semibold, fontSize: 15, color: c.ink2 }}>Not now</T>
      </Press>
    </View>
  );
}
