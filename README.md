# Switchy

Switchy is a local-first job scraping, AI matching, and application tracking app built with Next.js, TypeScript, Drizzle ORM (SQLite), and Shadcn UI.

## Quick Start (CLI)

Requires Node.js `24`:

```bash
npx @chandresh726/switchy@latest start
npx @chandresh726/switchy@latest status
npx @chandresh726/switchy@latest stop
npx @chandresh726/switchy@latest update
```

First start downloads and checksum-verifies the platform runtime (`darwin-arm64`, `linux-x64`, `linux-arm64`, `win32-x64`), installs Playwright Chromium, runs migrations, and serves on `http://127.0.0.1:6767`. See the [CLI documentation](packages/cli/README.md) for all commands (`logs`, `restart`, `doctor`, `startup`, staged updates).

- Support & bug reports: [GitHub Issues](https://github.com/Chandresh726/Switchy/issues)
- Published builds & changelogs: [GitHub Releases](https://github.com/Chandresh726/Switchy/releases)

## AI Provider Setup

AI features are optional and configured in **Settings**:

- **API providers**: Anthropic, OpenAI, Google Gemini, OpenRouter, Cerebras, Groq, NVIDIA (NIM), and custom OpenAI-compatible endpoints. API keys and custom headers are encrypted in local SQLite using `encryption.secret`. Custom endpoints default to automatic `/models` discovery with optional manual model IDs.
- **Local CLI providers**: Codex CLI (`codex`) and OpenCode (`opencode`) reuse their existing local CLI authentication; Switchy stores no credentials for them. Executable path overrides autosave per provider.
- **Refreshing catalogs**: Use **Refresh models** in Settings after signing into a local CLI externally or updating credentials. Failed refreshes keep existing configuration intact.

## Source Development

### Prerequisites

- Node.js `24` (`>=24 <25`)
- `pnpm` (`12.23.0` via Corepack)
- Native build tools for `better-sqlite3`
- macOS `12+` for native job-match notifications (`pnpm dev` / `pnpm start` build the headless helper automatically; other platforms report notifications as unavailable)

### Commands

```bash
pnpm install
pnpm dev              # Local dev server on http://127.0.0.1:3000 (auto-migrates DB)
pnpm build            # Production build
pnpm start            # Production server on http://127.0.0.1:6767 (auto-migrates DB; PORT overrides the port)
```

Verification and tooling:

| Command | Purpose |
| --- | --- |
| `pnpm verify` | Root lint, typecheck, deadcode, tests, CLI check/build, audit, and production build |
| `pnpm verify:all` | `pnpm verify` plus `landing:verify` and `video:verify` |
| `pnpm distribution:verify` | CLI typecheck/build plus distribution and local-layout unit tests |
| `pnpm test:run` | Run unit, integration, and UI Vitest projects once (`test:unit`, `test:integration`, `test:ui`, `test:coverage`) |
| `pnpm db:generate` / `pnpm db:migrate` / `pnpm db:studio` | Generate, apply, or inspect Drizzle SQLite migrations |
| `pnpm runtime:package` | Package standalone runtime for the current platform |
| `pnpm release:version <patch\|minor\|major\|x.y.z>` | Bump the single release version in `packages/cli/package.json` |

Switchy intentionally binds to `127.0.0.1` only; it is not a LAN or internet-facing service.

## Code Map & Guardrails

- **Authoritative code & config**:
  - Database schema & migrations: [lib/db/schema.ts](lib/db/schema.ts), [drizzle/](drizzle/), [drizzle.config.ts](drizzle.config.ts)
  - API routes & shared Zod contracts: [app/api/](app/api/), [lib/api/contracts/](lib/api/contracts/)
  - AI providers, local CLI adapters & runtime: [lib/ai/](lib/ai/)
  - Scrapers & durable SQLite work queue: [lib/scraper/](lib/scraper/)
  - Local state layout, backup & restore: [lib/state/](lib/state/)
  - Scheduler host integration: [lib/jobs/scheduler-host.ts](lib/jobs/scheduler-host.ts), [scripts/scheduler-host.ts](scripts/scheduler-host.ts)
  - CLI package & CI/release workflows: [packages/cli/](packages/cli/), [.github/workflows/](.github/workflows/)
  - Verification configs: [eslint.config.mjs](eslint.config.mjs), [knip.jsonc](knip.jsonc), [vitest.config.mts](vitest.config.mts)
- **Contributor & agent guardrails**:
  - Use `pnpm` exclusively (never `npm` or `yarn`).
  - Keep automated/agent checks bounded: never start long-running servers (`pnpm dev`, `pnpm start`, `pnpm db:studio`); run `pnpm verify`, `pnpm verify:all`, or `pnpm distribution:verify`.
  - Migrations are schema-generated and append-only: edit `lib/db/schema.ts`, then run `pnpm db:generate` and `pnpm db:migrate`. Never hand-write raw SQL migrations.
  - Keep test data isolated: integration tests run against temporary SQLite databases (and `SWITCHY_HOME` overrides `~/.switchy` for isolated installs). Production modules must not import `@test/*`.

## Data Storage & Encryption Secret

All local state stays under `~/.switchy/` (overridable via absolute `SWITCHY_HOME`; no `.env` required):

- `data/development/` and `data/production/` — each holds `switchy.db`, `uploads/`, and `encryption.secret`
- `app/versions/` — installed CLI runtimes
- `runtime/`, `logs/`, `cache/`, `update-snapshots/` — process metadata, logs, browser/download caches, and rollback snapshots

Back up `encryption.secret` alongside `switchy.db`. Losing `encryption.secret` means stored provider API keys cannot be decrypted and must be re-entered.

## Backup, Recovery & Health

Store snapshots outside the repository and outside `~/.switchy`:

```bash
pnpm state:backup -- --environment production --output ~/switchy-backups/production-backup
pnpm state:backup:verify -- --from ~/switchy-backups/production-backup
```

`state:backup` uses SQLite's online backup API, copies `uploads/` and `encryption.secret` (when present), and verifies checksums and SQLite integrity (aborting if a concurrent DB write occurs).

Stop `pnpm dev` or `pnpm start` before restoring:

```bash
pnpm state:restore -- --environment production --from ~/switchy-backups/production-backup --replace
```

`state:restore` validates the snapshot, stages it, saves an automatic rollback snapshot under `~/.switchy/update-snapshots/`, and requires `--replace`. Use `development` in place of `production` for development state.

Local health endpoints (no secrets or raw errors exposed):

- `GET /api/health/live` — process liveness
- `GET /api/health/ready` — `200` when SQLite, scheduler startup, and queue recovery are ready (`503` otherwise)
- `GET /api/health/runtime` — sanitized queue age, expired leases, and subsystem status

## Scheduler Host (Source Checkouts)

```bash
pnpm scheduler:host            # Show status
pnpm scheduler:host install    # Install LaunchAgents
pnpm scheduler:host sync       # Sync LaunchAgents
pnpm scheduler:host uninstall  # Remove LaunchAgents
```

`scripts/scheduler-host.ts` manages macOS LaunchAgents for source checkouts. Installed CLI runtimes manage login startup via `switchy startup enable|disable|status` or **Settings**.

## Release Workflow

The Windows beta workflow builds `vX.Y.Z-beta.N` tags. A beta-capable CLI can install one explicitly with `switchy start --app-version X.Y.Z-beta.N`. Regular update discovery stays on stable releases.

`packages/cli/package.json` is the single source of truth for the release version (the private root `package.json` must not define `version`). Releases are append-only—never overwrite an existing tag, GitHub release, or npm version.

1. Bump version: `pnpm release:version patch` (or `minor`, `major`, or an exact `X.Y.Z`).
2. Run `pnpm verify:all` (and optionally `pnpm runtime:package` + `node scripts/smoke-runtime.mjs` for a local runtime smoke test).
3. Merge to `main` and wait for the `main` [CI workflow](.github/workflows/ci.yml) to pass.
4. Create and push the matching stable tag `vX.Y.Z`.
5. [`.github/workflows/release.yml`](.github/workflows/release.yml) validates the tag on `main` and green CI, builds and smoke-tests runtimes (`linux-x64`, `linux-arm64`, `darwin-arm64`, `win32-x64`), packs `@chandresh726/switchy`, creates `switchy-manifest.json` (`node scripts/create-release-manifest.mjs`), publishes the immutable GitHub release, verifies published assets (`node scripts/verify-published-release.mjs assets`), and publishes/verifies npm via OIDC trusted publishing when `NPM_TRUSTED_PUBLISHING_READY` is `true`.

## License

Switchy is available under the [MIT License](LICENSE). See also [packages/cli/LICENSE](packages/cli/LICENSE) and [demo-video/MUSIC-LICENSE.md](demo-video/MUSIC-LICENSE.md).
