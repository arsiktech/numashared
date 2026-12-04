# Numa Shared private-beta work sequence

September 12, 2026 beta sequence. The [goal brief](../GOAL_BRIEF.md) defines
the outcome. The private work items hold detailed acceptance.

| Issue | Smallest complete outcome | Prerequisite |
| --- | --- | --- |
| ARS-111 | Lock contract; retire obsolete master prompts | Owner interview |
| ARS-112 | Native iOS 26+ support and minimum-runtime proof | ARS-111 |
| ARS-113 | Stable group ownership and safe replay | ARS-111; lifecycle answer |
| ARS-114 | Authorized, topology-aware backend operations | ARS-113 |
| ARS-115 | Lossless offline/promotion/account integration | ARS-114 |
| ARS-116 | Complete group-first expense/repayment journey | ARS-115 |
| ARS-117 | Approved playful orb-led Home and native motion | ARS-112, ARS-116; visual choice |
| ARS-118 | Reviewed, verified private-beta delivery | ARS-117; delivery authority |

Finish each issue's review and scoped commit before its successor. Continue
independent compatibility work while a dependent decision waits. Use the
approved [design](../DESIGN.md) and the [verification policy](../GOAL_BRIEF.md#5-cost-and-verification).

## Final candidate and delivery

- [ ] Resolve acceptance and material Standards/Spec findings.
- [ ] Follow the [verification map](CI.md) for Expo and run full P5 for the legacy
  Swift candidate, including its pinned runtimes and clean source checks.
- [ ] Refresh build floor, configuration names, signing and dependency closure;
  inspect the signed archive/IPA and record source/hashes.
- [ ] Verify the named production operation and the intended private audience.
  Confirm the membership of **Numa Shared Internal** before any assignment to it.
- [ ] Perform only authorized deployment and synthetic production smoke.
- [ ] Upload the inspected version/build; separately verify processing and access.
- [ ] Observe tester acceptance/install/cold launch and applicable physical auth,
  multi-user sync, offline, privacy, push/deep-link journeys.
- [ ] Push scoped source and update one ship report linking evidence and limits.

Follow the [release procedure](RELEASE.md) and [review gate](REVIEW-GATE.md).
The beta excludes public TestFlight, general App Store-draft work and submission.
ARS-20/ARS-27 and older receipts cover earlier candidates.
