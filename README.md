# reika-ci

Shared CI building blocks: reusable GitHub Actions workflows, composite actions, test kit and configs.
A project keeps a short `ci.yml` and its own test map, and calls a pinned version of this repo.

## Layout
- `.github/workflows/` reusable workflows (`on: workflow_call`), grouped by prefix: `shared-*`, `node-*`, `wp-*`, `contract-*`.
- `actions/<stack>/<name>/action.yml` composite actions: `shared/`, `node/`, `wp/`.
- `packages/testkit/` browser test harness and shared checks (accessibility, touch targets, hidden controls, design tokens, hard-coded text, privacy probe, performance budget).
- `configs/` lint presets, PHPCS rules, Lighthouse budgets, axe rules, test-map JSON schema.
- `docs/` one page per stack and how to adopt.

## Principles
- Small change, small test: pull requests run the tests of the parts they touch plus a smoke set; core changes run everything; the full suite runs nightly.
- No secrets, hostnames, runner names or project details in this repository. Callers pass them as inputs or secrets.
- Callers pin a tag (`@v1`); Dependabot proposes updates.

## Gates
Ratchet gates for legacy repos: each gate compares the BASE ref with the HEAD and fails only when a metric gets worse. Existing debt does not turn CI red on day one; it can only shrink.

CSS (`css-gates.yml`): stylelint violations per rule (`configs/stylelint/reika.cjs`), `!important` count, ID selectors, total bytes (slack 2048 by default). Table goes to the job summary.
Also: `raw_color` / `raw_px` (raw colour literals and px in declarations, counted like ics.org.vn `code-debt-check`; border/shadow px and custom-property definitions are exempt), `token_dup_new` (a new literal custom property whose value repeats another literal token: fails; a pure `var(--x)` alias is never a duplicate) and `token_unused_new` (a new custom property with no `var(--name)` in css/js/php: warns, fails with `strict_tokens: true`). Consumers pass `token_glob` for their token file, where raw values are allowed.
`booster_new` (owner 2026-11-28, boosters never): per selector key (selector minus its booster tokens: `#z_`, IDs in `:is/:where/:not`, repeated simple selectors, bare `html`/`body`/`:root` prefixes (qualified ones such as `body.page-id-1` are not boosters), weight-only `:is/:where`), any new or heavier booster fails whatever the totals do; narrowing an existing :is/:where argument list is not new (allowance = the base selector's boosters, used once); cleanup never fails.
```yaml
jobs:
  css:
    uses: askreikaco/reika-ci/.github/workflows/css-gates.yml@v1
    with:
      css_glob: 'css/**/*.css'
      # bytes_slack: 2048
      # runner: my-label   # default: vars.CI_RUNNER, then reika-ci
```

PHP (`php-gates.yml`): `php -l` on changed `*.php` files (hard fail), then PHPCS with WordPress-Coding-Standards 3.4.1 on the same files as a ratchet (error count must not rise).
```yaml
jobs:
  php:
    uses: askreikaco/reika-ci/.github/workflows/php-gates.yml@v1
    with:
      php_paths: '.'
```

Rules of the ratchet: a metric passes when head <= base. Bytes pass when growth is within `bytes_slack`. Metrics marked info are printed and never fail.

Exceptions: put a reasoned disable on the line before a deliberate `!important` (or other rule):
```css
/* stylelint-disable-next-line declaration-no-important -- imp: <reason> */
```
Excepted `!important` lines are not counted. A disable without a `-- <reason>` part fails the stylelint gate.

Planned, not yet in this repo: Knip (dead code), Lighthouse CI (budgets), Playwright (browser tests).

Node app (`node-app.yml`): install, optional lint, build, test. Inputs: `runner`, `node-version` (22), `working-directory` (.), `install-command` (npm ci), `lint-command` (empty = skip), `test-command` (npm test), `build-command` (empty = skip), `vitest-max-workers` (empty = unset; sets VITEST_MAX_WORKERS), `node-options` (empty = unset; sets NODE_OPTIONS). Job sets CI=true and a per-runner npm cache under RUNNER_TOOL_CACHE.
```yaml
jobs:
  ci:
    uses: askreikaco/reika-ci/.github/workflows/node-app.yml@v1
    with:
      # runner: my-label   # default: vars.CI_RUNNER, then reika-ci
      test-command: 'npm test'
```

DS strict (`ds-strict.yml`): on pull requests, checks only UI files changed vs the base (`git diff <base>...HEAD`), filtered by `paths`. Rules: `ds-strict-css` (stylesheet), `ds-strict-units` (hex colour, px/rem literal, inline numeric style), `ds-strict-carbon` (Carbon import of a component the DS exports), `ds-strict-shell` (own shell file or Carbon app-shell import), `ds-strict-class` (className not on `prefixes`; default `rds-,rk-,cds--`, plain-HTML apps can pass `rds-,rk-`). Ratchet: violations listed in `legacy` (JSON array of `{file, rule, text}`) pass, new ones fail, and entries that no longer occur are printed as "fixed, remove it". Other events print a notice and pass. Script: `scripts/ds-strict/check-ds-strict.mjs` (Node built-ins only; self-tests in `scripts/ds-strict/test/`, run in `self-test.yml`).
Checkout note: the guard script is read from this repo at the called workflow's own sha (`github.job_workflow_sha`) with no token, so this repo must stay public. For a private copy, fork it or pass a token.
```yaml
jobs:
  ds:
    uses: askreikaco/reika-ci/.github/workflows/ds-strict.yml@v1
    with:
      paths: 'app/src/**'            # comma-separated globs; default src/**
      legacy: 'ds-strict-legacy.json' # default
      prefixes: 'rds-,rk-,cds--'      # default; plain-HTML apps: 'rds-,rk-'
      # ds-dts: 'shared/ds-exports.d.ts'  # optional; default fetches @reika-ds/react dist/index.d.ts from the reika-ds release
      # ds-version: '0.5.1'           # default latest; any fetch failure warns and skips the carbon name rule
      # runner: my-label              # default reika-ci
```

Build and push image (`build-push-image.yml`): builds the image on the owner's PC build runner (`runner`, default `reika-pc-build`), pushes `image:<sha>` and a `buildcache` tag to GHCR (registry cache, `mode=max`, no provenance), and outputs `digest` and `image_ref` (`image@sha256:...`). Inputs: `image` (required, lowercase), `runner`, `fallback_runner` (empty = none; runs only if the primary build did not succeed; uses `reika-heavy image-build -- ...` when that CLI exists on the runner, else the buildx action), `context` (`.`), `dockerfile` (`Dockerfile`), `build_args` (newline list of KEY=VALUE), `timeout-minutes` (45). Guard: fails for fork pull requests and for any event other than push to the default branch or workflow_dispatch. Callers call it only on push to main. The droplet deploy pulls `image_ref`; it never builds.
```yaml
jobs:
  build:
    uses: askreikaco/reika-ci/.github/workflows/build-push-image.yml@v1
    permissions:
      contents: read
      packages: write
    with:
      image: ghcr.io/askreikaco/reika-mcp
      # fallback_runner: my-cloud-runner   # optional second runner
  deploy:
    needs: build
    runs-on: [self-hosted, reika-droplet]
    steps:
      - run: docker pull ${{ needs.build.outputs.image_ref }}
      # then restart the service with that image
```
Limit: if the primary runner is offline, the build stays queued (it never fails), so the fallback does not start. Keep the PC runner online or change `runner` for that run.

Runner: every reusable workflow takes `runner` (empty = `vars.CI_RUNNER`, then `reika-ci`). Private repos use the default; public repos may pass `runner: ubuntu-latest`.

Timeout: every reusable workflow takes `timeout-minutes` (number) and applies it to its jobs, so a hung job self-fails instead of sitting `in_progress`. Defaults keep each workflow's old cap so gates still fail fast: node-app 15, php-gates 15, bricks-json-gate 10, shared-leak-check 10, css-gates 10 (its `uploads-media-only` job stays at 5). Raise it for a slow suite, e.g. `timeout-minutes: 45`.

License: Apache-2.0.
