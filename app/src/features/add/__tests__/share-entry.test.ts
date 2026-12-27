import { expect, test, vi } from 'vitest';
import { household } from '@/core/__tests__/helpers';
import { draftShares, editShare, equalDraft, splitFor, type ShareEditor } from '../draft';

vi.mock('../../hooks', () => ({}));

const h = household();
const editor = (): ShareEditor => ({ id: 'ys', input: '', before: equalDraft() });

test('typing from the initial split avoids accumulating rounding errors on neighbouring groups', () => {
  const first = editShare(h, 5281, editor(), '1');
  const second = editShare(h, 5281, first.editor, '2');
  const back = editShare(h, 5281, second.editor, 'back');
  expect(back.split).toEqual(first.split);
  expect(editShare(h, 5281, back.editor, 'back').split).toEqual(equalDraft());
});

test('clearing an exact share restores the prior custom split, including exclusions', () => {
  const before = { ...equalDraft(), out: ['m'], customFor: 5281, custom: { ys: 1234, aj: 4047 } };
  const zero = editShare(h, 5281, { ...editor(), before }, '0');
  expect(splitFor(h, zero.split, 5281)).toEqual({ mode: 'exact', shares: { ys: 0, aj: 5281 } });
  expect(editShare(h, 5281, zero.editor, 'back').split).toEqual(before);
});

test('a share above the total explains the limit without committing a partial amount', () => {
  const first = editShare(h, 5281, editor(), '9');
  const tooMuch = editShare(h, 5281, first.editor, '9');
  expect(tooMuch.editor.problem).toContain('€52.81');
  expect(tooMuch.split).toEqual(equalDraft());
  const reset = editShare(h, 5281, tooMuch.editor, 'back');
  const corrected = editShare(h, 5281, reset.editor, '8');
  expect(corrected.editor.problem).toBeUndefined();
  expect(draftShares(h, corrected.split, 5281)).toEqual({ ys: 800, aj: 2239, m: 2242 });
});
