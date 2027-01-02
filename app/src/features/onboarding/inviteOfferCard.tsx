// The card on Welcome that offers, once, to paste an invite link.
import { useCallback, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { CTA, haptic, Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts, isIOS } from '@/ui/tokens';
import { cancelPaste, dismissInviteOffer, pasteInvite, useInviteOfferBusy } from './inviteOffer';

export function InviteOfferCard() {
  const { c } = useTheme();
  const router = useRouter();
  const busy = useInviteOfferBusy();
  const [error, setError] = useState<string | null>(null);

  // Welcome stays mounted under the next screen, so leaving it is a loss of focus.
  useFocusEffect(useCallback(() => cancelPaste, []));

  const paste = async () => {
    setError(null);
    // The route a tapped invite link opens (app/join/[credential].tsx); Join checks it by itself.
    const message = await pasteInvite((link) => router.push(link));
    if (!message) return;
    haptic.warn();
    setError(message);
    // Queued, or VoiceOver drops it when the iOS paste prompt closes.
    if (isIOS) AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  };

  return (
    <View style={{ borderRadius: 20, borderWidth: 1, borderColor: c.hair, backgroundColor: c.card, padding: 16, paddingBottom: 6, marginBottom: 16 }}>
      <T accessibilityRole="header" style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22 }}>Were you invited?</T>
      <T style={{ fontSize: 14.5, lineHeight: 20, color: c.ink2, marginTop: 4, marginBottom: 14 }}>
        Paste the link you copied to join.
      </T>
      <CTA label="Paste invite link" disabled={busy} onPress={paste} />
      {error ? (
        <T style={{ fontSize: 14, lineHeight: 19, color: c.warnInk, marginTop: 10 }}>{error}</T>
      ) : null}
      <Press onPress={() => { void dismissInviteOffer(); }} accessibilityLabel="Not now. Hide the invite link offer"
        style={{ minHeight: 44, alignSelf: 'center', justifyContent: 'center', paddingHorizontal: 12 }}>
        <T style={{ fontFamily: fonts.semibold, fontSize: 15, color: c.ink2 }}>Not now</T>
      </Press>
    </View>
  );
}
