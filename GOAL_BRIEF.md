# Numa Shared private-beta brief

The September 12, 2026 owner interview set the private-beta scope. [PRODUCT.md](PRODUCT.md)
defines the product. The selected private work item defines its implementation
scope and acceptance. Keep execution guidance and evidence private.

## 1. Outcome and plan

Deliver the free, English iPhone beta for iOS 26 and later. Preserve useful
existing features. The October 1 assumption-audit repairs establish neither
redesign acceptance nor production or distribution authority.

## 2. Definition of done

The ship report links source, verification and evidence for each stage:

1. Group setup, equal and exact splits, purchases paid for another group,
   explainable balances/history and recorded external repayments.
2. The approved [design](DESIGN.md) and rendered accessibility and motion checks.
3. Local-first entry, person-specific invites and claims, ownership, Sign in
   with Apple, offline outbox recovery, correction, export, erasure and account
   isolation preserved through the affected journeys. Check that authored-text
   erasure survives replay and export.
4. Independent review as required by the [review gate](docs/REVIEW-GATE.md).
   Use the [verification map](docs/CI.md) for Expo. For the legacy Swift lane,
   run the full P5 matrix on a clean immutable candidate descended from `main`,
   including genuine iOS 26 proof and the established higher-runtime coverage.
5. The named authorized deployment and synthetic production smoke, inspected
   signed artifact, matching upload and processing, and verified private access.
6. Intended-tester acceptance, installation and cold launch of that exact build
   on a physical iPhone, with applicable auth, sync, offline and privacy smoke.
7. Scoped source commits pushed and a concise private report of proof and limits.

Judge each issue against its own acceptance. Historical receipts do not verify
later candidates. This beta excludes public TestFlight and general App Store
draft work. Public release and final App Store submission remain human actions.

## 3. Preserved scope and exclusions

Protect existing data during implementation, including active singleton ledgers.
Avoid bulk identity replacement. Preserve opening balances, repeat/edit/void/restore,
repayment correction, activity/detail, English push copy, minimum-version
protection, and support/settings.

Exclude bank accounts, transfers and integrations, subscriptions, spending limits,
AI bookkeeping, FX, recurring services/reminders, analytics infrastructure, widgets,
App Intents, Notification Service Extensions, PDF statements, new refund kinds,
Contacts access, a custom release domain and separate debts within a group.

## 4. Owner decision gates

- Departure and erasure preserve historical debt attribution.
- Use the approved interface-v2 direction in [DESIGN.md](DESIGN.md). Design
  approval and implementation evidence establish separate milestones.
- Deliver only to the owner. Verify the owner's TestFlight identity and Numa
  Shared target before assignment. Existing group membership alone cannot
  establish the intended audience.

## 5. Cost and verification

The former numeric caps and 90-minute issue window are retired.

Use existing authorization for in-scope implementation, review, verification,
scoped commits, push and named deployment. Keep one active builder per issue and
one owner per check. Stop the affected action when authority is missing,
conditions are unsafe or an external dependency blocks it. Continue independent
authorized work and preserve unrelated changes.

Choose checks by risk and keep cumulative evidence. Reuse it only after comparing
affected source, dependencies and configuration. Change strategy after two
equivalent failures.
Resolve related findings together and review the stable diff without weakening
checks. Render affected UI and accessibility journeys on the affected client.

Follow the [review gate](docs/REVIEW-GATE.md) for independent review and required
reruns when executable inputs change. Existing verification authority covers
required reruns. Reuse compatible dependencies, simulators and DerivedData.
Skip unrequested design variation or approval rounds.

Use the [release procedure](docs/RELEASE.md) for authorized operations. New spend,
destructive or data changes, credential changes, expanded audiences and unresolved
owner-only choices require an owner decision. Keep privacy, security and release
gates intact.

## 6. References and baseline

The durable contracts are in [docs](docs/). Historical planning started at
`dfa11eb561b7b84d1b99df92c3845e57df7bd690` on `v1-ship`, with P0–P4 at
`4d3a46150030644002f8e36948892c8969d1325a`. ARS-112 lowered the original iOS 27
floor to iOS 26 in `6cbae7f`.
