# Continuous integration

See the [CI workflow](../.github/workflows/ci.yml) for the app, backend and Swift
package commands.

Never add a self-hosted runner: this repository is public, so pull requests from
forks would run code on it.

## Android

Android uses Expo prebuild-on-demand, not a committed native project. See
[Android release](ANDROID.md) for local signing, isolated emulator QA and the
remaining Google Cloud, Firebase and Play Console setup.

## Verification by implementation

For the [Expo app](../app/README.md), the app and backend jobs cover source,
native configuration and simulated sync. Collect rendered evidence for affected
Expo web and native journeys separately from CI.

`./scripts/phase-gate.sh P5` is the legacy Swift compatibility matrix. It targets
`ios/NumaShared/NumaShared.xcodeproj`, not `app/ios/`. Its SwiftUI UI suites and
two-simulator sync gate remain local and need Xcode, the pinned iOS runtimes and
an isolated local Convex backend. See [development](DEVELOPMENT.md) and
[script contracts](../scripts/README.md). Keep these checks for legacy/wire
compatibility; do not present them as Expo release verification.
