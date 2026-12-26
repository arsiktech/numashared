# Numa Shared

Current implementation: the Expo app in [`app/`](app/README.md) is the current
client. The SwiftUI app in `ios/` is legacy compatibility code; its UI gates do
not verify Expo. See the [verification map](docs/CI.md).

> This public repository is a snapshot of Numa Shared's private development
> repository, published without its history. Release evidence, progress logs,
> review receipts and internal planning links are not included. Development
> continues here in public.

Native iPhone app for household expenses: who paid, who benefited, and who owes
whom. It records repayments made elsewhere and **never moves money**.

- Website: <https://adept-camel-457.convex.site>
- Status: private TestFlight beta (iOS 26 and later). Not yet on the App Store.
- Numa Pro, the personal-capital app, is a separate product with its own
  repository and backend.

## How it fits together

| Path | What it is |
| --- | --- |
| `app/` | Current Expo client for iPhone, Android and web ([app/README.md](app/README.md)) |
| `NumaSharedCore/` | Foundation-only ledger: integer money, allocation, append-only events, reducer, wire format ([docs/CORE.md](docs/CORE.md)) |
| `NumaSharedSync/` | GRDB/SQLite persistence, offline outbox, sync coordinator, Convex transport ([docs/PERSISTENCE.md](docs/PERSISTENCE.md)) |
| `ios/NumaShared/` | Legacy SwiftUI app, unit tests and UI journeys |
| `convex/` | Convex backend: validates and sequences events, identity, invites, push, web pages ([docs/IDENTITY.md](docs/IDENTITY.md), [docs/WEB.md](docs/WEB.md)) |
| `web-home/` | Source of the website home page, the pages beside it and the sitemap, built into `convex/lib/homePage.generated.ts` |
| `contracts/` | Cross-language contracts checked by tests |
| `scripts/` | Local gates, release tooling and their contract tests ([scripts/README.md](scripts/README.md)) |
| `design/`, `DESIGN.md` | Approved interface direction and design system |
| `app-store/` | Store copy and screenshots |
| `docs/` | Subsystem contracts, privacy, push, CSV, account deletion, release runbook |

See [product requirements](PRODUCT.md), the [glossary](CONTEXT.md),
the [private-beta scope](GOAL_BRIEF.md) and [dated decisions](DECISIONS.md).
Subsystem contracts apply across both clients. Keep execution guidance private.

## Run the checks

Use the [CI commands](docs/CI.md) with the locked dependencies. See
[development](docs/DEVELOPMENT.md) for the native toolchain.

Run local Convex only through `scripts/convex-local.sh` or
`scripts/with-convex-local-e2e.sh` to isolate it from cloud deployments.

## Contributing and security

Issues and suggestions are welcome. Please do not include real household data,
balances or personal details in issues or pull requests. Report security problems
privately through the support address on the website, not in a public issue.

## License

Copyright © 2026 arsiktech. All rights reserved. The source is published so people
can read it and follow development; no license to copy, modify or redistribute it
is granted. Third-party components keep their own licenses, for example the
bundled fonts under OFL.
