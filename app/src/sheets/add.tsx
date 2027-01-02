// The Add sheet: one sentence ("You paid €52.80 for Groceries") on the payer's color, a keypad,
// and a paper receipt with the split, what it changes, and the orange Add button. The same sheet
// edits an expense (dark "Save changes") and, on a desk, becomes a popover without a keypad.
// At the accessibility text sizes the amount and keypad stay pinned above the Add button and the
// rest of the sentence and the split scroll above them, so nothing is cut off and the amount
// stays in view while typing. A short screen (a phone in landscape) scrolls the whole sheet instead.
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { TextInput, View, type TextStyle } from 'react-native';
import { categoryLabel, currencyDigits, formatMoney, inputFromCents, parseInput, typeAmount, type Key } from '@/core';
import type { Category, ExpenseContent, Household, ID, LedgerEvent } from '@/core/types';
import { activeHousehold, addExpense, getState, groupOfPerson, ledgerOf, reviseExpense, SaveError, yourGroup } from '@/store/store';
import { showToast, useUI, type OpenSheet } from '@/store/ui';
import { todayISO } from '@/store/ids';
import { CategoryIcon, Plus, Warn } from '@/ui/icons';
import { BigAmount, Keypad, SplitBar, Word, type SplitSegment } from '@/ui/money-ui';
import { Avatar, Banner, BannerText, CTA, haptic, Press, T, TChip } from '@/ui/primitives';
import { saveGuard, Sheet, SheetScrollView, useSheet } from '@/ui/sheet';
import { forwardSheetInputKey } from '@/ui/sheet-focus';
import { isShortSheet, pinsKeypad, SHORT_KEY_HEIGHT } from '@/features/add/layout';
import { useTheme } from '@/ui/theme';
import { alpha, fonts, isWeb, type GroupTone } from '@/ui/tokens';
import { cappedSize, TEXT_CAP } from '@/ui/textScale';
import { initials, nameOf, personName, useHousehold } from '@/features/hooks';
import {
  activeGroups, CATEGORIES, changeLine, draftFromSplit, draftShares, editShare, equalDraft, isCustom, matchesDraft, percentLabel, simulate,
  sizesDiffer, splitFor, standingLine, suggestionsFor, withoutErasedText, type Line, type ShareEditor, type SplitDraft, type Suggestion,
} from '@/features/add/draft';
import {
  AfterRow, amountSize, ChipRow, DateRow, Kbd, keyHeight, NoteLine, PersonDot, Receipt, SheetTop, useWebKeys,
} from '@/features/add/parts';
import { SplitHeading } from '@/features/add/split-heading';
import type { SheetProps } from './host';
import { useContract } from '@/sync/contract';

type Draft = {
  payerId: ID;
  input: string;
  category: Category;
  /** False while the category is only a guess from history; it shows muted. */
  catChosen: boolean;
  title: string;
  note: string;
  date: string;
  split: SplitDraft;
  exact?: ShareEditor | null;
  /** The suggestion that filled the draft, until the amount is typed over. */
  sugKey: string | null;
  reason: string | null;
};

type Panel = 'date' | 'payer' | 'category' | 'newcat' | null;

const REASONS = ['Forgot the tip', 'Typo', 'Price changed', 'Other'];

function initialDraft(h: Household, spec: Extract<OpenSheet, { type: 'add' }>): Draft {
  const ledger = ledgerOf(h);
  const e = spec.editRecordId ? ledger.byId[spec.editRecordId]?.expense : undefined;
  if (e) {
    return {
      payerId: e.payerId, input: inputFromCents(e.amount, h.currency), category: e.category, catChosen: true,
      title: e.title ?? '', note: e.note ?? '', date: e.date, split: draftFromSplit(h, e.split, e.amount), sugKey: null, reason: null,
    };
  }
  const preset = spec.preset;
  let category: Category = suggestionsFor(ledger).find((s) => !s.title)?.category ?? 'groceries';
  let title = '';
  let catChosen = false;
  if (preset?.category) {
    if ((CATEGORIES as readonly string[]).includes(preset.category)) category = preset.category as Category;
    else title = preset.category;
    catChosen = true;
  }
  const payerId = preset?.payerId ?? h.youId;
  return { payerId, input: '', category, catChosen, title, note: '', date: todayISO(), split: equalDraft(), sugKey: null, reason: null };
}

function householdChanged(close: () => void) {
  showToast('Household changed. Reopen the expense to check who paid.');
  close();
}

export function AddSheet({ spec, onClosed }: SheetProps<'add'>) {
  const { h } = useHousehold();
  useEffect(() => { if (!h) householdChanged(onClosed); }, [h, onClosed]);
  if (!h) return null;
  return <AddSheetFor h={h} spec={spec} onClosed={onClosed} />;
}

function AddSheetFor({ h, spec, onClosed }: { h: Household } & SheetProps<'add'>) {
  const { tone, layout } = useTheme();
  const [opened] = useState(h);
  const [draft, setDraft] = useState(() => initialDraft(h, spec));
  const stale = !matchesDraft(opened, h, draft.payerId);
  useEffect(() => { if (stale) householdChanged(onClosed); }, [stale, onClosed]);
  if (stale) return null;
  const edit = !!(spec.editRecordId && ledgerOf(h).byId[spec.editRecordId]?.expense);
  const t = tone(groupOfPerson(h, draft.payerId));
  const pop = layout === 'desk' && !!spec.origin;
  return (
    <Sheet spec={spec} onClosed={onClosed} background={t.band} washTo={t.band} popover={pop} height={pop ? 'auto' : 'full'}
      label={edit ? 'Edit expense' : 'New expense'}>
      <AddBody h={h} spec={spec} draft={draft} set={setDraft} t={t} pop={pop} />
    </Sheet>
  );
}

function AddBody({ h, spec, draft, set, t, pop }: {
  h: Household; spec: Extract<OpenSheet, { type: 'add' }>; draft: Draft; set: Dispatch<SetStateAction<Draft>>; t: GroupTone; pop: boolean;
}) {
  const { c, tone, height: screenH, width: screenW, fontScale, largeText } = useTheme();
  const { close, canAct } = useSheet();
  const isTop = useUI((u) => u.sheets[u.sheets.length - 1]?.key === spec.key);
  const ledger = ledgerOf(h);
  const original = spec.editRecordId ? ledger.byId[spec.editRecordId]?.expense : undefined;
  const edit = !!original;
  const cur = h.currency;
  // Notes and edit reasons reach other people only once every member can read them (sync/contract.ts).
  const contract = useContract();
  const details = !h.sync || contract.extendedText;
  const amount = parseInput(draft.input, cur) ?? 0;
  const money = (v: number) => formatMoney(v, cur);

  const [panel, setPanel] = useState<Panel>(null);
  const [noteEditing, setNoteEditing] = useState(false);
  const exact = draft.exact ?? null;
  // Physical keys can arrive together before the next render, including a final Enter.
  const liveExact = useRef(exact);
  const setExact = (next: ShareEditor | null, split: SplitDraft) => {
    liveExact.current = next;
    set((d) => ({ ...d, exact: next, split }));
  };
  const [error, setError] = useState<'save' | string | null>(null);
  const [newCat, setNewCat] = useState('');
  const [midH, setMidH] = useState(0);
  // Measured too little room for four rows of 44 pt keys (a short phone with a long sentence):
  // scroll the whole sheet instead of hiding the top row. Checked again when the screen changes.
  const [cramped, setCramped] = useState<number | null>(null);
  const [scrollReceipt, setScrollReceipt] = useState<number | null>(null);
  const noteRef = useRef<TextInput>(null);
  const typed = useRef<{ keys: Key[]; input: string }>({ keys: [], input: '' });
  const live = useRef({ input: draft.input, sug: !!draft.sugKey });
  useEffect(() => { live.current = { input: draft.input, sug: !!draft.sugKey }; }, [draft.input, draft.sugKey]);
  const saving = saveGuard(spec.key);
  const opened = useRef({ title: draft.title, note: draft.note });
  useEffect(() => {
    if (original) set((d) => withoutErasedText(d, opened.current, original));
  }, [original, set]);

  const suggestions = useMemo(() => suggestionsFor(ledger), [ledger]);
  const mine = yourGroup(h);
  const active = activeGroups(h, draft.split);
  const shares = draftShares(h, draft.split, amount);
  const custom = isCustom(h, draft.split, amount);
  const what = draft.title.trim() || categoryLabel(draft.category);

  const content: ExpenseContent = {
    payerId: draft.payerId, amount, date: draft.date, category: draft.category,
    ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
    split: splitFor(h, draft.split, amount),
  };
  const contentKey = JSON.stringify(content);
  const sim = useMemo(() => {
    if (amount <= 0) return null;
    const base = { id: 'draft-event', at: Date.now(), by: h.youId };
    const event: LedgerEvent = original && spec.editRecordId
      ? { ...base, kind: 'expenseRevised', recordId: spec.editRecordId, content }
      : { ...base, kind: 'expenseAdded', recordId: 'draft-record', content };
    return simulate(h, event);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h, contentKey]);

  const changed = useMemo(() => {
    if (!original) return true;
    const was: ExpenseContent = {
      payerId: original.payerId, amount: original.amount, date: original.date, category: original.category,
      ...(original.title?.trim() ? { title: original.title.trim() } : {}),
      ...(original.note?.trim() ? { note: original.note.trim() } : {}),
      split: splitFor(h, draftFromSplit(h, original.split, original.amount), original.amount),
    };
    return JSON.stringify(was) !== contentKey;
  }, [h, original, contentKey]);

  const canSave = amount > 0 && !!sim?.ledger && changed && !exact?.problem;

  // ---------- actions ----------

  // All focus changes and split replacements go through here. Only the keypad may
  // correct an error. A callback queued before the last key cannot dismiss it either.
  const changeSplit = (split = draft.split, editId?: ID) => {
    if (liveExact.current !== exact || exact?.problem) { haptic.warn(); return false; }
    setExact(editId === undefined ? null : { id: editId, input: '', before: split }, split);
    return true;
  };

  const onKey = (k: Key) => {
    if (error && error !== 'save') setError(null);
    if (liveExact.current) {
      const { editor, split } = editShare(h, amount, liveExact.current, k);
      if (editor.problem) haptic.warn();
      setExact(editor, split);
      return;
    }
    if (panel === 'payer' || panel === 'date') setPanel(null);
    // Replay every key typed so far (typeAmount), so "1.600,00" from a European keyboard means 1600.
    // Refs, not the render's draft, so fast typing on a keyboard doesn't lose keys between renders.
    const start = live.current.sug && k !== 'back' ? '' : live.current.input;
    const base = typed.current.input === start ? typed.current.keys : ([...start] as Key[]);
    const seq = k === 'back' ? base.slice(0, -1) : [...base, k];
    const next = typeAmount(seq, cur);
    if (k !== 'back' && next === start) {
      // A third digit after a separator may still turn out to be thousands ("1.600,"), so keep it.
      const maybeThousands = /^[0-9]$/.test(k) && seq.length >= 4 && seq[seq.length - 4] === '.' && seq.slice(-3).every((x: Key) => /^[0-9]$/.test(x));
      if (maybeThousands) showToast(`${currencyDigits(cur)} decimal places at most. For a thousand or more, type the digits without a separator.`);
      else {
        haptic.warn();
        if (/^[0-9]$/.test(k)) showToast(start.includes('.') ? `Up to ${currencyDigits(cur)} decimal places` : 'That’s the largest amount');
        return;
      }
    }
    typed.current = { keys: seq, input: next };
    live.current = { input: next, sug: false };
    set((d) => ({ ...d, input: next, sugKey: null }));
  };

  const save = async () => {
    if (!canAct() || saving.current) return;
    if (!matchesDraft(h, activeHousehold(getState()), draft.payerId)) { householdChanged(close); return; }
    if (!canSave || liveExact.current !== exact) { haptic.warn(); return; }
    saving.current = true;
    try {
      if (original && spec.editRecordId) await reviseExpense(h, spec.editRecordId, content, draft.reason ?? undefined, `${what} edited · ${money(amount)}`);
      else await addExpense(h, content, `${what} added · ${money(amount)}`);
    } catch (e) {
      saving.current = false;
      haptic.warn();
      setError(e instanceof SaveError ? 'save' : e instanceof Error ? e.message : 'save');
      return;
    }
    haptic.medium();
    close();
  };

  const focusNote = () => {
    setPanel((p) => (p === 'payer' || p === 'date' ? null : p));
    setNoteEditing(true);
    setTimeout(() => noteRef.current?.focus(), 0);
  };

  useWebKeys(isTop && panel !== 'newcat', { onKey, onEnter: save, onTab: details ? focusNote : undefined });

  const pickSuggestion = (s: Suggestion) => {
    if (!changeSplit()) return;
    haptic.tick();
    if (draft.sugKey === s.key) { set((d) => ({ ...d, sugKey: null, input: '' })); return; }
    set((d) => ({ ...d, category: s.category, title: s.title ?? '', catChosen: true, input: inputFromCents(s.amount, cur), sugKey: s.key }));
  };

  const pickCategory = (cat: Category) => {
    haptic.tick();
    set((d) => ({ ...d, category: cat, title: '', catChosen: true }));
    setPanel(null);
  };

  const commitNewCategory = () => {
    const title = newCat.trim();
    if (title) set((d) => ({ ...d, title, catChosen: true, category: d.catChosen ? d.category : 'other' }));
    setPanel(null);
  };

  const toggleGroup = (id: ID) => {
    const out = draft.split.out.includes(id) ? draft.split.out.filter((x) => x !== id) : [...draft.split.out, id];
    if (out.length >= h.groups.length) { haptic.warn(); showToast('Choose at least one group.'); return; }
    if (changeSplit({ ...draft.split, out, custom: null })) haptic.tick();
  };

  const startExact = (id: ID) => {
    if (amount <= 0 || active.length < 2 || !active.some((g) => g.id === id)) { haptic.warn(); return; }
    if (exact?.id === id || !changeSplit(draft.split, id)) return;
    haptic.tick();
    setPanel(null);
  };

  const resetEqual = () => changeSplit({ ...draft.split, custom: null });

  // ---------- receipt wording ----------

  const outGroups = h.groups.filter((g) => draft.split.out.includes(g.id));
  let rhead: { left: string; right?: string; onRight?: () => void };
  if (exact) {
    const prefix = exact.input ? `Typing ${exact.input}` : '';
    const hint = exact.problem ? [prefix, 'Backspace to correct'].filter(Boolean).join(' · ') : prefix || 'Type or tap another group';
    rhead = { left: `Share for ${nameOf(h, exact.id)}`, right: hint };
  } else if (custom) {
    const pct = percentLabel(shares, active.map((g) => g.id), amount);
    rhead = { left: pct ? `Custom split · ${pct}` : 'Custom split', right: 'Reset to equal', onRight: resetEqual };
  } else if (outGroups.length) {
    rhead = {
      left: `Split equally · ${active.length} of ${h.groups.length}`,
      right: outGroups.length === 1 ? `Add ${nameOf(h, outGroups[0])} back` : 'Add everyone back',
      onRight: () => { if (changeSplit({ ...draft.split, out: [], custom: null })) haptic.tick(); },
    };
  } else if (sizesDiffer(h, active)) {
    const byGroup = draft.split.weighting === 'group';
    rhead = {
      left: byGroup ? 'Split equally between groups' : 'Split equally per person',
      right: byGroup ? 'Per person instead' : 'Per group instead',
      onRight: () => { if (changeSplit({ ...draft.split, weighting: byGroup ? 'person' : 'group', custom: null })) haptic.tick(); },
    };
  } else {
    rhead = { left: 'Split equally', right: active.length > 1 ? (amount > 0 ? 'Drag to adjust · Tap to leave out' : 'Enter an amount to edit shares') : undefined };
  }

  const before = ledger.balances[mine.id] ?? 0;
  let afterLeft = 'After this';
  let line: Line;
  if (!sim) { afterLeft = 'Right now'; line = standingLine(h, mine, before); }
  else if (!sim.ledger) { afterLeft = 'Can’t save this yet'; line = { lead: sim.error ?? '', strong: '' }; }
  else {
    const after = sim.ledger.balances[mine.id] ?? 0;
    const ch = edit ? changeLine(h, mine, before, after) : null;
    if (ch) { afterLeft = 'Change'; line = ch; } else line = standingLine(h, mine, after);
  }

  const segments: SplitSegment[] = h.groups.map((g) => ({
    groupId: g.id,
    name: nameOf(h, g),
    tone: tone(g),
    share: shares[g.id] ?? 0,
    out: draft.split.out.includes(g.id),
  }));

  // A phone (or narrow window) at an accessibility text size; the desk popover keeps its own layout.
  const large = largeText && !pop;
  const ctaLabel = exact?.problem ? 'Check the share' : error === 'save' ? 'Try again' : amount <= 0 ? 'Type an amount' : edit ? 'Save changes' : `Add ${money(amount)}`;
  const editShares = amount > 0 && active.length > 1 ? () => exact ? changeSplit() : startExact(active[0].id) : undefined;

  // The split bar's labels grow up to TEXT_CAP.label, so the bar grows with them.
  const barH = large ? Math.round(44 * Math.min(fontScale, TEXT_CAP.label)) : pop || screenH < 740 ? 50 : 54;
  const split = (
    <>
      <SplitHeading title={rhead.left} hint={rhead.right} onAction={rhead.onRight}
        editing={!!exact} problem={exact?.problem} onToggle={editShares} />
      <SplitBar segments={segments} currency={cur} focusId={exact?.id ?? null} height={barH}
        showKnobs={amount > 0 && !exact} onToggle={exact ? startExact : toggleGroup} onExact={startExact}
        onShares={(s) => changeSplit({ ...draft.split, custom: s, customFor: amount })} />
      <AfterRow left={afterLeft} lead={line.lead} strong={line.strong} />
      {error ? (
        <Banner kind="bad" icon={<Warn size={20} color={c.bad} />}>
          {error === 'save'
            ? <BannerText kind="bad" strong="Couldn’t save just now." rest={`Your ${edit ? 'change' : 'expense'} is still here, and nothing was ${edit ? 'saved' : 'added'} twice.`} />
            : <BannerText kind="bad" strong="This can’t be saved." rest={error} />}
        </Banner>
      ) : null}
    </>
  );
  const ctaSpoken = ctaLabel === 'Try again'
    ? `Try again, ${edit ? 'save changes' : 'add'} ${money(amount)}`
    : ctaLabel === 'Save changes' ? `Save changes, ${money(amount)}` : ctaLabel;
  const cta = (
    <CTA variant={edit ? 'primary' : 'add'} label={ctaLabel} disabled={!canSave} onPress={save}
      accessibilityLabel={ctaSpoken}
      right={pop && canSave && !edit ? <Kbd paper label="↵" /> : undefined} />
  );
  const receipt = (
    <Receipt tone={t} desk={pop}>
      {split}
      {cta}
      {pop ? <T style={{ textAlign: 'center', fontSize: 12.5, fontFamily: fonts.medium, color: c.ink2 }}>Type the amount, Tab to the note, Enter to {edit ? 'save' : 'add'}.</T> : null}
    </Receipt>
  );

  // ---------- sentence ----------

  const wordSize = pop ? 24 : screenH < 740 ? 26 : 30;
  const lineStyle = { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: pop ? 44 : wordSize > 26 ? 52 : 46, flexWrap: 'wrap' } as const;
  const sentenceText: TextStyle = { fontFamily: fonts.display, fontSize: wordSize, lineHeight: wordSize * 1.18, letterSpacing: -wordSize * 0.02, color: t.ink };
  const contentW = (pop ? 420 : Math.min(screenW, isWeb ? 560 : screenW)) - 44;
  const amtBase = large ? 48 : pop ? 56 : screenH < 740 ? 66 : 84;
  // The amount is sized for the width with the system text size included (up to a cap), then drawn at exactly that size.
  const amtSize = amountSize(cappedSize(amtBase, fontScale, TEXT_CAP.display), contentW, formatMoney(amount, cur, { symbol: false }));
  const payerName = personName(h, draft.payerId);
  const payerOpen = panel === 'payer';
  const catOpen = panel === 'category' || panel === 'newcat';

  const payerLine = (
    <View style={lineStyle}>
      <Word color={t.ink} size={wordSize} open={payerOpen} onPress={() => { haptic.tick(); setPanel(payerOpen ? null : 'payer'); }}
        accessibilityLabel={`Paid by ${payerName}. ${payerOpen ? 'Close the list' : 'Change'}`}
        leading={<Avatar initials={initials(h, draft.payerId)} tone={t} ink size={pop ? 32 : 38} />}>
        {payerName}
      </Word>
      <T maxFontSizeMultiplier={TEXT_CAP.sentence} style={sentenceText}>paid</T>
    </View>
  );
  const amountView = (
    <Press noScale onPress={() => { if (changeSplit() && catOpen) setPanel(null); }} style={{ alignSelf: 'flex-start', marginTop: pop ? 2 : 4, marginBottom: 2 }}
      accessibilityLabel={`Amount ${money(amount)}${edit && original && amount !== original.amount ? `, was ${money(original.amount)}` : ''}. Type to change`}>
      <BigAmount cents={amount} currency={cur} size={amtSize} scaled color={t.ink} caret={!exact && !noteEditing && panel !== 'newcat'} typed={draft.input} />
    </Press>
  );
  const wasLine = edit && original && amount !== original.amount ? (
    <T style={{ fontFamily: fonts.semibold, fontSize: 15, color: t.ink, opacity: 0.75, marginTop: -2 }}>
      was <T style={{ fontFamily: fonts.semibold, fontSize: 15, color: t.ink, textDecorationLine: 'line-through' }}>{money(original.amount)}</T>
    </T>
  ) : null;
  const categoryLine = (
    <View style={lineStyle}>
      <T maxFontSizeMultiplier={TEXT_CAP.sentence} style={sentenceText}>for</T>
      {/* The guessed category is what gets saved, so it reads as chosen, not as a faded hint. */}
      <Word color={t.ink} size={wordSize} open={catOpen}
        onPress={() => { if (changeSplit()) { haptic.tick(); setPanel(catOpen ? null : 'category'); } }}
        accessibilityLabel={`Category: ${what}. ${catOpen ? 'Close the list' : 'Change'}`}
        leading={draft.title.trim() ? undefined : <CategoryIcon category={draft.category} size={pop ? 22 : 26} color={t.ink} />}>
        {what}
      </Word>
    </View>
  );
  const sentence = (
    <View>
      {payerLine}
      {amountView}
      {wasLine}
      {categoryLine}
    </View>
  );

  // ---------- rows ----------

  const noteLine = (
    <NoteLine tone={t} value={draft.note} onChange={(note) => set((d) => ({ ...d, note }))} editing={noteEditing} setEditing={setNoteEditing}
      inputRef={noteRef} hint={pop ? 'Tab' : undefined} onSubmit={isWeb ? save : undefined} />
  );

  const activePeople = h.people.filter((p) => !p.archived || p.id === draft.payerId);
  const people = [...activePeople.filter((p) => p.id === h.youId), ...activePeople.filter((p) => p.id !== h.youId)];
  const peopleRow = (
    <ChipRow label="Who paid">
      {people.map((p) => {
        const on = p.id === draft.payerId;
        const pt = tone(groupOfPerson(h, p.id));
        return (
          <TChip key={p.id} tone={t} on={on} label={personName(h, p.id)} accessibilityLabel={`${personName(h, p.id)} paid`}
            leading={<PersonDot fill={pt.band} ring={on ? t.band : t.ink} />}
            onPress={() => { haptic.tick(); set((d) => ({ ...d, payerId: p.id })); }} />
        );
      })}
    </ChipRow>
  );

  const reasonRow = (
    <ChipRow label="Why the change">
      {REASONS.map((r) => (
        <TChip key={r} tone={t} label={r} on={draft.reason === r} accessibilityLabel={`Reason: ${r}`}
          onPress={() => { haptic.tick(); set((d) => ({ ...d, reason: d.reason === r ? null : r })); }} />
      ))}
    </ChipRow>
  );

  const suggestionRow = (
    <ChipRow label="Recent expenses">
      {suggestions.map((s) => (
        <TChip key={s.key} tone={t} on={draft.sugKey === s.key} label={s.label} amount={formatMoney(s.amount, cur, { fraction: 'auto' })}
          accessibilityLabel={`${s.label}, ${money(s.amount)}`} onPress={() => pickSuggestion(s)} />
      ))}
    </ChipRow>
  );

  const showSuggestions = suggestions.length > 0 && (draft.input === '' || draft.sugKey !== null);
  const dateRow = <DateRow tone={t} date={draft.date} onPick={(date, stayOpen) => { haptic.tick(); set((d) => ({ ...d, date })); if (!stayOpen) setPanel(null); }} />;

  const grid = <CategoryGrid tone={t} value={draft.title.trim() ? null : draft.category} custom={!!draft.title.trim()} compact={pop} large={large}
    onPick={pickCategory} onNew={() => { setNewCat(draft.title); setPanel('newcat'); }} />;
  const newField = <NewCategory tone={t} value={newCat} onChange={setNewCat} onDone={commitNewCategory} onBack={() => setPanel('category')} />;

  const head = (
    // At the accessibility sizes the title gives its row to Cancel and the date; the sheet keeps it as its spoken label.
    <SheetTop title={large ? '' : edit ? 'Edit expense' : 'New expense'} tone={t} onCancel={() => close()} date={draft.date}
      dateOpen={panel === 'date'} onDate={() => { haptic.tick(); setPanel(panel === 'date' ? null : 'date'); }} desk={pop} />
  );

  if (pop) {
    let row: ReactNode = null;
    if (panel === 'date') row = dateRow;
    else if (panel === 'payer') row = peopleRow;
    else if (panel === 'category') row = grid;
    else if (panel === 'newcat') row = newField;
    else if (edit && details) row = reasonRow;
    else if (suggestions.length) row = suggestionRow;
    return (
      <View>
        {head}
        <View style={{ paddingHorizontal: 24, paddingTop: 6 }}>
          {sentence}
          {details ? <View style={{ marginTop: 10 }}>{noteLine}</View> : null}
          {row ? <View style={{ marginTop: 12 }}>{row}</View> : null}
        </View>
        {receipt}
      </View>
    );
  }

  let slot: ReactNode;
  if (panel === 'date') slot = dateRow;
  else if (panel === 'payer') slot = peopleRow;
  else if (!isWeb && details && (catOpen || noteEditing)) slot = noteLine;
  else if (edit && details) slot = reasonRow;
  else if (showSuggestions) slot = suggestionRow;
  else slot = !isWeb && details ? noteLine : null;

  // Keep the web note in one position while picker and suggestion rows change.
  const rows = isWeb ? <View style={{ gap: 12 }}>{details ? noteLine : null}{slot}</View> : slot;

  const keypadArea = panel === 'category' ? <View style={{ paddingHorizontal: 10, paddingTop: 6 }}>{grid}</View>
    : panel === 'newcat' ? <View style={{ paddingHorizontal: 10, paddingTop: 6 }}>{newField}</View>
    : null;

  if (pinsKeypad(large, screenH)) {
    const picking = panel === 'category' || panel === 'newcat';
    return (
      <View style={{ flex: 1 }}>
        {head}
        <SheetScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
          <View style={{ paddingHorizontal: 22, paddingTop: 6 }}>
            {payerLine}
            {wasLine}
            {categoryLine}
            {picking ? <View style={{ marginTop: 12 }}>{panel === 'category' ? grid : newField}</View> : null}
            {rows ? <View style={{ marginTop: 12 }}>{rows}</View> : null}
          </View>
          <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 22, backgroundColor: c.bg, gap: 12 }}>{split}</View>
        </SheetScrollView>
        {picking ? null : (
          <View style={{ paddingHorizontal: 12, paddingTop: 4, borderTopWidth: 1, borderTopColor: alpha(t.ink, 0.12) }}>
            <View style={{ paddingHorizontal: 10 }}>{amountView}</View>
            <Keypad onKey={(k) => onKey(k as Key)} color={t.ink} height={52} allowDot={currencyDigits(cur) > 0} />
          </View>
        )}
        <Receipt tone={t}>{cta}</Receipt>
      </View>
    );
  }

  // Short screens (a phone in landscape): everything scrolls, with a keypad of fixed height, so
  // the keypad and Save are never cut off.
  if (isShortSheet(screenH) || cramped === screenH) {
    // Keep Add pinned in portrait only if the receipt leaves room for the four keypad rows.
    const pinned = !isShortSheet(screenH) && scrollReceipt !== screenH;
    return (
      <View style={{ flex: 1 }}>
        {head}
        <SheetScrollView style={{ flex: 1, minHeight: 1 }} contentContainerStyle={{ paddingBottom: 12 }} keyboardShouldPersistTaps="handled"
          onLayout={(e) => {
            const room = e.nativeEvent.layout.height;
            if (pinned && room > 0 && room < 4 * SHORT_KEY_HEIGHT + 8) setScrollReceipt(screenH);
          }}>
          <View style={{ paddingHorizontal: 22, paddingTop: 6 }}>
            {sentence}
            <View style={{ marginTop: 12 }}>{rows}</View>
          </View>
          <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
            {keypadArea ?? <Keypad onKey={(k) => onKey(k as Key)} color={t.ink} height={SHORT_KEY_HEIGHT} allowDot={currencyDigits(cur) > 0} />}
          </View>
          {pinned ? null : receipt}
        </SheetScrollView>
        {pinned ? receipt : null}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {head}
      <View style={{ paddingHorizontal: 22, paddingTop: 6 }}>
        {sentence}
        <View style={{ marginTop: 12 }}>{rows}</View>
      </View>
      <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', justifyContent: panel === 'category' || panel === 'newcat' ? 'flex-start' : 'flex-end', paddingHorizontal: 12, paddingTop: 8 }} onLayout={(e) => {
        const room = e.nativeEvent.layout.height;
        setMidH(room);
        if (!panel && room > 0 && room < 4 * SHORT_KEY_HEIGHT + 8) setCramped(screenH);
      }}>
        {keypadArea ?? <Keypad onKey={(k) => onKey(k as Key)} color={t.ink} height={keyHeight(screenH, midH)} allowDot={currencyDigits(cur) > 0} />}
      </View>
      {receipt}
    </View>
  );
}

// ---------- category picker ----------

function CategoryGrid({ tone: t, value, custom, onPick, onNew, compact, large }: {
  tone: GroupTone; value: Category | null; custom: boolean; onPick: (c: Category) => void; onNew: () => void; compact?: boolean; large?: boolean;
}) {
  const h = compact ? 56 : 66;
  // At the accessibility sizes each category is a full-width row, icon beside its name.
  const cell = large
    ? { flexBasis: '100%', minHeight: 56, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 12 } as const
    : { flexBasis: '30%', flexGrow: 1, height: h, borderRadius: 16, alignItems: 'center', justifyContent: 'center', gap: 5 } as const;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Category" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {CATEGORIES.map((cat) => {
        const on = value === cat;
        return (
          <Press key={cat} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={categoryLabel(cat)} onPress={() => onPick(cat)}
            style={[cell, { backgroundColor: on ? t.ink : alpha(t.ink, 0.09) }]}>
            <CategoryIcon category={cat} size={22} color={on ? t.band : t.ink} />
            <T style={{ fontFamily: fonts.semibold, fontSize: 13.5, color: on ? t.band : t.ink }}>{categoryLabel(cat)}</T>
          </Press>
        );
      })}
      <Press accessibilityRole="radio" accessibilityState={{ checked: custom }} accessibilityLabel="New category: type your own name" onPress={onNew}
        style={[cell, custom ? { backgroundColor: t.ink } : { borderWidth: 1.5, borderColor: alpha(t.ink, 0.35) }]}>
        <Plus size={22} color={custom ? t.band : t.ink} />
        <T style={{ fontFamily: fonts.semibold, fontSize: 13.5, color: custom ? t.band : t.ink }}>New category</T>
      </Press>
    </View>
  );
}

function NewCategory({ tone: t, value, onChange, onDone, onBack }: {
  tone: GroupTone; value: string; onChange: (v: string) => void; onDone: () => void; onBack: () => void;
}) {
  const { escape } = useSheet();
  return (
    <View style={{ gap: 10 }}>
      <T style={{ fontFamily: fonts.semibold, fontSize: 14, color: t.ink }}>Name it</T>
      <View style={{ minHeight: 48, borderRadius: 14, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: alpha(t.ink, 0.09) }}>
        <TextInput value={value} onChangeText={onChange} autoFocus placeholder="Pizza night" placeholderTextColor={alpha(t.ink, 0.55)} maxLength={40}
          accessibilityLabel={isWeb ? 'Name it: category name' : 'Category name'} returnKeyType="done" onSubmitEditing={onDone}
          onKeyPress={isWeb ? (e) => forwardSheetInputKey(e, escape) : undefined}
          style={[{ minHeight: 48, fontFamily: fonts.semibold, fontSize: 18, color: t.ink, paddingVertical: 0 }, isWeb ? ({ outlineStyle: 'auto' } as object) : null]} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TChip tone={t} on label="Done" onPress={onDone} />
        <TChip tone={t} label="Back to categories" onPress={onBack} />
      </View>
    </View>
  );
}
