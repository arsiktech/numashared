// Your account, the step between "Start a household" and setting it up (and the way back in for
// someone who already uses Numa Shared). Signing in is what lets the people you invite see the same
// household on their own phones. Without it, the household stays on this phone.
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { CloudOff } from '@/ui/icons';
import { Banner, BannerText, CTA, haptic, Press, T } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { fonts, isWeb } from '@/ui/tokens';
import { Screen, ScreenHeader } from '@/features/onboarding/chrome';
import { explainFailure, inExpoGo, SignInButtons, useSession, useSignInOptions } from '@/features/account/session';
import { returningStep } from '@/features/account/returning';
import { getState, useStore } from '@/store/store';
import { showToast } from '@/store/ui';
import { failureOf } from '@/sync/engine';
import { PUBLIC_SITE_URL } from '@/sync/config';
import { requestSync, signOutEverywhere } from '@/sync/runtime';

const sharedCount = () => getState().households.filter((h) => h.sync).length;

export default function Account() {
  const { c, tone, layout } = useTheme();
  const router = useRouter();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const returning = mode === 'signin';
  const session = useSession();
  const [signedInBefore] = useState(!!session);
  const [settled, setSettled] = useState(signedInBefore);
  const shared = useStore((s) => s.households.filter((h) => h.sync).length);
  const options = useSignInOptions();
  const phone = layout === 'phone';
  const citrus = tone('citrus');
  const lilac = tone('lilac');
  const here = isWeb ? 'in this browser' : 'on this phone';
  const step = returning
    ? returningStep({ signedIn: !!session, sharedHouseholds: shared, settled })
    : 'signIn';

  // Signed in already before arriving here: skip straight ahead. When the person signs in on this
  // screen, SignInButtons waits for sync to finish and calls `done` instead.
  useEffect(() => { if (signedInBefore && session && !returning) router.replace('/setup/new'); }, [signedInBefore, session, returning, router]);
  if (step === 'home') return <Redirect href="/home" />;

  const done = () => {
    if (!returning) { router.replace('/setup/new'); return; }
    setSettled(true);
  };

  return (
    <Screen header={<ScreenHeader title="" />}>
      <View style={{ flexDirection: 'row', alignSelf: 'flex-start', height: 56, borderRadius: 28, overflow: 'hidden', marginTop: phone ? 16 : 40 }}
        accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={{ backgroundColor: citrus.band, justifyContent: 'center', paddingLeft: 22, paddingRight: 16 }}>
          <T maxFontSizeMultiplier={1.2} style={{ fontFamily: fonts.cond, fontSize: 28, color: citrus.ink }}>{returning ? 'Welcome' : 'One'}</T>
        </View>
        <View style={{ backgroundColor: lilac.band, justifyContent: 'center', paddingLeft: 16, paddingRight: 22 }}>
          <T maxFontSizeMultiplier={1.2} style={{ fontFamily: fonts.cond, fontSize: 28, color: lilac.ink }}>{returning ? 'back' : 'balance'}</T>
        </View>
      </View>

      {step === 'empty' ? <EmptyAccount appleHere={options.apple} onSignedOut={() => setSettled(false)} /> : (
        <>
          <T accessibilityRole="header" maxFontSizeMultiplier={1.4}
            style={{ fontFamily: fonts.display, fontSize: phone ? 34 : 40, lineHeight: phone ? 38 : 44, letterSpacing: -0.8, marginTop: 20 }}>
            {returning ? 'Sign in to Numa Shared' : 'Create your account'}
          </T>
          <T style={{ fontSize: 16, lineHeight: 22, color: c.ink2, marginTop: 12 }}>
            {returning
              ? 'Use the same account as before and your households come back.'
              : 'Signing in lets the people you invite see the same household and balance on their own phone or computer. Your account is only used to sign you in. You can also start without one.'}
          </T>

          {options.any ? (
            <View style={{ marginTop: 28 }}>
              <SignInButtons onSignedIn={done} />
            </View>
          ) : (
            <View style={{ marginTop: 24 }}>
              <Banner icon={<CloudOff size={18} color={c.ink2} />}>
                <BannerText rest={inExpoGo
                  ? 'This is the Expo Go preview, where signing in isn’t possible. The installed app can.'
                  : 'Signing in isn’t available on this device yet.'} />
              </Banner>
            </View>
          )}
        </>
      )}

      {!returning ? (
        <View style={{ marginTop: 16 }}>
          <CTA variant="second" label={`Start without an account`} accessibilityLabel={`Start without an account. Keep the household ${here}`}
            onPress={() => router.replace('/setup/new')} />
          <T style={{ fontFamily: fonts.medium, fontSize: 12.5, lineHeight: 18, color: c.ink2, textAlign: 'center', marginTop: 8 }}>
            {`It stays ${here} until you sign in and share it from Invite people.`}
          </T>
        </View>
      ) : null}
    </Screen>
  );
}

/**
 * Signed in, but this account has no households. Each way of signing in is its own account, so the
 * usual cause is a different one than before: offer to sign out and try again.
 */
function EmptyAccount({ appleHere, onSignedOut }: { appleHere: boolean; onSignedOut: () => void }) {
  const { c, layout } = useTheme();
  const router = useRouter();
  const phone = layout === 'phone';
  const [busy, setBusy] = useState<'out' | 'check' | null>(null);
  const webApp = `${PUBLIC_SITE_URL}/app`;

  const signOutHere = async () => {
    setBusy('out');
    try {
      await signOutEverywhere();
      haptic.success();
      onSignedOut();
    } catch (e) {
      haptic.warn();
      showToast(explainFailure(failureOf(e).code));
    } finally {
      setBusy(null);
    }
  };
  const checkAgain = async () => {
    setBusy('check');
    try {
      await requestSync();
      if (sharedCount() === 0) showToast('Still no households on this account.');
    } finally {
      setBusy(null);
    }
  };
  const link = (label: string, onPress: () => void, a11y?: string) => (
    <Press onPress={onPress} accessibilityRole="link" disabled={!!busy} accessibilityLabel={a11y ?? label}
      style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'center' }}>
      <T style={{ fontSize: 14, color: c.ink2, textDecorationLine: 'underline' }}>{label}</T>
    </Press>
  );

  return (
    <>
      <T accessibilityRole="header" maxFontSizeMultiplier={1.4}
        style={{ fontFamily: fonts.display, fontSize: phone ? 34 : 40, lineHeight: phone ? 38 : 44, letterSpacing: -0.8, marginTop: 20 }}>
        No households on this account
      </T>
      <T style={{ fontSize: 16, lineHeight: 22, color: c.ink2, marginTop: 12 }}>
        {'You’re signed in, but this account has no households yet. Each way of signing in is a separate account. '
          + 'If you set up your household with another Google account or with Apple, sign out and use that one.'}
      </T>
      {!appleHere ? (
        <T style={{ fontSize: 16, lineHeight: 22, color: c.ink2, marginTop: 12 }}>
          Signing in with Apple isn’t available here yet. For a household made with Apple, open Numa Shared in your browser and continue with Apple.
        </T>
      ) : null}
      <View style={{ gap: 12, marginTop: 28 }}>
        <CTA label={busy === 'out' ? 'Signing out…' : 'Use a different account'} disabled={!!busy} onPress={signOutHere}
          accessibilityLabel="Use a different account. Signs out of this one" />
        <CTA variant="second" label={busy === 'check' ? 'Checking…' : 'Check again'} disabled={!!busy} onPress={checkAgain} />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', columnGap: 18, marginTop: 10 }}>
        {!appleHere ? link('Open in your browser', () => (isWeb ? window.open(webApp, '_blank', 'noopener') : Linking.openURL(webApp)),
          'Open Numa Shared in your browser') : null}
        {link('Start a household here', () => router.replace('/setup/new'), 'Start a household with this account')}
      </View>
    </>
  );
}
