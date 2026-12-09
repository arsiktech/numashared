// "I already have an account" must never send a signed-in person with no households to Home:
// Home redirects to Welcome, so each tap bounced straight back (reported on Android, 9 Dec 2026).
import { describe, expect, test } from 'vitest';
import { returningStep } from '../account/returning';

describe('returning sign-in step', () => {
  test('signed out: show the sign-in buttons', () => {
    expect(returningStep({ signedIn: false, sharedHouseholds: 0, settled: true })).toBe('signIn');
  });

  test('signed in with households: go home', () => {
    expect(returningStep({ signedIn: true, sharedHouseholds: 2, settled: false })).toBe('home');
  });

  test('signed in to an account with no households: explain, never bounce through Home', () => {
    expect(returningStep({ signedIn: true, sharedHouseholds: 0, settled: true })).toBe('empty');
  });

  test('mid sign-in, before the first sync lands: keep the buttons', () => {
    expect(returningStep({ signedIn: true, sharedHouseholds: 0, settled: false })).toBe('signIn');
  });
});
