# Numa Shared

<!-- impeccable:product-schema 1 -->

## Platform

ios

## Users

Flatmates sharing ongoing household costs. A budget group is one to six people
who pay as one (a single person, a couple, a family). People enter purchases;
their group owns the balance. Separate debts within a group are outside the
first release.

## Product Purpose

Show exactly which budget group owes another group, how much, and why. Replace
the household spreadsheet's expense and repayment workflow, not the bank.

## Operating Context

- Shared bills such as rent, internet, electricity, and water are commonly split
  50/50 between two groups, rather than equally between every individual.
- A group may pay for a purchase that benefits only another group.
- Restaurant purchases can allocate the amount actually owed by each group.
- People record repayments made elsewhere; Numa Shared never moves money.

## Capabilities and Constraints

- One expense flow records who paid and who benefited. Shared and personal
  expenses are split presets, not separate ledger systems.
- Payments, allocated shares, and recorded repayments determine group balances.
- Departure and account erasure preserve existing debts and their group ownership.
- Confirm each household's currency explicitly and format amounts by locale.
  Foreign entry and conversion are outside this beta.
- Preserve visible corrections, offline recovery, account isolation and existing data.
- The first release is for iPhone on iOS 26 or later, in English.
- First release: polished, free private beta delivered to the owner only. Pricing
  follows household feedback; no wider tester access is authorized here.
- No pooled-money account, bank connection, spending-limit planner, or subscription
  system in this release.
- Use the approved shared-table direction in [DESIGN.md](DESIGN.md).

## Brand Commitments

The tactile orb is the signature interaction. Keep the app **fun, colorful and
social** through vibrant group identities and purposeful motion. Make debt
direction and amounts explicit.

## Product Principles

1. Make the balance and its explanation obvious.
2. Make everyday entry quick; keep advanced splitting secondary.
3. Preserve trust through visible history and explicit repayment recording.
4. Give every gesture an equally capable tap path.
5. Validate recurring household usefulness before adding monetization or automation.

## Accessibility & Inclusion

Support VoiceOver, Dynamic Type, Reduce Motion, and Reduce Transparency. Identity
must remain understandable without color. Motion should explain and respond,
never delay financial entry or conceal an action.

## Evidence on Hand

The September 12, 2026 owner interview and read-only spreadsheet review informed
these workflows. Keep real household rows out of Git, Linear and test fixtures.
