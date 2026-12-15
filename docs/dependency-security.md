# Dependency security

Last checked: 2026-12-13, using npm's advisory database.

Audit the root workspace and each standalone lockfile separately. The app,
server container, and Firebase Functions can install independently, so fixing
only the root lockfile does not cover every build.

## Current fixes

- Removed the unused `update` package, which pulled in vulnerable legacy
  template and task tooling, including prototype-pollution vulnerabilities.
- Updated pinned glob to 14.0.9 and minimatch to 11.0.13 to address traversal,
  ignore-pattern, pattern-compilation, and escaping advisories.
- Updated protobufjs to 7.6.6 and fast-xml-parser to 5.12.1 for malformed-input
  and resource-exhaustion fixes. See the
  [protobufjs advisory](https://github.com/advisories/GHSA-vr58-973w-rrxh).
- Updated tar to 8.1.8, websocket-driver to 0.8.3, and cross-spawn to ^7.1.1
  for archive-extraction, WebSocket, and Windows command-injection fixes.
- Updated css-what to 8.1.0 for selector injection and recursion fixes, and
  chromium-edge-launcher to 2.0.1 to remove its outdated rimraf dependency.
- Refreshed vulnerable standalone transitive dependencies and stale workspace
  resolutions. Retained Expo SDK 54, React Native 0.81.5, React 19.1.0,
  and Jest 30.

## Audit results

| Lockfile | Low | Moderate | High | Critical |
| --- | ---: | ---: | ---: | ---: |
| Root workspace | 0 | 0 | 0 | 0 |
| Standalone app | 0 | 0 | 0 | 0 |
| Standalone server | 0 | 0 | 0 | 0 |
| Firebase Functions | 0 | 0 | 0 | 0 |

Reproduce the full audits with `npm audit` at the root and
`npm audit --no-workspaces` inside app, server, and functions. The repository's
`audit=false` setting disables automatic install-time audits; explicit audit
commands still report findings.

## Verification

- Clean-directory npm ci dry runs passed for all four lockfiles, with scripts
  disabled. A complete clean root install and dependency import checks also
  passed with the pinned npm 10.8.2.
- App, server, and shared-package TypeScript checks passed.
- All 2,533 frontend tests passed; a focused Jest coverage run also passed.
- All 57 focused backend tests passed across authentication, transfers, sockets,
  ingestion, health checks, and Firebase integration. The full backend run was
  stopped after more than 13 minutes without a summary; it is not claimed as
  passing.
- Server production build and Expo web export passed.
- Dependency API smoke checks passed for CSS selection, globbing, coverage
  exclusion, WebSocket driver construction, and loading the updated parsers.
- Existing patch-package patches applied successfully.

The separate Functions build still fails on previously documented source/type
errors: undefined RAW_CSV_PREFIX, unused Plaid imports, and an incompatible Plaid
webhook request field. These are outside this dependency update.
