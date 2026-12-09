// What "I already have an account" shows. Home needs a household, so sending a signed-in person
// with none there only bounces them back to Welcome; they get the "empty account" step instead,
// where they can sign out and try the account their household is on.

export type ReturningStep = 'signIn' | 'home' | 'empty';

export function returningStep({ signedIn, sharedHouseholds, settled }: {
  /** A session exists on this device. */
  signedIn: boolean;
  /** Households on this device that belong to the signed-in account. */
  sharedHouseholds: number;
  /** The first sync after sign-in has finished (or the person arrived already signed in). */
  settled: boolean;
}): ReturningStep {
  if (!signedIn) return 'signIn';
  if (sharedHouseholds > 0) return 'home';
  // Mid sign-in the session exists before its households arrive: keep the buttons until it settles.
  return settled ? 'empty' : 'signIn';
}
