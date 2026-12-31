# @syldel/trading-shared-types

Shared TypeScript types between the NestJS trading API and the Ionic/Capacitor/Angular
mobile app. Zero runtime dependencies, zero framework decorators — only `type` / `interface`
(plus a couple of `const` lookup maps for chart intervals).

## Contents

- `strategy-engine.type.ts` — strategy rule AST (`RuleNode`, `Operand`, `IndicatorOperand`, `ComparisonCondition`, `TrendCondition`, `LogicalGroup`...), and since 0.53.0 the optional name of a group (`LogicalGroup.label`, at most `MAX_RULE_GROUP_LABEL_LENGTH` characters), which `collectRuleTreeIssues` refuses when it is empty, untrimmed, too long or given twice in one group
- `strategy-validation.ts` — what the bot refuses in a strategy (`collectStrategyIssues`, `collectPairIssues`, `collectOperandStructureIssues`...), each issue with a code, a path and a message; `CATALOG_DEPENDENT_ISSUE_CODES` lists the codes a client leaves to the server. Since 0.60.0, a field nothing reads is refused everywhere except in `settings` (`UNKNOWN_FIELD`): it used to be ignored, and `params: { period: 21 }` on an EMA was traded as the default EMA 9. So is a value its field does not accept (`INVALID_FIELD_VALUE`): `tpsl: "SL"` placed no stop, `enabled: "false"` left the entry on. So is an indicator period that is not a whole number of candles (`INVALID_INDICATOR_PARAM`): the bot's engine found `close > sma(2.5)` true on every candle. The registry declares it (`min`, `integer`). Since 0.61.0, only the latent entries **without** a condition count towards the 100 % of a side (`LATENT_SIZE_OVER_ALLOCATION`): ⚠️ whoever places the orders must cap a side at 100 % on every pass, in list order, before taking that version. The allowed fields live in `strategy-fields.ts`: a field added to a type but not listed there does not compile
- `exchange-config.interface.ts` — exchange/pair/strategy config (`IExchange`, `IExchangeStrategy`, `LatentOrderStrategy`, `ProtectiveOrderStrategy`...)
- `exchange-pairs.ts` — contract of the pairs stored one by one on the account by `nest-mongo-user` (`PairRecord`, `PairCreate`, `PairWrite`, `ExchangeSwitch`, the `409`/`400`/`404` bodies), the checks both the app and the account apply (`checkPairCreate`, `checkPairWrite`, `checkPairDocument`...), the library `PairProvenance` a pair keeps (since 0.43.0), and the two views of a stored pair: `botPairOf`, the `BotPair` the bot reads — `IExchangePair` plus the pair's `id` and `version` on the account since 0.49.0, which replaced `exchangePairOf`, without provenance — and `storablePairOf`, the `PairDocument` the app writes back
- `exchange-meta.type.ts` — contract for `GET /exchanges/meta` (`ExchangesMetaResponse`, `IndicatorMetadata`, `StrategyMeta`...)
- `chart.type.ts` — `ChartInterval`, `ReadableChartInterval`, `chartIntervalMap`, `chartIntervalToMinutes`
- `analysis-candle.type.ts` — `AnalysisCandle`
- `analysis.type.ts` — contract for `POST /analysis` (`AnalysisRequest`, `AnalysisResponse`, `IndicatorRequest`...)
- `backtest-report.ts` — the backtest report the bot builds from its simulation (`buildBacktestReport`, `BacktestReport`, fees, drawdowns, buy and hold), and since 0.50.0 why each position entered and left (`BacktestEntryCause`, `BacktestExitCause`), refused when it does not match `entryKind` or `reason`, and since 0.51.0 the closed trades of each side grouped by that entry cause (`byEntryCause`, `BacktestEntryGroup`). Since 0.62.0, `from` is the first candle really measured, `null` for an empty window, and `lateStart` (`BacktestLateStart`) says when and why the measure starts later than asked: the caller passes `requestedFrom` and `warmupCandles`
- `rule-trace.ts` — since 0.50.0, what each condition of a signal rule was worth at a candle (`RuleTrace`: every branch evaluated, three verdicts, the compared values), the true branches of a top `OR` (`trueBranchesOf`) and the conditions that stopped holding (`ceasedConditions`)
- `trade-explanation.ts` — since 0.52.0, the contract of `POST /analysis/explain`: the request that produced a backtest report plus the position to explain (`TradeExplanationRequest`), and the traces of its entry and of each exit (`TradeExplanation`)
- `bot-decision.ts` — since 0.54.0, a real decision of the bot as `nest-mongo-user` stores it (`BotDecision`: an entry or an exit at market on a signal, its cause and trace, the `oid` of each attempt, what filled — or, since 0.55.0, `null` for both `filledBase` and `fullyFilled` when the bot never learned the result), the route and scope (`BOT_DECISIONS_ROUTE`, `BOT_DECISIONS_SCOPE`), and `checkBotDecision` / `checkBotDecisionBatch`, the shape, size and cause-trace check both the bot and the account apply
- `external-user.interface.ts` — the account as `nest-mongo-user` serves it: `ExternalUser` (`/internal/users`, read by the bot, whose pairs are `BotPair` since 0.49.0), `AccountProfile` (`/auth/me`, no longer an `ExternalUser` since 0.49.0, both share `AccountBase`, with the `permissions` the account's roles give, since 0.44.0), the `AccountPermission` names and the `PermissionRequiredBody` of a `403`. Roles never leave the server
- `strategy-library.ts` — contract of the strategy library stored on the account by `nest-mongo-user` (`StrategyLibraryDocument`, `StrategyLibraryRecord`, `StrategyLibraryWrite`, the `409`/`400` bodies, the routes, and `STRATEGY_TRACE_RETENTION_DAYS`, after which a deletion trace is purged), `checkStrategyLibraryDocument`, the shape and size check both the app and the account apply, and `checkStrategyLibraryWrite` / `checkStrategyLibraryExpectedVersion` for the `PUT` body and the `DELETE` version, and since 0.45.0 the `forkedFrom` (`StrategyForkOrigin`) of a copy imported from the marketplace, set by the account only since 0.47.0 (`checkForkedFromChange`, and `checkStrategyLibraryWrite` refuses it in a new document: kept when a write omits it, never set or changed by a client)
- `strategy-marketplace.ts` — contract of the marketplace served by `nest-mongo-user` since 0.45.0 (`PublishedStrategy`, `MarketplacePublish`, the routes, the `400`/`404`/`409` bodies), `checkMarketplacePublish` and `isPublishedStrategyId`, since 0.47.0 the import (`MarketplaceImport`, `checkMarketplaceImport`, `StalePublishedVersion`), and since 0.48.0 the document's own description (`hasPublishableDescription`, `MarketplaceDescriptionRequired`; the body no longer carries one). The account publishes the content it stores at the named version, never a content the app sends; it imports the content it publishes, and sets the copy's origin itself
- `chart-layout.ts` — since 0.56.0, contract of the watchlist charts stored on the account by `nest-mongo-user`, one per pair (`ChartLayoutDocument`, `ChartLayoutRecord`, `ChartLayoutWrite`, the `409`/`400` bodies, `CHART_LAYOUTS_ROUTE`): the pair travels in the query (`?coin=`), never in the path, since every spot pair has a `/` in its name. The account checks the envelope (`CHART_COIN_PATTERN`, `CHART_INTERVAL_PATTERN`, dates, `schemaVersion`, size, `MAX_CHART_LAYOUTS`) and stores the `layout` without reading it: `checkChartLayoutDocument`, `checkChartLayoutWrite`, `checkChartLayoutCoin`, `checkChartLayoutExpectedVersion`

## Installing this package

### From Git (recommended, pinned to a tag)

```bash
npm install "git+ssh://git@github.com/Syldel/trading-shared-types.git#v0.2.1"
# or over HTTPS:
npm install "git+https://github.com/Syldel/trading-shared-types.git#v0.2.1"
```

npm automatically runs the `prepare` script (= `npm run build`) right after cloning,
so `dist/` gets generated even though it's not committed (see `.gitignore`).

⚠️ Always pin to a tag (`#v0.1.0`), never a branch (`#main`): otherwise `npm install`
can resolve a different commit at different times in Nest vs. Ionic — exactly the
drift this package exists to prevent.

### Locally, during dev (both repos on your machine)

```bash
npm install file:../trading-shared-types
```

Handy to iterate fast, but **never commit** a `package.json` pointing to a local
`file:` path — it breaks the install for anyone without that exact folder layout.
Keep `file:` for your own machine; use a Git tag everywhere else (CI, other machines).

## Usage in Nest

```ts
import { RuleNode, IExchangeStrategy } from '@syldel/trading-shared-types';
```

## Usage in Angular / Ionic

```ts
import { RuleNode, Operand, ChartInterval } from '@syldel/trading-shared-types';
```

Angular (esbuild) and Nest (ts-node / webpack) both consume the same `dist/` build
(ESM + CJS + `.d.ts`) generated by `tsup` — no extra bundler config needed on the
consumer side.

## Development setup

```bash
git clone git@github.com:Syldel/trading-shared-types.git
cd trading-shared-types
npm install          # installs deps + devDeps, builds (prepare) and installs the pre-commit hook (postprepare)
```

`npm install` is enough: the hook is installed by the `postprepare` script. Skipping
scripts (`npm install --ignore-scripts`) skips the hook too; `npx husky` installs it by hand.

```bash
npm run dev           # build in watch mode
npm run typecheck
npm run lint          # ESLint, which also enforces Prettier
npm run format        # Prettier --write
npm run verify        # typecheck && lint && test && build
```

## Git hooks (Husky)

### What runs on commit

`.husky/pre-commit` is a single line:

```sh
npx lint-staged
```

and `.lintstagedrc.json` runs `eslint --fix` on the **staged** `src/**/*.ts` files. The
ESLint config includes Prettier, so this formats and lints in one pass, on the files being
committed only (about a second). A formatting or `import type` problem is fixed and
re-staged; an error ESLint cannot fix (an unused variable, say) blocks the commit.

It does **not** run `npm run verify` (27 seconds): CI runs `verify` on every push and pull
request, and `prepublishOnly` runs it before any publish. `git commit --no-verify` skips the
hook, and CI is then the only gate.

### How the hook gets installed, and why it is in `postprepare`

```json
"prepare": "npm run build",
"postprepare": "husky || true"
```

`prepare` also runs when another repository installs this package from a Git tag (the
mobile app and the bot do), because npm clones it, installs its devDependencies and builds
`dist/`. So whatever sits in `prepare` must never prevent that build.

**Do not write `"prepare": "husky || true && npm run build"`.** It builds on Linux and macOS
and silently **skips the build on Windows**: `cmd.exe` binds `&&` tighter than `||`, so when
`husky` succeeds the whole `true && npm run build` branch is skipped. The consumer's install
succeeds and `dist/` is missing. Measured on 2026-10-16 by installing the package from a
local Git tag. `postprepare` has a single `||`, which both shells read the same way, and the
same test showed `dist/` built and no extra output for the consumer.

`husky || true` never fails an install: if Husky is absent or there is no `.git` directory,
the hook is simply not installed.

### About `.husky/_`

Husky points `core.hooksPath` at `.husky/_`, an internal wrapper directory it regenerates
(its own `.gitignore` excludes it). The file that matters, and that is committed, is
`.husky/pre-commit`.

## Initializing the repo (first time only)

```bash
git init -b main
npm install                     # generates package-lock.json (needed by `npm ci` in CI)
                                # (the pre-commit hook is installed by `npm install`, once .git exists)
git add -A
git commit -m "chore: initial scaffold for shared trading types package"
git tag -a v0.1.0 -m "v0.1.0 — initial strategy/exchange/chart types"
git remote add origin git@github.com:Syldel/trading-shared-types.git
git push -u origin main --follow-tags
```

What's different from a plain `git init && git add -A && git commit -m "init"`:

- **`-b main`**: doesn't depend on your global Git config's default branch name (`master` vs `main`).
- **`npm install` before the commit**: generates `package-lock.json`, which must be committed —
  CI's `npm ci` needs it, otherwise the first run fails.
- **Conventional commit message** (`chore: ...`): useful now if you ever automate the
  changelog later (e.g. with `changesets` or `semantic-release`).
- **Annotated tag** (`-a` + `-m`) rather than a lightweight one: carries a message and
  author, useful in `git log --decorate` / `git show v0.1.0`.
- **`--follow-tags`**: pushes the tag together with the commit, in one push.

## Versioning a change

1. Edit the types in `src/`.
2. Commit your changes — `npm version` refuses to run on a dirty working directory:

```bash
   git add -A
   git commit -m "feat: describe what changed in the types"
```

3. Run the full check before touching the version number:

```bash
   npm run verify   # typecheck && lint && build
```

4. Bump the version, commit the bump, and tag it — all in one command
   (pick `patch` / `minor` / `major` per the semver rule below):

```bash
   npm version minor -m "chore(release): %s"
```

`npm version` updates `package.json`/`package-lock.json`, creates a commit
with that message (`%s` is replaced by the new version number), and creates
a matching annotated tag (e.g. `v0.2.0`) — no need to run `git tag` separately.

5. Push the commit and the tag together:

```bash
   git push --follow-tags
```

6. In Nest and Ionic, bump explicitly on both sides:

```bash
   npm install "git+ssh://git@github.com/Syldel/trading-shared-types.git#v0.x.y"
```

### Versioning policy

This package is under active development — no stable release yet.

Until 1.0.0, we use a relaxed SemVer:

- **PATCH** (`0.x.y`): bug fixes, documentation, internal refactoring — no type surface change.
- **MINOR** (`0.y.0`): new features, API additions, **and breaking changes**. Anything that
  changes the shape of an exported type is a MINOR bump, not a MAJOR one, while we're pre-1.0
  (e.g. `0.6.0 → 0.7.0`: rebuilt `IOrderAnchor` as a discriminated union; `0.7.0 → 0.8.0`:
  required `subField` on multi-output `IndicatorOperand`).
- **MAJOR** (`1.0.0`): reserved for the first stable API — not yet reached.

After 1.0.0, standard SemVer applies: PATCH = compatible fix, MINOR = compatible addition,
MAJOR = breaking change. Consumers should still pin to an exact tag either way (see above) —
this policy tells you what changed, not whether it's safe to skip pinning.

### Release & Commit Conventions

We enforce a strict separation between code evolution and version management:

- **Development Commits**: Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`). Feature commits should never alter version numbers or package manifests.
- **Release Commits**: Versions are bumped via dedicated commits formatted as `chore(release): X.Y.Z`. These commits contain only version updates (`package.json`, lockfiles, changelog).
- **Git Tags**: Every release commit is tagged with its version prefixed by `v` (`vX.Y.Z`).

## Future migration to a private npm registry

When it's worth it (a 3rd consumer, a growing team, or you no longer want installs to
depend on Git access to this repo):

1. Set up a private registry (GitHub Packages, private npm, or self-hosted Verdaccio).
2. Add to `package.json`: `"publishConfig": { "registry": "https://npm.pkg.github.com" }`
   (and flip `"private": true` back to `false`).
3. `npm publish` (the `prepublishOnly` script already runs `verify` beforehand).
4. Replace the `git+ssh://...` dependencies with a regular
   `"@syldel/trading-shared-types": "^0.2.0"` in both consumers.

No code change is needed in `src/` for this migration — only the distribution method changes.
