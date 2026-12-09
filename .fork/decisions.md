# decisions.md — fork decision log

Format: ADR-style. `{Confirmed}` = user-selected via AskUserQuestion (2026-10-09).
`{Defaulted}` = chosen without user input; revisitable — challenge anytime, record
the change here.
Standing user directives at the bottom.

## ADR-001: Fork hosting model — commits on main + manifest + rebase  {Confirmed — user-selected 2026-10-09}

Fork work = a short series of normal commits on `main` on top of the latest vendor
commit. Upstream pull = land vendor squash commit → mandatory changelog review →
rebase fork series → update PATCHES.md.
Alternatives rejected: patch files + `git am` (harsher rejects, tree not live);
long-lived fork branch (diverges from the repo's main-based vendor flow, doubles
integration work).

## ADR-002: Include the stream-recovery gate fix, as its own commit  {Confirmed — user-selected 2026-10-09}

Terminal rate-limit errors (quota) are treated as transient by core's stream
recovery (`model_rate_limited` ∈ `TRANSIENT_ERROR_CODES`; matcher never consults
`retryable: false`; tool branch has no retryability check) → up to 10 wasted
re-requests and synthetic "interrupted" tool results committed into context.
Including the fix (U5+U6, one commit) because it directly shapes the history our
resume turn continues from, and fixes a visible product bug. Revisit trigger: any
upstream refactor of `streaming-recovery.ts`/`streaming-tool-coordinator.ts` costs
more than the fix is worth.
Alternatives rejected: defer (resume works but inherits polluted context); drop.

## ADR-003: No capability flag for resumeTurn  {Confirmed — user-selected 2026-10-09}

CLI and desktop build/ship together from this repo (lockstep), so CLI/version skew
is rare; unknown commands already reject cleanly (`proto.invalidPayload` ACK) and
the UI logs rejections. Saves three upstream edits (hostCapabilitiesSchema + two
hello sites). Revisit trigger: if a deployment mode with independent CLI/desktop
versioning appears, add the flag then (per `research-resume-turn.md` §F6).

## ADR-004: `.fork/` gitignored via `.git/info/exclude`  {Confirmed — user-selected 2026-10-09}

Zero diff to any upstream file (even `.gitignore` untouched). Cost: exclude rule is
per-clone; re-add via `echo ".fork/" >> .git/info/exclude` on fresh clones
(documented in README).
Alternatives rejected: tracked `.gitignore` line (1-line upstream edit); tracked
`docs/fork/` (fork-internal content in tree, must be pruned before any upstream
contribution).

## ADR-005: Resume scope = quota exhaustion only

Resume is offered when the last turn failed with a quota-exhaustion-class error:
`1005`, GLM `1308–1321`, `insufficient_quota`/`credit_balance_exhausted` family
(classification already in `providerBusinessError.ts`, extended with the
`attribution.providerErrorCode` fallback the UI already trusts). **Concurrent-limit
(3008–3010) is excluded** — minutes-scale self-healing, different UX.
Alternative: include 3008 with its own quick-unblock semantics (deferred; the
banner already has a switch-model action for those).

## ADR-006: No `turnHeaderOrigin` enum addition in v1

The resumed turn reuses the default origin rather than adding `"quotaResume"` to the
closed enum in `rows.ts` (each closed-union value added = parse-failure skew on old
renderers). Zero edits to `rows.ts` / `event-normalizer.ts` / `product-projection.ts`.
Accepted tradeoff: the continuation turn is visually indistinguishable from any
agent turn (it has no visible user row regardless, since it is model-only).
Revisit trigger: users misread resumed turns → add the enum value then (documented,
accepted-in-lockstep skew per the `rows.ts` comment).

## ADR-007: Tail sanitizer runs bootstrap-side (zero core edits)

The dangling-`tool_use` sanitizer (committed synthetic results for unpaired trailing
tool calls before the continuation request) is implemented inside our handler file
(N1), driving runtime APIs via `record.app` — mirroring how bootstrap handlers
already reach the runtime. **TDD-1 (verify first in implementation):** confirm
`record.app` exposes what's needed (history read + `commitTurnRequestEntries`-equivalent
or `messageHistory.addEntries` + turn-state reset) and that `executeTurnCommand` is
reachable/callable with `inputVisibility:"model-only"`; if not, fall back to
contingent edit C1 (tiny guarded hook in `turn-loop.ts`). Fallback note: the
sanitizer also fixes a pre-existing dangling-tool hole (assistant committed,
executor threw before result commits) — the core-hook fallback would fix it
generally, the bootstrap-side version only for resume turns. Acceptable for v1.

**TDD-1 outcome (2026-10-09, implementation session): C1 triggered — ADR-007's
primary path is infeasible, fallback C1 is in force.**
- (c) Continuation turn: **reachable without core edits.** Public
  `record.app.runtime.executeTurn(input, undefined, options)` enqueues a prompt
  runtime command whose drain calls `executeTurnCommand` with the options object
  verbatim (`runtime-command-queue.ts` prompt branch), and `ExecuteTurnOptions`
  already has `inputVisibility` + `inputSource`. The model-only branch
  (`turn.ts`, `options?.inputVisibility === "model-only"`) adds the prompt to
  `messageHistory` and persists the synthetic user notice with
  `visibility: "model-only"`; `TurnStarted` carries both fields and
  `event-normalizer.turnHeaderOrigin` defaults unknown sources to `"userInput"`
  (ADR-006 holds with zero normalizer edits).
- (a)+(b) History read/commit: **not reachable.** `messageHistory` is private on
  `AgentRuntime`; the public interface has no entry-reader and no
  `commitTurnRequestEntries` equivalent, and bootstrap never casts to
  `AgentRuntimeInternal`. So the sanitizer cannot live in N1.
- Consequence: N1 only does guards + `executeTurn` dispatch; the tail sanitizer is
  a fork-new core file (`runtime/methods/quota-resume-tail-sanitizer.ts`) invoked
  from a guarded 3-line call in `turn.ts` right before `runRegularTurnLoop`,
  gated to `inputSource === "quota-resume"` (v1 scope per ADR-007; the general
  every-turn variant stays a documented option). D5 defaulted to resume-gated.
- New supporting edits (registered in PATCHES.md): `"quota-resume"` added to
  `SYNTHETIC_USER_MESSAGE_SOURCES` (contracts, 1 line) and mapped to
  `legacySyntheticRuntimeMetadata()` in `runtimeMetadataForSyntheticUserMessageSource`
  (runtime-reminders, 2 lines) so the live carrier metadata matches cold hydration
  instead of falling through to the `rewind_notice` default.

## ADR-008: Resume unpauses the error-held queue

On TurnError the CLI sets `queueAutoDrain = false` (queue → `error-paused`). The
resume handler triggers the queue `setAutoDrain(true)` path internally (reuse of the
existing handler from our file — no upstream edit): resuming implies the user wants
work to proceed.
Alternative rejected: leave paused and require a second user action.

## ADR-009: No committed work ⇒ no Resume button

The renderer predicate requires a failed turn with assistant/tool rows present
(natural consequence of the `rows.window` guard). A turn that failed on step 1 has
nothing to preserve — `retryTurn`-style resend or a new message is equivalent and
already possible.

## ADR-010: PoC excludes partial-snapshot persistence  {user decision}

The interrupted in-flight step's partial text/thinking is accepted as lost (consistent
with upstream behavior on non-cancel failures). Documented warm/cold divergence:
warm resume context ⊂ cold-hydrated context. True mid-generation continuation
(assistant prefill) is out of scope — the API is stateless and no prefill exists in
the codebase.

## ADR-011: Testing convention — new `test/` dirs, `node:test`, no runner changes

There is no test script in core/bootstrap/shared (repo-wide: 4 `node:test` files,
none touching v4). Fork tests are new `node:test` + `node:assert/strict` files in
new `test/` dirs (N4, N5) — merge-free. Enforced verification stays
`pnpm typecheck && pnpm lint` plus `apps/zcode-cli/scripts/shadow-replay.mjs` for
projection regression and the manual smoke test in the plan. Do not add a test
runner or extend upstream test files.

**v3.15.1 addendum (2026-10-11):** upstream added `"test": "vitest tests"` +
renamed `test/` → `tests/` in bootstrap/core. Fork keeps its separate `test/`
dirs: the vitest glob never collects them, and moving them into `tests/` would
put `node:test` files in vitest's path. Run them with
`node_modules/.bin/tsx --test test/<file>` from the package dir — plain
`node --test` fails on the repo's `.js`-specifier-over-`.ts` imports. Note also:
root `pnpm typecheck` does NOT cover `apps/zcode-cli`; use
`pnpm --dir apps/zcode-cli typecheck` (turbo), and runtime imports of
`@zcode/contracts` resolve to `dist/`, so `pnpm --dir apps/zcode-cli build` is
required before running fork tests after any vendor pull.

**Root-package addendum (2026-10-12):** the rule above covers CLI packages
only. `packages/*/test/**` at repo ROOT is upstream's vitest gate glob
(lint-staged / affected runner), so fork test files for root packages
(packages/ui N5) must be **vitest**-flavored: the node:test version of
`sessionQuotaResumeState.test.ts` passed its own 8 cases but failed the
pre-push gate with "No test suite found" (first push of the fork series ever,
2026-10-12). Converted to house vitest style; the tsx --test workaround for
that file is gone. New fork tests in root packages → vitest; new fork tests in
`apps/zcode-cli` packages → node:test in `test/` per the rule above.

## ADR-012: Manually stopped tasks get no Resume path  {user decision 2026-10-12}

A user stop is an explicit instruction; the product does not offer a Resume
button on interrupted turns and does not extend `resumeTurn`/Auto-Resume to them
(auto-resuming a manual stop would override the user). Both existing gates already
reject it by construction — renderer `quotaFailedLastTurn` requires
`phase === "error"` + quota-family code (an interrupted turn leaves the session
idle with a `completedInterrupted` header), and the CLI guard throws
`guard.resumeNoFailedTurn` (`projection.status !== "error"`). If a scheduled
resumeTurn ever fires at such a session anyway, the settlement-`obsolete` path
silently skips it and deletes the row. Resuming a stopped task = the user sends a
new message (full history present, normal v4 admission). Do not re-propose this
extension.

## Implementation outcomes (2026-10-09 session)  {Defaulted}

Scoping decisions made while landing the series (challenge anytime):

- **Quota-failure guard source (N1)**: CLI guard reads core projection via the
  public `runtime.getProjection()` (`status === "error"` + `lastError.code ??`
  `attribution.providerErrorCode` ∈ quota set). Full-replay cost is accepted for a
  manual click. No new host hook was added (avoids a binder upstream edit).
- **Continuation dispatch**: public `runtime.executeTurn` (queue drains into
  `executeTurnCommand` with options verbatim). `inputId = envelope.commandId`
  (activeInputId reconciliation). No `record.activeAbortController` is set — same
  shape as background-notification model-only turns; Stop works via core
  foreground authority.
- **Queue unpause ordering (ADR-008)**: dispatch continuation turn FIRST, then
  `app.setQueueAutoDrain(true)` + `afterLegacyStateMutation("queue_auto_drain_resumed")`
  — the ready hook then only arms (a turn is running), so the queue head can never
  race ahead of the resume turn.
- **N3 entitlement scope**: its own `useUsageEntitlementWithService` instance via
  `buildStartPlanEntitlementOptions` (same helper as the banner hook). Providers
  outside that helper's family get no snapshot → button greyed without hint —
  the risk register accepts this (quota-resume targets coding-plan providers).
  Revisit if individual-coding-plan snapshots prove to need different
  `accountAccess.planKind`.
- **Un-grey semantics**: `enabled = snapshot ≠ null ∧ model-matched active buckets
  non-empty ∧ !allBucketsExhausted` — no snapshot data means greyed (never
  optimistic). Boundary timer capped at 24 h; each forced refresh re-arms it.
- **Resume banner vs dismissal (scenario 7)**: enforced in U7 (banner hides the
  dismiss button when the `resume` prop is present) + U8 (render even when
  `quotaBanner.dismissed` if detection holds). Zero edits to
  `sessionQuotaBannerState.ts` / `useV4SessionQuotaBanner.ts`.
- **Second union copy**: `zcode-protocol-legacy-types.ts` carries a parallel
  source enum whose own comment mandates sync with contracts — adding
  `"quota-resume"` there (U14) was forced by U11; the exhaustive
  `syntheticUserNoticeKind` switch (U13) likewise.

## Deep-link ownership tooling (2026-10-11)  {Defaulted}

Post-landing discovery: a sign-in performed inside the dev shell never completes
— OAuth finishes in the browser, but the `zcode://` callback is delivered by the
OS to the registered handler (the installed official app; upstream gates
`registerLinuxDeepLinkProtocol` on `isPackaged`), so the dev process keeps
resolving requests from stale in-memory credential state (401s) until an
official launch processes the fresh state. This compounded the limited-account
401 incident and blocks the resume smoke on fresh accounts. Evidence + mechanism
in agent memory (`dev-oauth-deep-link`).

Decision: session-scoped handler **ownership** as opt-in fork tooling, not an
upstream change — `.fork/dev.sh --own-deeplink` writes a user-level
`zcode.desktop` (XDG user entries shadow system entries) whose Exec is a
generated forwarder (`electron packages/desktop <url>`); the running dev app
receives the callback via its existing single-instance lock (`second-instance` →
`handleDeepLink`). Safeguards: the entry carries upstream's official ownership
marker so the installed app self-heals (removes it) if the session crashes;
dev.sh un-registers on exit (EXIT trap — no `exec` in that mode);
`--deeplink-register` / `--deeplink-cleanup` are the manual tools; Windows
mirror in `dev.ps1 -OwnDeeplink` via session-scoped `HKCU\Software\Classes\zcode`
with backup/restore and a crash-safe stamp. Rejected: unconditional
registration (recreates the shadowing pain upstream documents), loopback
redirects (redirect URIs are registered server-side against the baked OAuth
client). Verified: register/cleanup cycle headless on Linux; the real
second-instance login handoff awaits a first live login (both Linux and Windows
variants). Side benefit: `--own-deeplink` makes `--isolated` login workable
(dev processes its own callback into its own data dir).

## Standing user directives

- **Fork-local maintenance**: upstream (zai-org/ZCode) is unlikely to accept this
  feature; all changes stay in this repo; push/PR only on the user's explicit go
  (applies to `origin` too).
- **Minimize and isolate upstream-file edits** so they re-apply cheaply across
  vendor pulls; only a major upstream refactor justifies extensive rework.
- **Changelog review is mandatory on every upstream pull** (README checklist);
  patches superseded upstream are deleted, not kept.
- Internal docs about intent/decisions stay gitignored (`.fork/`).

## Vendor sync — v3.15.1 (2026-10-11)

- Vendor squash `f3a58c3c` (`feat: update v3.15.1`); fork series rebased onto it:
  `7baa10a4` (core), `823d9198` (v4), `deefe0ec` (ui), `00fec88c` (dev pin).
- Changelog review: 13/16 manifest paths touched upstream; **nothing superseded**
  (upstream tree has zero `resumeTurn`/`quota-resume` code). Web remote control
  (QR relay) is the headline upstream feature — client-side only in-repo; see
  upstream `docs/web-remote-control/web-remote-control-architecture.md`.
- Conflicts & resolutions: U1 (schema refactor — both-sides keep), U2 (new
  highspeed handler group), U6 (**rewritten**: upstream extracted
  `prepareAcceptedToolSettlement`/`commitAcceptedToolSettlement`; fork is now an
  early-return terminal block, retryable path byte-identical to upstream), U13
  (new `agent_listing_delta` case; fork case moved after the upstream group).
- U3: upstream renamed `zcode-protocol-v4/v4-bridge.ts` →
  `zcode-protocol/v4-bridge.ts` and turned the set into an OR-chain; rename
  detection carried the hunk automatically.
- U15: bumped desktop `version` pin 3.14.3 → 3.15.1 (upstream still ships no
  version field; root moved to 3.15.1 in the vendor commit).
- Verification: root typecheck OK, CLI turbo typecheck 30/30 OK, root lint 0
  errors (62 pre-existing upstream warnings, none in fork files), architecture
  check 0 violations, fork tests bootstrap 7/7 + core 13/13 + ui 8/8 (after
  `pnpm install` + CLI turbo build).
- Pre-pull safety branch: `backup/pre-v3.15.1` (deleted 2026-10-12 on user confirmation, after the patch-branch migration landed).

## Vendor sync — official v3.15.1 commit (2026-10-12)

- Upstream published `aac47556` (`feat: update to v3.15.1`); its tree is
  byte-identical to the synthesized squash `f3a58c3c` (`f7522405…`), so this
  sync swaps the vendor base with zero content delta — the changelog was
  already reviewed on 2026-10-11, nothing new to re-review.
- `git rebase --onto aac47556 f3a58c3c main`: 8 fork commits replayed clean
  (`412807d9` core, `599db87c` v4, `77cf70f4` ui, `47c05f65` dev pin,
  `8d1acf1c` docs, `04487c43` AR1, `678e1e90` AR2, `191f212e` AR3); HEAD tree
  unchanged vs pre-rebase `4599af3e` (empty diff).
- The 4 stale pre-rebase fork commits (`d09c7fa9`, `f21d5b36`, `94c244fd`,
  `87d245c0`) are no longer reachable from main — they had been neutralized
  inside the `f3a58c3c` vendor snapshot; `backup/pre-v3.15.1` held them (branch deleted 2026-10-12; commits remain in reflog ~90 days).
- Verification: root typecheck OK; root lint 0 errors (62 pre-existing
  upstream warnings) — tree identical to the fully verified 2026-10-11 state.

## ADR-013: Branch layout — vendor-mirror `main` + per-release `patch/<release>`  {user decision 2026-10-12}

- **`main` = pure `upstream/main` mirror** — ff-only pulls, zero fork commits,
  pushed to `origin/main` after every sync. Tracks `upstream/main`, so the
  freshness script's rule 1 ("behind own upstream → `git merge --ff-only`") is
  literally the sync reminder. If upstream/main ever drifts past the newest
  `v*` tag, sync `main` to the tag so patch branches keep corresponding to
  releases.
- **`patch/<release>`** (e.g. `patch/3.15.1`) = vendor base + the fork series;
  the day-to-day working branch; tracks `origin/patch/<release>`. Fork-only
  files (incl. docs commits) exist only here. Old patch branches freeze in
  place as rollback points — checkout, never rebase them.
- **Next vendor pull:** sync main (ff-only + push) → `git checkout -b
  patch/<next> patch/<prev>` → `git rebase --onto main <prev-vendor-sha>`
  (prev vendor SHA is in the PATCHES.md sync log) → resolve conflicts per
  PATCHES.md anchors → refresh landed SHAs + sync-log row (now carries the
  branch column) → push. Replay-drift review:
  `git range-diff <prev>..patch/<prev> main..patch/<next>`.
- `scripts/check-workspace-freshness.mjs` (upstream file) needs **no fork
  edits**: rule 1 covers both branch types given the tracking above; the
  origin/main distance check stays informational.
- Why: a bad replay can't poison the previous release's branch; every release's
  patch SHAs freeze; `git log main..patch/x` is the exact patch set;
  `git format-patch main..patch/x` gives transferable patches; patch branches
  on origin make the fork state fetchable on other machines (Windows dev).
- **Migration executed 2026-10-12:** `patch/3.15.1` created at `191f212e`
  (the day's replay tip); `main` reset `191f212e` → `aac47556`. The origin
  server had already been advanced to `aac47556` (GitHub-side sync), so the
  main push reported up-to-date and served as verification. Nothing
  fork-related had ever been pushed, so no published history changed.

**ADR-013 gate-hazard addendum (2026-10-12):** on patch branches the pre-push
hook's affected computation fans out to the FULL unit suite (the fork diff
touches shared/services/ui/desktop, which nearly everything imports). Three
consequences: (1) fork-caused assertion breaks in upstream tests surface only
here — U36/U37 were invisible to the earlier targeted verification; (2)
environment-dependent VENDOR failures block every push on that machine —
browserDataManager's chrome-presence leak (U38 skip, vendor baseline verified
via worktree @ aac47556); policy: document-and-skip with a U-row, never
--no-verify; (3) each patch push costs a full-suite run (~15–20 min).

## ADR-014: Cold-restored quota-failed sessions re-offer Resume/Auto-Resume  {user decision 2026-10-12, ported 2026-10-13}

Restarted apps must re-offer the Resume/Auto-Resume entry on old sessions still
in a quota-failed state. Cold hydration (transcript-hydration) degrades the
outer `lastError.code` to an `error.name` catch-all while the real business code
survives only in `attribution.providerErrorCode`; the banner classifiers read
only the outer code, so the banner vanished after a restart and the fallback
Resume/Auto-Resume buttons inside it became unreachable. Fix: the three banner
business-code resolvers go through a pure classifier (N12, wired by U39) that
keeps direct-code precedence per slot and falls back to the attribution code —
the same fallback semantics the detection predicate `quotaFailedLastTurn`
already had (N2). Live-path behavior is unchanged when the outer code
classifies directly.

**Numbering map:** the Windows machine's `.fork` records this same decision as
its ADR-013 (its commit `52d9d8cb`); the ADR sequences diverged when both
machines numbered decisions independently — local ADR-013 is the branch layout.

## ADR-015: resumeTurn guard cold-restore fallback via v4 projection control  {ported 2026-10-13}

Cold-restored quota-failed sessions rejected every Resume click with
`guard.resumeNoFailedTurn`: the core projection reduces an in-memory event store
that loses the TurnError on restart, while the v4 projection rebuilds the
terminal turn from the persisted transcript. Banner and guard answered "did the
last turn fail" from different stores. Fix: the core projection stays the live
authority; when it does not carry the failure, the guard falls back to the v4
projection control via a new optional host hook `getConversationControl`
(narrow `{phase, lastError}` face, gateway accessor over
`publisher.getSnapshot().control`, 1:1 bridge delegation). Hosts without the
hook behave exactly as before. **Supersedes** the 2026-10-09 "no new host hook"
scoping choice from the original resumeTurn design.

**Numbering map:** the Windows machine's `.fork` records this as its ADR-014
(commit `6819eeb2`).

## Cross-branch port — patch/3.14.3 → patch/3.15.1 (2026-10-13)

- Ported the Windows machine's three cold-restore/entitlement fixes (the only
  commits on `origin/patch/3.14.3` without a 3.15.1 counterpart): `2b23985f` →
  `9eaa960e` (entitlement identity, U40/N10), `52d9d8cb` → `95cdb092` (banner
  cold-restore classification, U39/N12), `6819eeb2` → `0d75c44f` (guard
  fallback, U41); plus `1a6ab5ba` converting the two ported UI test files from
  node:test to vitest (ADR-011 root-package rule; the 3.14.3 base has no
  pre-push hook, so they never met the gate there).
- All four files with fork hunks in UI + the resumeTurn handler came over
  byte-identical; the three bootstrap infrastructure files picked up the hook
  correctly on the v3.15.1 vendor shape.
- Verified on Linux: root typecheck 0 errors; lint 0 errors (70 pre-existing
  upstream warnings); ported vitest suites 13/13; bootstrap node:test 12/12;
  apps/zcode-cli turbo build 16/16. Not yet pushed (push awaits user go).
- The Windows `.fork` also carries spec-resume-turn.md edits for ADR-014/015
  that were never exported; local spec has been updated here to equivalent
  content — a fresh Windows `.fork` export still needs merging with attention
  to the diverged ADR/N numbering (see windows-machine-sync memory).

## ADR-016: coalesce task-list frame notification + refresh storms (perf)  {2026-10-14}

**Context.** Profiling the user's real workload (18 project tabs) showed the
sidebar task-list path refetching + re-rendering per streaming frame: the
window-controller registry bumped its revision per task frame (microtask), and
`useWorkspaceTaskLists` fired a refresh per version-signature change. A real
15 s streaming task produced 80 membership RPCs (4 RPC × ~20 ticks) and
4.5 s of main-thread blocking in the dev build; the installed app showed the
same `listTaskList` pattern ~1/s in `journalctl --user`.

**Decision.** Land coalescing only (U42 notify 250 ms trailing; U43 refresh
leading+trailing 300 ms). Both preserve end-state semantics: single events are
still immediate; bursts collapse to one trailing run. Measured: blocked −28%,
long tasks −38%, `listTaskList` RPCs −50% during a 15 s stream (dev build,
ratios not absolutes). Benchmark data & harness: `.fork/bench/2026-10-14-project-switch-perf/`.

**Deliberately NOT done.** Keying the membership fetch off the version
signature was left alone — the real fix is a tasks-index-revision-keyed cache
(split content vs membership), which needs a freshness design; see the archive
README. Opts 2/3/5 measured no change in this build and stay in the drawer
(patches archived, unlanded).

**Rejected premise corrections.** Agent release-on-switch-away effectively
never fires in this build (guards return early); git refresh is already gated
by input equality — both documented in the archive README so future vendor
drops can re-check.

## ADR-017: `.fork/` tracked on patch branches (cross-machine sync)  {2026-10-14}

**Context.** `.fork/` (manifest, decisions, specs, bench archives) was gitignored
per-clone; machines synced it by hand-zipping, which went stale, and the Windows
machine's `.fork` numbering diverged (cross-maps littered through PATCHES.md).
Code already synced fine via `patch/<release>` branches on origin.

**Decision.** Track `.fork/` **on the patch branches only**. Removed from
`.git/info/exclude`; per-machine files go under `.fork/local/` (ignored by the
tracked `.fork/.gitignore`). `main` remains a pure upstream mirror — `.fork/`
must never appear there. Consequences: the manifest travels with the exact SHA
it describes; numbering is a single stream going forward (retire the "Windows
.fork 编号" cross-map column when convenient). Accepted trade-off: origin is a
public fork (GitHub forks of public repos cannot be private), so decisions/bench
notes are world-readable — reviewed, nothing credential-like.

## ADR-018: Auto-Resume decoupled from the committed-work rule (step-1 failures)  {ported 2026-10-14; Windows-lineage "ADR-015"}

2026-10-13, user decision ("Accepted"), incident-driven: two sessions failed
with the same `[1308]` 5-hour-limit error; the one that failed at step 1 (no
committed work — prompt + error only, 66 ms) showed **no buttons at all**,
because the Auto-Resume button renders only inside the banner gated on the full
`quotaFailedLastTurn` predicate, whose committed-work rule (ADR-009) missed it.
The user wants Auto-Resume on every quota-failed session pre-reset.

Decision: split the renderer detection. `quotaFailedLastTurnForAutoResume`
keeps the shared guards (error phase + quota vocabulary + no newer active turn
after the failure) and drops only the committed-work check;
`quotaFailedLastTurn` keeps its exact semantics and delegates to it.
`useQuotaResume` detects with the weaker predicate and reports a new
`resumeApplicable` flag (full predicate); the banner renders the Resume button
only when `resumeApplicable` (PATCHES U44). ADR-009 is **narrowed to the
Resume button** — its rationale ("retry adds nothing Resume could offer") never
covered scheduling. No CLI change: the `resumeTurn` guard never required
committed work. Manual path preserved: after a step-1 failure the prompt is
still the latest editable user row (`isLatestEditableUserRow`).

Spec: `spec-resume-turn.md` product rule 1 + scenario 3;
`spec-auto-resume.md` product rule 1. Landed 8202cdaa (2026-10-14).

## ADR-019: Auto-Resume visibility keyed to the reset boundary, not availability  {ported 2026-10-14; Windows-lineage "ADR-016"}

2026-10-13, user decision (rule stated: "reset time not reached ⇒ all sessions
show Auto-Resume"). The provider's enforcement and entitlement planes
contradicted each other **twice** that day — a `[1308]` claiming "reset at
15:42:03" (12:29) was served anyway from 12:33; another claiming "reset at
21:37:19" (16:58, sess_1c089f46) was followed by successful turns 16:58–17:08.
The old gate `!quotaResume.enabled` ("reset unconfirmed" = snapshot reports
availability) hid the affordance exactly when the user had just watched the
limit fire.

Decision: key Auto-Resume visibility to the **failure's server reset boundary**
(`quotaResume.nextResetAt !== null`) or an already-scheduled automation — not
to entitlement availability (PATCHES U45). `enabled` governs only the Resume
button's un-grey. The buttons may coexist; manual resume cancels the scheduled
automation; a stale dispatch is guard-rejected and scheduler-settled.
**Supersedes the visibility half of `spec-auto-resume.md` acceptance scenario
5.** Landed 3bc634c1 (2026-10-14).

## ADR-020: re-arm retries are exempt from the scheduler misfire guard  {ported 2026-10-14; Windows-lineage "ADR-017"}

2026-10-13 night, incident-driven: both Auto-Resume automations fired at
21:38:57; the host quota precheck found the snapshot degenerate (only the
just-expired 5h bucket — no active buckets, no future boundary ⇒
`quotaAvailable: undefined` ⇒ conservative re-arm to 21:53:58 per the +15 min
step); at 21:53:57/21:54:17 the scheduler claimed the re-armed rows and
skipped them as missed windows, finalized one-shot — `Ran 0 times`, never
dispatched.

Root cause: `markDispatchRetryAt` deliberately does not count attempts
(horizon is the host's decision) and only pushes `retry_at`, while `claimDue`
claims retry-state rows by `retry_at` and leaves `next_run_at` unchanged
(stable runId). `handleClaimed` computed `isRetry = dispatchAttempts > 0` —
false for re-arms — so the misfire guard compared the **original** window
against now−5 min. Re-arm step (15 min) > `MISFIRE_GRACE_MS` (5 min): every
quota re-arm was guaranteed misfire-killed.

Decision: misfire is a property of *why the row was claimed*. A claim carrying
`retry_at` is a retry by definition and skips the misfire check, same as
backoff retries. Extracted as the pure `isMisfireClaim` helper
(PATCHES U46 + N13; `scheduler/index.ts` is a utilityProcess entry and cannot
be imported by tests). Accepted: a re-armed row claimed very late still
dispatches — the host precheck re-evaluates quota and the CLI guard
re-validates the failure state; the horizon bounds repeated unavailability.
Ledger cosmetics (generic skip reason string overwriting the re-arm record)
noted, not fixed. Landed 1ab5eaaa (2026-10-14).

## ADR-021: dev builds don't self-relaunch — dev.mjs supervises restarts via exit code 75  {2026-10-14; Windows-lineage "ADR-017"}

2026-10-13, user report from the Windows dev build: "Disconnect and restart"
quit the old instance cleanly but left a blank grey window that had to be
exited via the tray. Log evidence: every `desktop-command-relaunch` produced a
new pid logging `renderer did-fail-load -102 ERR_CONNECTION_REFUSED` for
`http://localhost:5174`.

Root cause: Electron's `app.relaunch()` re-spawns a bare `electron.exe` after
exit, bypassing the dev toolchain (`concurrently -k` + tsup watch + vite +
`scripts/dev.mjs`). When the old instance exits, dev.mjs exits and
`concurrently -k` kills Vite, so the orphaned relaunched Electron cannot load
the renderer. Packaged builds are unaffected (renderer loads from disk). Same
defect in the dev auto-update install fallback and Clear All Data.

Decision: dev builds never self-relaunch. Main gains `requestAppRelaunch()`
(`packages/desktop/src/main/appRelaunch.ts`): packaged keeps `app.relaunch()`
(byte-identical behavior); dev exits with `DEV_SUPERVISED_RELAUNCH_EXIT_CODE`
(75), and `scripts/dev.mjs` detects 75 on close and re-runs `startElectron()`
— re-probing build markers/Vite first, so a dead dev server parks at a visible
wait log instead of a blank window; Vite/tsup stay up across restarts. All
three call sites (RelaunchApp command, dev update install fallback, Clear All
Data) go through the helper. Respawn logic is platform-neutral (Linux dev uses
the same dev.mjs path).

Alternatives rejected: keep `app.relaunch()` in dev (orphaned instance, blank
window); renderer reload instead of a real restart after `prepareAppQuit`
(hosts are already disposed by the barrier); blind respawn in dev.mjs
regardless of exit code (would mask real crashes — the exit-code gate keeps
them fatal).

Provenance: first committed in the `Zcode-dev-relaunch` worktree as
Windows-lineage "ADR-017" (60c6f626) while the branch independently took
017-020; rebased and renumbered under single-stream numbering. Landed 5e88cfe9,
ff-merged into patch/3.14.3 (2026-10-14).

Verification: pnpm typecheck clean; desktop oxlint 0 errors, warnings match
baseline (none in new code); architecture:check 0 violations; oxfmt clean on
changed files. No unit-test infra for desktop main/scripts — manual
verification. User-verified on Windows 2026-10-14. Revisit trigger: if
supervised respawn misbehaves on Linux (untested there).


## ADR-022: membership cache keyed on membershipVersion + TTL (perf)  {2026-10-14}

**Context.** The membership-set cache was built to refetch only on
membershipVersion changes, but its caller embedded the sessions-index version
signature in the key, which bumps per bot broadcast without taskMeta (~1Hz
while streaming): each tick re-keyed the cache and refired 4 RPCs + rebuild +
re-render (80 RPCs measured in one 15s stream; installed 3.14.5 journal shows
the same pattern). Investigation + exact diff: `.fork/drafts/membership-cache-3.15.1.md`.

**Decision.** Drop the signature from the key (U47) — tasks-index row changes
already bump membershipVersion via the workspace-event policy upstream built
for exactly this — and bound residual staleness with a 30s entry TTL (U48).
~10 lines, no new data paths. Deliberately NOT the deeper tasks-index-revision
keying (needs a new renderer data path; see bench README).

**Not contributed upstream.** zai-org/ZCode has no intake channel (issues
disabled, zero PRs ever, no CONTRIBUTING — verified 2026-10-14); this lives as
a fork patch on both patch branches.


## ADR-023: server-side replay of terminal output before first subscriber  {2026-10-14}

**Context.** Phone/browser remote-control terminals opened blank (only
xterm's block cursor; user-confirmed that pressing Enter produced a fresh
prompt). Root cause is an upstream structural race, not a fork regression:
`terminalService.create()` spawns the PTY inside the RPC, and the shell's
prompt is emitted into `onDynamicData` — a *dynamic* event explicitly excluded
from `ProxyChannel`'s `bufferEvent` — while the renderer only subscribes after
the create roundtrip returns, and `ChannelClient` sends `EventListen` only on
first subscription (one more roundtrip). `Emitter.fire` with zero listeners
drops the bytes. Locally the window is sub-millisecond (invisible); over
SSH/relay links it exceeds any shell's prompt latency, so the entire prompt is
swallowed. Evidence chain in `.fork/spec-terminal-output-replay.md`.

**Decision.** Buffer server-side at the single owner
(`createTerminalService`): while no listener exists, PTY output accumulates in
`pendingData`; the data Emitter's `onWillAddFirstListener` (foundation.ts
registers the listener before firing the hook) replays the joined buffer
synchronously to the first `onDynamicData(id)` subscriber;
`onDidRemoveLastListener` re-enters buffer mode, which also repairs
reconnect-gap loss for free. No protocol change; all clients (local
MessagePort, remote workspace, web relay) inherit it. U49 + N15 (vitest with a
mocked node-pty through the public factory).

**Deliberately not fixed** (documented in spec rule 4): fast-exit edge (shell
exits before subscribe → `Terminal not found` throw inside
`ChannelServer.onEventListen`, no try/catch upstream) and the exit event's
identical first-subscriber race — both pre-existing, no new fallback branches
(AGENTS.md). Buffer is uncapped but only spans create→subscribe / disconnect
gaps, bounded in practice by shell startup output.

**Not contributed upstream.** Same intake situation as ADR-022; lives as a
fork patch on both patch branches.

**Verification.** vitest 5/5 (N15); typecheck clean; oxlint 0 errors / 0
warnings on changed files; architecture:check 0 violations. The 5 pre-existing
"No test suite found" failures under raw `vitest run packages/services/test/`
reproduce identically without the patch (ADR-011 node:test leftovers).

## ADR-024: fork Linux release line — production identity, force-update gate off at build time, single-target bundles  {2026-10-14}

**Context.** The fork packaged for Arch (PKGBUILD deferred to a later step) is
an enhancement of the official release, not a separate product: production
identity, shared `~/.zcode` account data, drop-in replacement (user decision
2026-10-14, superseding the earlier Preview-flavor packaging sketch). Two
consequences needed handling. (1) Public-repo builds bake
`ZCODE_AUTO_UPDATE_ENABLED=false` (no private build-defaults exist in the
open export), yet the startup force-update gate keys only on
`ZCODE_PRODUCT_FLAVOR === "production" && app.isPackaged` — a server-side
minimalVersion bump would hard-block a build that has no self-update channel,
and the manual-download prompt it offers points at the official installer
(which would overwrite the fork). (2) `pnpm bundle:desktop -- --os linux`
always emits all four configured targets; rpm requires rpmbuild, which Arch
build machines don't carry, and the three unneeded artifacts waste every
release build.

**Decision.**
1. Fourth build-time capability `ZCODE_FORCE_UPDATE_GUARD` in the existing
   resolver (`scripts/build-time-config.mjs`), polarity opposite to the three
   reporting capabilities: unconfigured = ON (upstream safety default
   unchanged), only `1`/`0` spellings accepted, anything else fails the build
   (a silent fallback on the ON side would ship a release build that believed
   it had closed the door). Desktop main skips the remote gate when the baked
   constant is false — same exit as the existing Preview/dev skips, one fewer
   `/client/configs` request, no state difference.
2. `bundle.mjs --target/-t` (repeatable/comma-separated; `ZCODE_TARGET` env
   equivalent), validated against the per-os targets configured in
   electron-builder.config.js; omitted = all targets (upstream default
   unchanged). Note: electron-builder 26 takes targets as values of the os
   flag (`--linux pacman --x64`), not positionals.
3. Fork Linux release command (for the future PKGBUILD `build()`):
   `ZCODE_ENV=production ZCODE_SKIP_REMOTE_ASSETS=1 ZCODE_FORCE_UPDATE_GUARD=0 pnpm bundle:desktop -- --os linux --arch x64 --target pacman`.
   Build-machine requirements: `libxcrypt-compat` (fpm's bundled Ruby 3.4.3
   needs libcrypt.so.1; verified via local extract + LD_LIBRARY_PATH), nodejs
   >=24 + pnpm 10.33.2; Electron runtime and fpm are auto-downloaded by
   electron-builder. Install-time deps = the repo's curated
   PACMAN_RUNTIME_DEPENDENCIES (gtk3 nss libxss libxtst libnotify alsa-lib
   mesa xdg-utils).

**Verification.** build-time-config node:test 7/7 (default on / explicit off /
empty string = unset / invalid spellings reject / defines); shared env vitest
7/7 (uninjected default true, injected false); typecheck 0 errors (after the
PR-documented e2e-report tsbuildinfo clean rebuild); lint 0 errors / 64
baseline warnings; architecture:check --changed 0 violations. Production
build from `1cf343a1`+`e3c575f1`: `ZCode-3.15.1-linux-x64.pkg.tar.zst`
121.7 MiB, runtime-dependency closure and 500 MiB size audit green; .PKGINFO
pkgname=zcode with the curated Arch depends; artifact-level check — env chunk
bakes `ZCODE_FORCE_UPDATE_GUARD_ENABLED` as literal `false` (guard call
unreachable), flavor production, auto-update and telemetry endpoints off.

**Not contributed upstream.** The consistency argument (a client that cannot
self-update should not be hard-blocked by the update gate) is
upstream-relevant, but the intake situation is unchanged (ADR-022 precedent);
lives as fork patches U50/U51.

## ADR-026: Auto-Resume default-on with Settings gate and per-failure cancel suppression  {2026-10-16}

**Context.** Auto-Resume (spec-auto-resume.md, U16–U35 series) shipped as an
opt-in button on the quota banner: every quota-interrupted session needs a
manual click before the resume automation exists. The user hits usage quotas on
working days and wants resumption to just happen; 2026-10-16 AskUserQuestion
settled the two open design points — cancel semantics ("stay off for that
failure", persisted, survives restart) and toggle placement (Settings →
General, sibling of `askUserQuestionAutoResolution`).

**Decision.** (1) `AppSettings.autoResumeEnabled` (Zod `.default(true)` —
existing installs upgrade to on, fork-only distribution makes that acceptable)
gates a renderer-side auto-schedule effect in `useAutoResume`: when the quota
banner is up, the boundary is known, the initial `listAllAutomations` has
settled with no scheduled row, and nothing suppresses the boundary, it creates
exactly what the button click creates (same RPC, dedup, cap-toast; rules 8,
spec amendment). The effect waits for the first list to settle so reopening a
session with an existing schedule never double-creates. (2) Cancelling the
scheduled chip records `sessionId → expiresAt = max(boundary, now)` in a new
renderer-local persisted store (`autoResumeSuppressionStore`, localStorage via
the `startPlanQuotaReminderStore` pattern — injectable Storage for tests,
prune-at-expiry); the auto-effect honors it across restarts, the manual button
ignores it. Keying is the recorded boundary, not a failure identity (none is
plumbed to the renderer): if the server shifts the boundary beyond the
recorded expiry mid-failure, auto-scheduling resumes for the new boundary —
follow-the-server, same philosophy as the fire-time re-arm. (3) A failed
auto-create (cap/RPC) toasts once and is remembered only in renderer refs —
one attempt per (session, boundary) per mount, no retry loop, no persisted
failure memory. (4) The setting only stops NEW auto-scheduling; existing
schedules keep their contract.

**Deliberately not built.** Failure-identity suppression keys; server-side or
synced suppression (single-machine fork, renderer-local is the whole truth);
multi-window create locking (the listing race self-heals via stale-exhausted
CAS → obsolete settlement → row delete); cancelling existing schedules when
the toggle turns off (silent removal of a scheduled user-visible card would
surprise; cards remain manageable in Settings → Automations).

**Verification.** N16 vitest 7/7 + N17 vitest 10/10 (jsdom renderHook, mocked
agentService; default-on matrix incl. remount suppression, one-attempt,
first-list guard, web-remote inertness); affected suites green — shared
appSettings, ui settingsPageConfig / settingsDataBaseDirControl plus 8 wider
settings/i18n suites (126 cases total across the runs); typecheck 0 errors;
lint 0 errors / 64 baseline warnings (unchanged from ADR-024-era baseline; the
3 warnings located in edited files sit on untouched upstream lines);
architecture:check --changed 0 violations. Desktop dogfood pending (user runs
the feature branch for a day against real usage quotas before merge to
patch/3.15.1).

**Not contributed upstream.** Same intake situation as ADR-022; lives as fork
patches U59–U65 / N16–N17 on `feature/auto-resume-default/3.15.1`.

## ADR-027: Tray context-menu rebuild idempotence (Linux SNI stale-id click drop)  {2026-10-16}

**Context.** Bug: tray menu items (notably Quit) intermittently do nothing
while the main window is open; they work after the window is hidden to tray.
Desktop logs show failed attempts never reach `markExplicitQuit` — the click
handler never runs (first log line of `quitApp` is synchronous
`appendFileSync`). Controlled reproduction against Electron 41.0.3 + KDE
(DBusMenu injection into a throwaway tray app) established: (a) replacing a
tray context menu via `setContextMenu` reassigns every DBusMenu item id
(measured: the same item moved 1→4 after one rebuild) even though the revision
bumps; (b) a click `Event` targeting a host-cached old id is dropped silently —
no handler, no error, no app log; (c) a minimal app delivers clicks in all
window states, during a 3s main-thread block (queued, delivered on unblock)
and during renderer crash/reload storms — the drop requires the menu
replacement itself. Upstream `rebuildMenu()` runs on every
`browser-window-focus` (zoom-level menu refresh) and unconditionally calls
`updateWindowsDesktopTrayMenu()`, so with the window open — including focus
raised by tray interactions themselves (`showTrayWindow`,
`ensurePrimaryWindow`) — the tray menu is rebuilt right around the user's
click and plasmashell's cached ids go stale. Window hidden → no focus churn →
ids stable → tray Quit works. Electron-side this matches the known
`setContextMenu`/DBusMenu staleness class (electron#21499).

**Decision.** Idempotence lives in the tray menu owner (`desktopTray.ts`), not
in call-site discipline: `updateWindowsDesktopTrayMenu()` skips the rebuild
when the menu's inputs — locale + product flavor — are unchanged (signature
compare). First build at creation always runs; a locale change still rebuilds
with localized labels/tooltip. Every caller, including future high-frequency
ones, is then safe by construction. Windows inherits the guard (harmless —
native menus have no DBusMenu ids — and avoids pointless Menu churn). Spec:
docs/desktop/linux-close-to-tray.md「托盘上下文菜单重建幂等」.

**Deliberately not built.** Removing the `browser-window-focus → rebuildMenu()`
path (the application menu legitimately refreshes zoom state on focus; only
the tray half was collateral damage); stable item ids across Electron menu
replacement (electron/electron#21499 class — not actionable from app code);
menu diffing API (none exists in Electron 41).

**Verification.** N18 vitest 4/4 (mock electron: creation builds once; same
input ×3 updates → no `setContextMenu`; locale change → rebuild with 「退出」
label and idempotence re-established; pre-creation update no-op; darwin
null). Adjacent suites green: desktopTray 2/2, desktopTraySupport +
desktopWindowLifecycle 45/45 combined. typecheck 0 errors; lint 0 errors /
64 baseline warnings (unchanged from ADR-026-era baseline);
architecture:check --changed 0 violations. Runtime confirmation was done
pre-fix via the DBusMenu injection harness (stale-id click dropped); a
post-merge dogfood on the packaged build should confirm tray Quit works with
the window open on KDE.

**Not contributed upstream.** Same intake situation as ADR-022; lives as fork
patches U66/N18 on `fix/tray-menu-stale-id-clicks` targeting patch/3.15.1.

## ADR-028: Auto-Resume rule-8 scheduling moves host-side, event-driven  {2026-10-17}

**Context.** Second live failure (2026-10-17 17:41–18:31, investigated same
evening): quota exhausted across three sessions plus a dwf session; boundary
~18:31; ZERO `createAutomation` RPCs all day → no resumeTurn row ever existed →
the U67/N19 dispatch fix never reached (correctly: no 额度预检 warn lines).
Root cause is structural, not incidental: ADR-026's default-on auto-scheduling
lives in `useAutoResume`, which only evaluates when a quota banner renders on a
MOUNTED pane. (1) Scheduler-dispatched job sessions are never mounted (the
automation creates and runs them with no window). (2) Phone/web-remote-driven
sessions render no automation-capable pane at all (web-remote has no automation
RPC — the hook hides entirely). (3) Diagnostics: the renderer's production
logging is compiled out, so the auto-effect's bail reasons are invisible. The
U67 investigation also left a deferred follow-up: the host's fire-time
entitlement pre-check still calls `getEntitlementSnapshot()` no-arg — the only
such caller — which deterministically resolves `not_configured` (the
`resolveApiAuthorization` fallback is wired nowhere); only N19's
undefined⇒dispatch semantics keep it benign.

**Decision.** Detection moves to the host process as an event-driven service:
a fork-new `autoResumeHostScheduler` (services layer, wired by
`createLocalServices` beside the task-index syncer) subscribes to
`onSessionTerminalEvent` — the syncer's true non-terminal→terminal phase diff,
which restarts never replay — and on `turn.failed` reads the session snapshot
(existing-only), classifies `projection.lastError` against the quota code
family, resolves a renderer-parity PINNED entitlement request (session model's
`providerId` + registry static account access; the quota provider resolves the
current account via the already-wired `accountRequestAuthService`), computes
the boundary via `nextEntitlementResetAt`, and creates rule-2's automation
through the EXISTING `automationService.create` — same service, validation,
cap, single write path; `AutomationRepo` stays the row owner. Boundary unknown
(quota-less/failed fetch) does NOT cancel scheduling: fall back to a probe-able
~15-min schedule and let fire-time machinery converge (follow-the-server
re-arm; quota-less dispatch per N19; a re-failing quota turn produces a fresh
failure event that schedules the next probe). Cancel collapses to row deletion
+ structural per-failure semantics: no new transition → no re-create, across
restarts; the ADR-026 suppression store and per-mount refs are deleted. The
renderer keeps the manual button/chip and polls the automation list slowly
while a banner is up so host-created rows surface. Double-create is closed at
the owner: `AutomationRepo.create` returns the existing active/paused row for
the same target+workspace instead of inserting (inside the existing
`BEGIN IMMEDIATE`), making concurrent observers (multi-window hosts, racing
manual clicks) idempotent. The deferred U67 follow-up lands with this:
`dispatchResumeTurnRun` pins the same request (provider derived from the bound
session at fire time), so exhausted readings carry a real `nextResetTime` to
follow. Setting `autoResumeEnabled` is read at failure time by the detector
(default on; read failure defaults on).

**Deliberately not built.** Renderer-side notifications/toasts for
host-initiated auto-creates (no owning renderer; the chip + Settings card are
the surfaces); pushing automation-list change events to renderers (slow poll
only while a banner is up is bounded and keeps automation list read-only);
storing the provider pin on the automation row (overloads row semantics —
fire-time re-derives from the session); suppression of dwf sessions (their
quota-classified failures are treated uniformly; CLI guards arbitrate —
non-resumable shapes settle obsolete and delete silently); detection for
agents running on remote machines from THIS desktop (detection rides
`createLocalServices` wherever the agent actually runs; remote-machine hosts
running this fork get it via their own wiring).

**Verification (real results, 2026-10-17).** Root `pnpm typecheck` 0 errors
(one iteration: detector create params needed the service-level
`recurring:false`); `pnpm lint` 0 errors / 64 warnings = unchanged baseline
(one iteration: useless spread in the new test); `pnpm
architecture:check --changed` 0 violations. Services vitest:
autoResumeHostScheduler 18/18 (detector matrix: boundary create with +1-min
margin / probe fallback on pin failure + no-provider / setting off + read
default-on / readSession failure / create failure no-retry / in-flight
serialization / post-dispose inert; repo idempotency incl. terminal-row
re-create + prompt-action isolation; pin resolver branches), policy suite
extended with the classifier matrix (22/22 with the action suite combined);
adjacent suites green: tasksStartupPreparation + tasksDatabaseMigration +
terminalOutputReplay 22/22. UI vitest: useAutoResume 10/10 (manual-only
matrix, no-auto-create regression, slow-poll fake-timers coverage); adjacent
quota suites (sessionQuotaResumeState / quotaResumeEntitlementOptions /
quotaBannerErrorClassification) 26/26. Desktop dogfood pending: the next
natural quota exhaustion exercises end-to-end scheduling with no pane mounted
(log signature `automation.resume.auto_scheduled` in the host log + a
resumeTurn row in tasks-index).

**Not contributed upstream.** Same intake situation as ADR-022; lives as fork
patches U68–U71 / N20–N21 (+ N6/N17 amended, N16 removed) on
`fix/auto-resume-host-scheduling/3.15.1` targeting patch/3.15.1.

## ADR-029: resumeTurn guard gains on-demand hydration fallback; obsolete settlement verifies persisted truth  {2026-10-18}

Third Auto-Resume failure (2026-10-18 ~00:14–00:16, after U67/N19 and ADR-028),
and the first one where scheduling and firing both worked: the host-side
scheduler detected all 4 quota failures, pinned the correct boundary
(00:14:35.496), and every resumeTurn run fired on time — then all four were
rejected `guard.resumeNoFailedTurn`, settled "obsolete" per rule 5, and their
automation rows deleted. Root cause: the guard answers "did the last turn
fail" from two in-memory stores — the core projection (loses TurnError on
every cold resume) and the v4 publisher snapshot control (hydrated from the
persisted transcript only by renderer entry points: subscribe / rowsRange /
plans). The ADR-028 dispatch resumes and commands sessions with **no mounted
renderer**, so both sources were empty (an unhydrated publisher reports phase
"draft") even though each transcript still ended in the persisted 1308 quota
failure. A blind rejection was believed as a verified negative.

The failure moved one layer down with each fix: trigger (renderer → host,
ADR-028) → fact source (mounted → on-demand, ADR-029). Mechanism spine,
store inventory, gate catalogue (G1–G6) and invariants are now recorded in
`.fork/spec-auto-resume-mechanism.md`; the standing rule: **any gate that can
veto or delete the plan must be answerable from mount-independent state —
empty in-memory evidence is *unknown*, never *not needed*.**

Fix, two named gates:

- **G4 — `ensureHydratedConversationControl`.** Third guard fallback in
  `handlers/resume-turn.ts`: consulted only when projection and snapshot
  control are both empty. The gateway method builds the projection through the
  same pipeline a renderer subscribe uses (rowsRange's construction:
  ready-flight reuse / cold-ready for non-live sessions / hydration for
  live-but-unhydrated publishers) and returns the same narrow
  `{phase, lastError}` face. Hydration failure degrades to the ADR-014
  behavior (reject); the optional host hook keeps hosts without it unchanged.
- **G6 — `classifyResumeTurnGuardRejection`.** The schedule lane no longer
  treats every guard rejection as obsolete: `resumeNoFailedTurn` is re-checked
  against the persisted sessions-index (`readSession` existing-only, content
  profile "index" — the scheduler's own source) and only a verified negative —
  or an affirmative judgment (`resumeNotIdle`, `resumeNotQuotaFailed`: the
  guard saw the fact and judged its content) — settles obsolete. A
  contradicted or unavailable re-check re-arms transiently (+15 min step,
  horizon-bounded) with a warn; row kept. Manual lane unchanged (never
  settles the plan).

Verified on Linux: bootstrap resume-turn matrix 18/18 via `tsx --test`
(12 legacy + 6 new: unmounted-dispatch dispatch, null-control dispatch,
non-quota 3008 rejection, hydrated-idle rejection, hydration-failure
degradation, live-precedence no-hydration-call); services
automationResumePolicy 22/22 vitest (16 legacy + 6 new settlement cases).
Root `pnpm typecheck` / `pnpm lint` at commit time. **Not contributed
upstream** (fork-local; same intake situation as ADR-028). Patches U74/N22
(CLI) and U75/N23 (host + services).

## ADR-030: Intent charter — .fork/INTENTS.md as the durable contract; PATCHES.md gains an Intent column  {2026-10-23}

**Context.** The 2026-10-22 triage of upstream 3.16.1 (`0a1fc56d`) against the
full series showed the replay model aging: six patches are superseded
(U49/N15 terminal replay — upstream shipped its own bounded buffered emitter;
U43/U47/U48/U52 — the `useWorkspaceTaskLists` data flow was deleted by the
project-sidebar redesign; U57 — upstream shipped a richer updater state
machine), while the resume family survives untouched with zero upstream code.
Deciding port/adapt/drop per patch re-derives intent from patch text every
version; that reasoning should be written down once.

**Decision.** Adopt `.fork/INTENTS.md` (v1) as the durable contract: I-1…I-10
plus candidates C-1 (multi-account, exp-02–04) and C-2 (web/mobile
Auto-Resume parity). PATCHES.md rows carry an `Intent` column mapping every
patch to the intentions it expresses. The sync loop becomes intention-first:
on each vendor pull, check each intention against upstream — retire patches
it now fulfills (keep the intention), re-express those it doesn't (adapt the
old patch if anchors allow; rewrite from scratch for refactored/new code).
I-5 is generalized (user) from the concrete streaming-storm criterion to
"the client meets general frontend responsiveness and performance
expectations" — enforcement is by measurement (.fork/bench/), re-express a
patch only on a measured regression. I-10 (remote terminals show output) is
recorded as a watch: upstream-covered since 3.16.1, no patch.

**Charter provenance.** Inferred 2026-10-23 from the full series across all
three lines (patch/3.15.1 U1–U67/N1–N19; hydra/patch/3.15.1-only
U68–U75/N20–N23 + ADR-028/029 + exp-02–04; hydra/patch/3.15.3-only
U54–U58/ADR-025), drafted by agent, edited/approved by user same day.

**Not contributed upstream.** Charter and intent model are fork-internal
process; nothing to contribute.

## ADR-031: 3.16.2 port — intention-first replay onto patch/3.16.2  {2026-10-23}

**Context.** First vendor sync under the ADR-030 charter. Upstream jumped
3.15.1 → 3.16.1 (`0a1fc56d`, project-sidebar rework + remote-connection UX
overhaul) → 3.16.2 (`3c5b2276`, bash direct-execution + plugin marketplace +
v4 cold-resume). The 2026-10-22 triage pre-classified the series; this port
executes it. Target: straight to `patch/3.16.2` (3.16.2's delta barely touches
fork surfaces); `patch/3.16.1` stays pristine as a checkpoint.

**Decision.**
1. `patch/3.16.2` seeded with `.fork/` (charter + intent-mapped manifest,
   superseded rows marked, branch-coverage refreshed), then the surviving
   series is replayed commit-by-commit in dependency (≈intent) order.
2. **Series provenance:** stable line = `origin/patch/3.15.1` — it now carries
   ADR-028 (U68–U73/N20–N21) via PR #87; ADR-029 (U74–U75/N22–N23) comes from
   `hydra/patch/3.15.1` (PR #88); charter `f52de4aa` was local-unpushed. Note:
   local `patch/3.15.1` and `origin/patch/3.15.1` have diverged (local has the
   charter, origin has PR #87) — reconcile on next touch, do NOT rebase the
   frozen branch casually.
3. **Dropped (superseded-upstream), code not ported, rows kept as records:**
   - U37 — upstream deleted the source-shape test (`automationScheduleInputHeight.test.ts`); nothing to re-anchor.
   - U42/U43/U47/U48/U52 — the 3.14.3-era streaming-storm family. U43/U47/U48: files deleted by the project-sidebar redesign. U52: test debt for that family. **U42 re-validated 2026-10-23 before dropping**: the registry still exists (`useGlobalTaskList`, `project-sidebar/useProjectTree` consume it) and `notifyOnce` is still queueMicrotask, but the storm *driver* (`useWorkspaceTaskLists` refresh chain + per-second membership-signature busting) is deleted; new sidebar reads a Host `projectService.readTree` projection with request-sequence guards. No measured regression → retired per I-5 ("re-express a patch only on a measured regression"), bench harness stays in `.fork/bench/` for re-measurement.
   - U49/N15 — upstream `createBufferedTerminalOutputEmitter` (same design, 1MB bound).
   - **U54–U58/ADR-025** (hydra/patch/3.15.3-only official 3.15.2/3.15.3 ports) — verified 2026-10-23 that upstream 3.16.2 carries all natively: business-prefix matching (`startsWith` in `oauthUnauthorizedRequest.ts`), `resolveOAuthBusinessCredentialValidationRequest` + nodeApiClient plumbing, dual-token batch expiry read in `restoreCachedSessionState`, `quitAndInstallState` updater machine. Porting to 3.16.2 buys them for free.
4. **NOT ported from hydra (unchanged decisions):** exp-01..04 multi-account
   experiments (C-1 candidate — their WorkspaceSidebar anchors are deleted;
   promotion = redesign, re-decide separately), the hydra-only AGENTS.md fork
   addendum (`09f37762`, self-scoped to the hydra line), `9bdcdd95` (depends on
   the exp-01 registry).
5. **Re-derives executed during the replay:** U6 (upstream gained a second
   `prepareAcceptedToolSettlement` call site — guard re-derived), U34/U35
   (upstream added migration 0005 ⇒ fork migration is №6; ledger assertions
   5→6), U53 (upstream rewrote `autoUpdaterReadyState.test.ts` +351 lines —
   dev-relaunch assertions re-located and re-aligned), U40/N10 (parity target
   `WorkspaceSidebarFooterUsageSummary` moved out of `v4/`, still present),
   U66 (tray gained the unread-badge composition — idempotence guard re-anchored).

**Outcome (executed same day).** 33 code commits replayed onto
patch/3.16.2 (+ fmt normalization, one test retarget, U76). Replay-time
findings beyond the triage: **U6** — upstream's "second settlement path" is
`settleForModelFallback`, a separate deliberate flow; the fork guard needed
no change. **U24** — upstream deleted the stale/workspace auto-archive flow
entirely; cleanup hooks re-derived onto the four surviving lifecycle methods
(`deleteTask` now rides `taskIndexSyncer.mutateSessionFacts`). **U19** —
3.16.2 added `packages/desktop/src/scheduler` to the tsc project surface,
exposing a latent unsoundness (conditional spread omitting `prompt` against a
required-field type); fixed by making `prompt` optional to match the U18 wire
schema — the 3.15.1 series never saw this because the scheduler file was not
type-checked there. **U62** — the General settings section moved into
`GeneralSectionContent`; wiring re-homed as props. **U34/U35** — upstream
shipped its own 0004_project_execution_scopes + 0006_task_group_admissions;
fork migration renumbered `0007_automation_action` (ledger 5→6). **U76
(new row)** — upstream's new `newFilesRequireManagedModule` gate flags the
fork-new files; registered per-file policy exceptions instead of adopting
upstream directories as managed modules. Verification green: root + CLI
typecheck, lint (0 errors; warnings = vendor baseline), affected suites
(services 65; ui/shared/desktop 98; autoUpdater/env/browserDataManager 108 +
U38 skip; build-time-config 7; CLI node:test 18+13), architecture check 0.
Manual desktop smoke of the resume family remains outstanding (pre-existing
debt). Push waits for the user's go (fork-no-upstream-push).

**Not contributed upstream.** Fork-internal process.

## ADR-032: hydra 3.16.x port + C-1 promotion  {2026-10-23}

**Context.** Hydra (the `zcode-hydra` test package built from the hydra dev
line) is the user's daily driver — the exp multi-account series (exp-01..04)
is load-bearing there, and the 3.15.x hydra line died with the 3.16.x vendor
jump. The 2026-10-22 triage and ADR-031 had classified the exps "not ported —
promotion = redesign, re-decide separately". The user promoted C-1 to
intent-level work on 2026-10-23 and chose the two-stop branch shape
(`hydra/patch/3.16.1` then `hydra/patch/3.16.2`) over the offered
single-stop collapse, with full scope (all four exps + the AGENTS.md fork
addendum).

**Decision.**
1. **C-1 → I-11** (INTENTS.md): multi-account is a first-class login
   topology, hydra-only by design. The patch line stays minimal; the exp
   journal in `.fork/hydra/RESEARCH.md` remains the research history.
2. **`hydra/patch/3.16.1`** = the 41-commit shared series (from
   `patch/3.16.2`) replayed commit-by-commit onto vendor `0a1fc56d`, plus the
   promoted set U78–U83/N24–N25. `hydra/patch/3.16.2` = same content on
   vendor `3c5b2276` (stop 2, built after stop-1 gates).
3. **Replay SHAs are recorded here, not per-row**: the U1–U77 rows keep the
   patch line's canonical `landed (3.16.2: …)` anchors; the hydra replay of
   the shared series produced parallel SHAs (range
   `9d1e2fc6..189e9fb4` on `hydra/patch/3.16.1`, one commit per source
   commit, same order). Exp rows carry hydra SHAs directly.

**Port-time findings (stop 1).**
- The feared exp-03 sidebar redesign did not materialize: the account pill
  and its icon cluster survived the 3.16.1 project-sidebar rework inside
  `WorkspaceSidebarFooter.tsx`; the switcher re-anchored in place and only
  `Root.tsx`'s surrounding remote-workspace JSX drifted.
- `9bdcdd95` was re-derived, not cherry-picked: 3.16.x reads cached restore
  tokens at two sites — `oauthService.restoreCachedSessionState`'s inline
  dual-token batch read (self-contained local key consts; untouched, correct
  under the registry because the mirror keeps legacy slots fresh) and the
  repo's `loadCachedSessionTokens` decrypt-fallback reader (native at
  3.16.x, absent in exp-01's base — the replay left it referencing removed
  identifiers; re-pointed to the store's exported legacy key helpers,
  `5059f4d5`).
- U76's 3.16.1 replay resolution: the upstream
  `workflow-mode-user-choice-unmanaged-edit` exception is 3.16.2-only vendor
  content and was kept out; a stray closing conflict marker slipped into the
  first resolution and broke YAML parsing (`5a218207` fixup).
- The two exp-new files (`oauthAccountStore.ts`, `useAccountSwitcher.ts`)
  hit the unmanaged-new-file gate → U82 per-file exceptions (U76
  discipline).
- exp-04: 3.16.x trimmed the 3.15.1-era login markup tests; only the
  predicate test re-anchored.

**Outcome (stop 1).** `hydra/patch/3.16.1`: replay 41 commits (1 conflict) +
7 promoted commits + U82 + ADR-032 docs + U84 + fmt (`d32880a1`).
Verification, honestly reported: root typecheck green; CLI typecheck 32/32
via inner turbo (no inner pnpm install); lint 0 errors (98 warnings = vendor
baseline); `db:schema:check` green on both baselines (U77's replayed baseline
is correct at 3.16.1 — the vendor delta did not touch the migrations module,
so 0007 is right at both versions); architecture check 0 after U82; services
suite 3511 tests → 2 ledger-assertion failures in the U34/U35 pattern's
missed third sibling (`remoteSchemaMigrations.test.ts`, fixed as U84 — note
`patch/3.16.2` still carries that stale assertion, masked by the whole-suite
push rule; flagged for the next patch-line touch) then all green; full
ui/shared/desktop batch 14,626 passed / 12 skipped / 0 failed; CLI node:test
18+13 (matches ADR-031); oxfmt clean on all 79 fork-touched files after
normalizing 5 drifters. Stop 2 (`hydra/patch/3.16.2`) recorded in the PATCHES
sync log. Push waits for the user's go (fork-no-upstream-push).

**Outcome (stop 2, same day).** `hydra/patch/3.16.2` = `patch/3.16.2`
(`d11d7610`) + the promoted set cherry-picked clean from stop 1 — 12 commits,
zero conflicts (`26d895d9..41f63b5a`; Root.tsx and loginPage.test.ts applied
without re-resolution because Root.tsx is identical across the 3.16.1/3.16.2
vendor delta and the 3.16.2 test file carries the same trim). Only doc-level
adaptation: per-branch SHAs in the U78–U84/N24–N25 rows. The fmt commit
re-normalizes two shared-series files (`command.ts`
`editUserQuery` indentation, `autoUpdaterReadyState.test.ts`) to what
3.16.2's oxfmt actually wants — `patch/3.16.2`'s own copies still carry that
pre-existing drift (never gated; vendor-baseline fmt failures are
out-of-scope). Verification, honestly reported: root typecheck green; CLI
typecheck 32/32 (turbo cache valid — the exp set adds no CLI changes and this
base was typechecked at ADR-031); lint 0 errors (98 warnings = vendor
baseline); `db:schema:check` green; architecture check 0; full
services+ui/shared/desktop unit batch 18,250 passed / 21 skipped / 0 failed;
CLI node:test 18+13; oxfmt clean on all 19 promoted-set files. Both hydra
branches are LOCAL-ONLY — push waits for the user's go
(fork-no-upstream-push), with `ZCODE_AFFECTED_TEST_BASE=origin/main` for the
new-branch affected gate.

## ADR-033: Stay on Electron 41 — accept the certifi CA exposure; heightened exploit watch  {Confirmed — user-selected 2026-10-25}

**Context.** The eMudhra/emSign intermediate-CA key compromise (published
2026-10-17/20; keys effectively public since 2025-04 via flawed key
generation) leaves every client whose *bundled* CA store still trusts the
compromised chains open to on-path MITM; revocation is no safety net for
non-browser clients. The machine-level sweep
(`~/sysinfo/incidents/2026-10-25-emudhra-ca-compromise.md`, checker-host
verified) marked ZCode desktop **Electron 41.0.3** — in both the `zcoder`
daily driver and the `zcode-hydra` test build — **vulnerable,
upstream-gated**: the 41 line was never patched upstream, and the first
fixed Electron versions are 42.11.16 / 43.8.1 / 44.9.1. Upstream
zai-org/ZCode still pins 41.0.3 (checked 2026-10-25 via GitHub API), so no
vendor pull delivers the fix either.

**Recon (2026-10-25).** A complete migration probe exists and is kept:
branch `recon/electron-42` (worktree `../ZCode-hydra-recon-e42`, commit
`64fbf7df`), findings in `.fork/drafts/electron-42-recon.md`. Bottom line:
the API-level migration is small (3-file pin diff; typecheck/lint/29 targeted
unit tests green; Node stays on 24.x so native ABI and the
`ELECTRON_RUN_AS_NODE` agent bundle are untouched), and the real cost is
install-flow rework (42 removed the postinstall binary download — bootstrap,
CI, and the zcode-hydra PKGBUILD need an explicit install step) plus runtime
re-validation (wdio service matrix, ARMS Crashpad parsing, playwright-core
pin, KDE tray matrix) — and permanent upstream divergence until upstream
moves.

**Decision.** Stay on Electron 41.0.3; accept the exposure; treat this vuln
class at heightened alert. The maintainer explicitly declines ownership of
an Electron major bump for now.

**Watch posture (alert level: elevated).**

| Signal | Source | Action |
|---|---|---|
| Electron security release **backporting the eMudhra/emSign trust update to 41.x** — none exists today (incident report: the 41 line was never patched); check every Electron security post, treat as unlikely | electronjs.org release feed / Electron GHSA | pin bump in-major (low friction; note 41.10.7 point releases do NOT carry this fix) |
| Public exploit / KEV entry or attack tooling using eMudhra/emSign chains against Electron/bundled-store clients | CISA KEV, GitHub advisories, security press | escalate: execute the recon migration map on the hydra line out of band |
| eMudhra/emSign event developments (newly named chains, revocation/trust-store changes) | emudhra.we-have-a-problem.com, CT monitoring | re-probe the running app: checker-host fetch returning HTTP 200 = still exposed; TLS error = safe (package/lockfile scans cannot see compiled-in roots) |
| upstream bumps to ≥42.11.16 | zai-org/ZCode `packages/desktop/package.json` | ride the vendor pull; the recon checklist enumerates the validation debt |

**Detection.** The Fri 21:30 PKGBUILD-review and Sat 10:00 vulnscan
automations carry this item via `~/sysinfo/SECURITY-INVENTORY.md` R14; the
checker-host probe tests the compiled-in store directly. The recon pin
(42.11.18) is ≥ the first fixed version (42.11.16), so the preserved map
targets a fixed runtime.

**Revisit triggers.** Any watch action firing; an upstream bump; or the
maintainer choosing to take on the maintenance burden. In every case start
from the recon map — do not re-derive it.

**Alternatives rejected.** Adopt 42 now (maintenance ownership declined);
patch CA trust in-app (new unvalidated divergence surface); rely on 41.x
point releases (per the threat model the fix is not backported).

## ADR-034: hydra dev line consolidated into the patch lines {2026-10-29}

User decision 2026-10-29: hydra is stable — its content becomes the patch
line's content; the separate dev line is retired.

- Merges (hydra → patch; merged trees outside `.fork/` verified byte-identical
  to the gate-green hydra tips — ADR-032 stop-1/stop-2 suites, PR #87/#88
  gates): `patch/3.16.2` ← `hydra/patch/3.16.2` (`5b9cc63b`), `patch/3.16.1` ←
  `hydra/patch/3.16.1` (`cc0e9613`), `patch/3.15.1` ← `hydra/patch/3.15.1`
  (`13a396aa`). All merge conflicts were `.fork/`-only.
- Branches removed (local + origin): `hydra/patch/3.15.1`, `hydra/patch/3.16.1`,
  `hydra/patch/3.16.2`; plus origin-only `hydra/patch/3.15.3` (tip `d4eb414a`)
  without a merge — the 3.15.2/3.15.3 port line was already
  superseded-upstream (ADR-031 verdicts stand); its one re-used patch
  (`9bdcdd95`) was re-derived as U78's 3.16.x adaptation. Hydra tips except
  3.15.3's remain reachable as merge parents; 3.15.3's is recorded here by SHA.
- I-11 (multi-account) is expressed on every patch line from now on; the
  "hydra-only by design" statuses flip in this commit. U83's AGENTS.md
  addendum is re-scoped to the fork patch lines.
- The ZCode-hydra worktree is retired and the zcode-hydra PKGBUILD with it
  (its build source was the worktree's committed HEAD). The daily driver
  collapses into the zcoder package: `v3.16.2-fork.2` is built from the
  consolidated `patch/3.16.2` per ADR-024 identity rules.
- Numbering continues globally: next free **U87 / N26 / ADR-035**. Future dev
  happens directly on `patch/<release>` (short-lived feature branches off it,
  as the exp branches were); there is no standing dev line.
## ADR-036: 3.17.1 port — series replay onto patch/3.17.1; business-UT retirement handled by engineering-manifest re-homing {2026-11-02}

**Context.** Upstream jumped 3.16.2 (`3c5b2276`) → 3.17.1 (`a60ba6a7`) in one
vendor-squash (5,231 files). 3.16.3 was never open-sourced (handled separately
on `patch/3.16.3` per ADR-035). 3.17.1's structural changes: App business UTs
retired (packages/ui/test 1146→115; the vitest gate becomes the explicit
`scripts/engineering-test-files.json` engineering manifest +
`test:engineering:affected`), pnpm-workspace migration, `.oxlintrc.json`,
protocol-v4 churn (TTFT/telemetry), cross-device config data-sync.

**Decision.**
1. `patch/3.17.1` seeded fresh off the tag; the full consolidated series
   (`3908cf15` = patch/3.16.2 tip) replayed commit-by-commit (45 picks landed,
   5 skipped empty, 7 conflict resolutions).
2. **Retired test homes:** upstream deleted the suites U34/U35/U36/U38/U53/
   U84/U85 pinned assertions into, and the oauthService/sidebar-tooltip test
   additions of U79/exp-03. Per I-8/I-9 these rows are `retired @3.17.1 (test
   home deleted upstream)` — the fork behavior they pinned lives in fork-new
   files and their behavioral coverage moved to the re-homed fork-new tests.
   U81's predicate matrix was re-homed as a fork-new file.
3. **U87 (new row):** all fork-new vitest tests registered in
   `scripts/engineering-test-files.json` (11 entries). The manifest is a
   vendor file; the edit is registered and gated like any U-row (I-8).
4. **I-12 re-check:** upstream 3.17.1 pins node 24.14.0 on every surveyed
   surface (mise.toml, .node-version, .nvmrc, CLI engines) — still below the
   24.22.1 first-fixed threshold → U86 re-applied unchanged; the
   `third-party/inventory.json` hash for `apps/zcode-cli/package.json` was
   recomputed post-U86 (sha256 over the current file).
5. **Conflict re-derives (all intent-first):** `turn.ts` — upstream's
   `appendInterruptMarker` import coexists with the fork sanitizer import;
   `SessionPane.tsx` — upstream renamed `resolveMcpUnavailableNotice` to
   `resolveMcpUnavailableNoticeInPartition` (stale fork-side imports of the
   old name dropped); `architecture-policy.yaml` — the fork exceptions block
   appended after upstream's grown exception tail (U76 note updated to 3.17.x);
   `oauthCredentialRepo.ts` — 3.17.1 changed the import block shape the
   exp registry adaptation re-derives against; `.fork/` doc conflicts resolved
   to the incoming (later) fork states.
6. **Skipped as empty/obsolete:** fmt commits `27159601`/`18cfdcf5`
   (replaced by a scoped oxfmt pass over the 104 fork-touched files — the
   vendor tag itself is NOT fmt-clean globally: a full `pnpm fmt` would touch
   1,746 files and must not ride a fork commit), and the duplicate U86 pair
   `55bdedc6`/`88619eb6` (ADR-034 merge artifacts).

**Outcome.** ~50 commits: 45 series picks + re-derives (U15, U87, scoped fmt)
+ this meta record. **Port findings fixed in-flight (each its own commit):**
(a) exp-02 silently dropped out of the replay — re-applied against the
re-derived store key helpers; (b) 3.17.1 closed an import cycle through
session-residency → server-operations → v4-bridge → executor → handlers/index
that TDZ'd the fork handler — residency helper now loaded dynamically at the
call site (fork-new file only); (c) the scheduler `prompt` soundness issue
(U19) re-surfaces at 3.17.1 exactly as at 3.16.2 — re-fixed; (d) the U15/U87
edits were accidentally wiped by the fmt-revert and re-landed as a fix-forward
with a corrective message; (e) N17's RTL dependency is gone upstream — suite
rewritten on React 19's built-in act with a local harness, no dependency
re-introduced.

**Gates (real results, 2026-11-02):** root typecheck 0 errors; CLI turbo
typecheck green; lint 0 errors / 85 warnings (3.17.1 vendor baseline, none
fork-introduced); `test:engineering` full manifest — 166 files / 1072 tests
passed, 8 skipped (includes all 11 re-homed fork suites); CLI node:test via
tsx — bootstrap 18/18, core 13/13 (after the cycle fix); architecture:check
--changed 0; db:schema:check compatible. Manual desktop smoke of the resume
family remains outstanding (pre-existing debt, carried).

**Not contributed upstream.** Fork-internal process.

## ADR-041: 4.0 port — series replay onto patch/4.0.0; oauth CAS re-derivation; 0007 renumber {2026-11-25}

**Context.** Upstream v3.17.1 → v4.0.0 in four vendor squashes (5 commits,
~7.7k files, +587k/−73k): v3.17.2 (patch), v3.18.0 (monster: design-plugin +
design-runtime, Extension Host + plugin-api, preinstalled document toolchain,
session-control package, conversation-session e2e fixtures), v3.18.1/.2
(patches), v4.0.0 (native helpers, CUA broker-in-process; a version bump, not
an architecture break — no protocol v5). Pre-port assessment found ZERO
intent retires (user-confirmed 2026-11-25): no upstream resumeTurn/autoResume
or multi-account coexistence; node pins still 24.14.0; force-update gate
alive. Strategy {Confirmed — user-selected 2026-11-25}: cherry-pick with an
I-11 re-derive fallback; execute the port in the same session.

**Decision.**
1. `patch/4.0.0` seeded off tag v4.0.0 (`a4b44451`) in worktree
   `~/ngjunsiang/ZCode-4.0.0`; `.fork/` seeded from the 3.17.1 tip first
   (fb503e3f), functional commits cherry-picked `-x`, meta squashed last.
2. **I-11 re-derived, not merged (the fallback fired):** upstream 4.0 rebuilt
   `oauthCredentialRepo.ts` on a snapshot-CAS session (`commitSession`/
   `loadSessionSnapshot`/`deleteUnreadable`; single atomic login write) while
   exp-01 delegates to the account registry. Hybrid kept upstream's CAS
   surface verbatim (commitSession stays the only legacy-mirror writer in
   upstream flows; saveTokenSet keeps its CAS boolean) and re-expressed the
   registry semantics through `OAuthAccountStore`: active-*/mirror reads,
   profile routing by accountId identity (exp-02 refinement), clear* family,
   and a `syncRegistryAfterSessionCommit` hook that records the login in the
   registry after a successful CAS commit (registry failure never fails the
   committed login). exp-02's multi-step save + rollback is REPLACED by the
   atomic commit; only its freeze-before-write survives
   (`freezeCurrentActiveTokens` before commitSession) because the shared
   `zcodejwttoken` slot is still the one cross-provider conflict. Upstream's
   new `zai_cn` provider family is carried in KNOWN_OAUTH_PROVIDER_IDS (the
   corrupt-wipe test expectation extended accordingly).
3. **Migration renumber:** upstream 4.0 took the `0007` slot
   (`0007_task_permanent_deletion`); the fork migration renumbered
   `0008_automation_action` (predicted in the pre-port assessment). The
   legacy-row replay test retargeted to the new ledger id.
4. **4.0 settings rework:** toolGrouping* settings are gone upstream — stale
   hunk context from the ADR-026 pick was dropped (props, handlers, helper
   params, type fields); `autoResume*` props re-plumbed into
   AgentBehaviorSectionContent. Upstream unified the composer error banner
   (`composerBanner` useMemo) — the fork's useQuotaResume/useAutoResume hooks
   compose alongside it and `showQuotaBanner` gained the quotaResume un-grey
   term.
5. **I-7 watch re-checked:** `resolveBusinessCredentialValidationRequest`
   still natively present (node.ts + nodeApiClient.ts) after the oauth
   rework. I-12 re-checked: pins unchanged → U86 re-applied; SEA license
   material re-registered against the regenerated inventory (merged
   sources.json byte-identical with the 3.17.1 fork version — same recorded
   sha256).
6. **U15** (desktop package version pin) upstream-covered at the value level:
   4.0 added no version field, so the fork pin re-lands as `"4.0.0"`; the
   separate U15 pick reduced to a no-op and was dropped.
7. **Repair commit:** the U93 pick's manifest conflict was resolved with a
   truncated union; restored from the last-good state (189 entries) + the
   watchdog entry → 190 entries (3036fbfc). U19/U18's `prompt?:` scheduler
   protocol edit silently lost in an auto-merge — re-applied (both .ts and
   .d.ts).

**Skipped (content re-derived elsewhere, per ADR-036 precedent):** all
fork(meta)/port commits (series seeds, ADR records, PATCHES row updates,
3.17.1-specific re-derives 3a82db9b/62afff17/488332f8/b9deec00 and friends);
U87's manifest re-homing re-derived during the picks (+ U88/U93 entries).
68ddb24b's loadCachedSessionTokens registry-key adaptation folded: upstream
4.0's active-provider guard is satisfied by the mirror freshness invariant.

**Anchors.** PATCHES.md row anchors are last refreshed for 3.17.1 and DO NOT
reflect 4.0 line numbers (the header states anchors are re-find-by-symbol
hints, never line numbers). The per-release re-anchor pass is part of the
release run before any push, same as ADR-037 did for 3.16.3.

**Gates (real results, 2026-11-25):** root `pnpm typecheck` exit 0 (one
in-flight fix: the scheduler `prompt` soundness re-fix above); `pnpm lint`
exit 0 (552 warnings — vendor baseline, none fork-introduced);
`test:engineering` fork suites: oauthAccountStore 17/17, automation family +
quota banners + useAutoResume + schedulerMisfire + memoryBudgetWatchdog +
agentHeapCapEnv — 78/78 after the 0008 retarget; full `test:engineering`
manifest 187 files passed / 3 skipped, 1233 tests passed / 27 skipped;
`db:schema:check` compatible; `architecture:check --changed` 0 violations;
CLI turbo suites 23/24 packages green + dynamic-workflow-runtime 109/109
solo — two vendor-infra findings: (a) turbo 2 strict env mode strips LC_ALL,
and this box generates only C/C.utf8 locales, so GNU tar escapes non-ASCII
names and the site-plugin stage test fails under turbo — run CLI suites with
`--env-mode=loose` + `LC_ALL=C.utf8` (passes 7/7); (b) the
dynamic-workflow-runtime sandbox suite has 5s test timeouts that cannot
survive full-parallel turbo contention on this 16 GB box (49 timeouts at
load 38–65, 109/109 in 13.4s solo) — run that package solo or accept
`--concurrency` tuning. Both are box characteristics, not fork regressions. **Outstanding before release run:** full engineering manifest
(`test:engineering` all 190 files), `architecture:check --changed`,
`verify:pre-push` with `ZCODE_AFFECTED_TEST_BASE`, PATCHES.md re-anchor,
desktop smoke of resume + account-switcher families, CLI/CUA suites, and the
[/tmp + OOM] single-heavy-job discipline held throughout (typecheck needed
NODE_OPTIONS=6144 heap after 4.0's package growth).

**Not contributed upstream.** Fork-internal process.

**Debt closure addendum (2026-11-25, post-restart).** The two outstanding
pre-release items closed on the running 4.0.0-1 build:
1. **PATCHES re-anchor**: scripted audit of every Anchor cell against the
   v4.0.0 tree — 66/66 anchor symbols present, 0 partial/gone; the only
   on-disk-absent F/N rows (N15 terminalOutputReplay test, N16
   autoResumeSuppressionStore) are historical and correctly marked.
   Provenance block + sync log updated; no row rewrites needed.
2. **Runtime verification on the restarted app** (desktop smoke, automatable
   half): process = `/opt/ZCode/zcode` (4.0.0-1 payload) inside the
   `app-zcode-managed-*.scope` with the full budget live (MemoryHigh=6G /
   MemoryMax=8G / MemorySwapMax=4G); `[memory]` heartbeat carries the cgroup
   facts (`memHighMib=6144/swapMaxMib=4096`) on main + utility_host +
   renderer; note a stale empty `app-zcode-2127.scope` unit from the
   pre-restart launch lingers (harmless; GC candidate). The interactive half
   (quota-interrupted resume click-through, account-switcher popup) remains a
   carried manual item per ADR-036 precedent — logic-level suites for both
   families (useAutoResume, quota-banner, oauthAccountStore) ran green on
   this exact tree during the port.
3. **Interactive smoke (user visual pass, 2026-11-25):**
   - **I-11 account switcher: PASS** (user screenshots) — switcher popup
     beside the pill lists both coexisting logins (JS + Nanyang Junior
     College) with the active account checked and sorted first; switching
     flips the active entry and the mirror follows; Add account/Disconnect
     present. First real-coexistence exercise of exp-01..04 on 4.0.
   - **I-1/I-2 resume family: PASS on a REAL quota failure** (2026-11-26
     ~00:00, user screenshot — the standing watch from item 2 paid off
     same-day): `ConversationQuotaBanner` rendered on a genuine 5-hour
     usage-limit interruption with the **Resume** button, the
     **Auto-Resume scheduled chip counting down to the server reset
     boundary** ("✓ Auto-Resume 00:51 · click to cancel" vs reset
     00:49:31 — host-side ADR-028 scheduling detected the failure and
     pinned the reset time), and upstream's Upgrade button alongside.
     First real-quota exercise of the family on 4.0. Auto-resume FIRE +
     settlement at the reset boundary observed only in log terms — the
     chip's presence already verifies detection + scheduling; settlement
     rules (G6) stay covered by N23 suites.

**Not contributed upstream.** Fork-internal process.

## ADR-040: Memory-budget watchdog — warn, never act {2026-11-20}

Hang #10 (sysadmin `incidents/2026-11-20-zcode-hang10-cap-throttle.md`, 11-20
06:22–06:41): a 2d9h instance sat at its 3G swap cap; a phone-remote agent
burst pushed the capped scope over `MemoryHigh=4G` while the node sat at
free-pages 0 → reclaim-throttle freeze, force-kill, sessions lost. No guard
fired — oomd's pressure rule is blind to throttled-but-not-stalling cold
anon, kernel OOM never fired (swap device 29%), and the app held the
warning data in-process (N26 counters) but evaluated no thresholds.

**Decision (AUQ, user-approved):** implement the U93/N27 watchdog
(spec-memory-bounding.md S7, intent I-13): main-side threshold state machine
over the existing 10s sample tick — warning at swap ≥85% cap sustained ~5
min, critical at mem ≥95% high sustained ~2 min, hysteresis-based clear,
edge-triggered emission only; surfaces = `[memory]`-adjacent warn/error logs
(automation-visible in journald), a RootShell banner, and at critical an OS
notification whose copy is composed renderer-side (main has no locale
context — desktopNotifications.ts constraint).

**Explicitly rejected:** automatic actions — no auto-restart (the restart
itself allocates into a throttled scope), no session killing, no admission
refusal (rule 7). Root causes stay untouched per user's complexity rule:
persisted-session-store pruning and session-runtime lifetime management are
features, not patches. Wrapper knob rebalance (swap cap raise /
MemorySwapHigh) shelved — trades away the #7/#8 oomd-bias protection and
needs a live validation window; can combine later.

**Numbering:** ADR-038 stays reserved for the S4 per-session-cgroups
decision; ADR-039 belongs to the pending link-menu backport
(agent/link-copy-menu/u89, unmerged) — global numbering continues at
**ADR-041 / U94 / N28** after this row.

## Retirement record: patch/3.14.3, patch/3.15.1, patch/3.16.1 deleted locally {2026-11-02}

Release-run decision (user-set scope): the three old patch lines are retired
on this machine — `patch/3.16.2` stays as the rollback line until a newer line
verifies and installs; `patch/3.17.1` is the ported stable candidate;
`patch/3.16.3` carries the reconstructed 3.16.3 (ADR-035). Local branches
deleted; **origin copies are NOT deleted until the user's explicit push-go.**
Tips at deletion: `patch/3.14.3` = `2b8841d6`, `patch/3.15.1` = `9529fe40`,
`patch/3.16.1` = `c94c973a`. Recovery: `git branch <name> <sha>` (or from
origin).

## ADR-042: Memory-budget graduated response — chip in the top bar, rotating operator actions, watchdog-guided agents (U95/N29) {2026-11-30}

The 2026-11-30 episode (scope pegged at the 4G swap cap for hours at mid
RAM; host globally 14.1/15Gi swapped) showed S7's warning reaching nobody
with an action: the RootShell overlay covers the pane-header session menu,
and neither agents nor operator get direction. Same day, the operator
resolved the pressure by disabling unused plugins — the remediation exists
but is not surfaced.

**Decision (user-directed design session 2026-11-30):** amend ADR-040's
"warn, never act" to "warn, then ADVISE — never auto-act". Three slices in
S8 (spec-memory-bounding.md): (1) the banner becomes a compact chip inside
the top bar (DesktopTopOverlay), red at critical (D1/D2); (2) the chip shows
one rotating operator action at a time (30 s, hover-pause), executing
in-place behind confirm dialogs (D3/D4) — disable-plugins opens the filtered
Marketplace, close-idle-agent-browsers runs a new IPlatformService main-side
kill (ms-playwright-mcp chrome with idle-owning pairs), restart-app
relaunches; (3) on critical escalation or a warning episode reaching 30 min
(`sustainedWarning`, N29), the renderer injects a guidance message into
every BUSY session via v4 guide delivery (D5/D6 — idle sessions excluded:
guide would start a turn).

**Still rejected (carry-over):** automatic destructive response — no
auto-restart, no automatic session/workspace killing, no admission refusal.
Actions are confirm-gated operator choices; agent messages are advisory
steering only. Root causes (MCP-pool idle-retire, session lifetime, registry
pruning) remain separate slices per the complexity rule.

**Numbering:** continues **U95 / N29**, intent I-13 (memory bounding,
unchanged). Next: U96 / N30 / ADR-043.

## ADR-043: Memory-budget chip action gating — availability-driven rotation and honest zero-kill toast (U96/N30) {2026-12-08}

The first real S8 episode (2026-12-02) showed the chip's action catalog
firing blind: "Close idle agent browsers" sits in the rotation
unconditionally, so with no agent browser attached the operator was offered
a remediation that could do nothing — and confirming it produced a success
toast "Closed 0 browser process(es)", success framing on a no-op. Same
episode surfaced a killer defect: the busy-sampling walker recursed into
chrome subtrees, so routine renderer CPU ticks falsely marked idle pairs
busy and idle browsers could never be selected (fixed separately in
32f116d2 — sampling now truncates at the chrome main process).

**Decision (user-approved 2026-12-08):** gate the action on main-side
availability instead of renderer probing. (1) `MemoryBudgetWarningPayload`
gains optional `hasAgentBrowsers: boolean`, computed in main per telemetry
tick by a zero-sleep `/proc` scan (existence of an attached
`ms-playwright-mcp` chrome under an `@playwright/mcp` pair — idleness is
NOT evaluated per tick; the 1.5s busy sample stays click-time-only, and a
fully-busy fleet degrades to the neutral toast at click). The scan flows
into `evaluateMemoryBudgetSample` as an observation input — the watchdog
stays a pure state machine (no IO, no new timer; ≤1-tick lag, the same
idiom as the N26 cgroup counters) — and is attached to warning/critical
payloads only when true. (2) The chip includes the action only when
`hasAgentBrowsers === true` AND the `platform.closeIdleAgentBrowsers`
capability exists. (3) `killed === 0` at click emits a neutral info toast
(`app.memoryBudget.noBrowsersClosed`), never a success-framed "Closed 0";
the rotation self-corrects on the next ≤60s watchdog refresh — no
post-click re-probe IPC. ADR-042's "advise, never auto-act" stance is
unchanged: this gating is presentation honesty about an existing operator
action, not a new action class.

**Numbering:** continues **U96 / N30**, intent I-13 (memory bounding,
unchanged). Next: U97 / N31 / ADR-044.

## ADR-044: 4.2.0 port record — commit-by-commit replay onto patch/4.2.0 {2026-12-09}

**Context.** Upstream published v4.2.0 source as an untagged main sync
commit `82a618d4` (no `v4.2.0` tag; tags stop at v4.0.0 — the same pattern
as 3.18.0/3.18.1). The official CDN stable electron release is also 4.2.0
(AppImage published 2026-12-07); mirror `main` fast-forwarded to
`82a618d4` and pushed to origin same day with pre-push gates green
(architecture OK / 0 violations; the affected gate selected the whole
suite, skipped non-blocking). Port executed in the awt-registered worktree
`~/ngjunsiang/ZCode-4.2.0`, branch `patch/4.2.0`.

**Decision.** Commit-by-commit replay (cherry-pick) of the whole
66-commit series `a4b44451..acc04eb3` (the `origin/patch/4.0.0` tip) onto
`82a618d4`, oldest first, conflict resolutions per PATCHES.md row intent
(the ADR-030 loop). Result: 67 commits on `patch/4.2.0` — 66 replayed +
one new U15 re-expression commit `7b4cafc0` bumping
`packages/desktop/package.json` version to 4.2.0. Zero intent retires;
zero re-derivations beyond re-expression.

**The 9 conflict resolutions** (source → replay SHA):

- `third-party/inventory.json` (`20052256` → `403707b0`): neither side's
  hashes were correct — upstream 4.2.0 rewrote the ledger while the fork's
  node-pin commit had already changed `apps/zcode-cli/package.json`;
  resolved by computing the real sha256 of the current files. Upstream's
  24.14.0 license entry kept, the fork's 24.22.1 entry additive (both stay
  in sources.json).
- `architecture-policy.yaml` (`8761fcc6` → `bccb704f`): both-append merge
  — upstream 4.2.0 added 4 new exception entries (incl.
  `linux-window-transform-state`); the fork's fork-resume-family-files
  block appended after.
- `useRootOAuthEffects.ts` (`5284859a` → `a9f86250`): param-union —
  upstream added `flow?: "polling" | "deep_link"`, the fork adds
  `successTelemetryElementName?: string`; both kept. This commit also
  carries the stray conflict-marker cleanup in architecture-policy.yaml
  missed by the `bccb704f` resolution (replay anomaly, noted in its
  message).
- `ConversationQuotaBanner.tsx` + `SessionPane.tsx` (`8fda686f` → replay,
  then `8d16f6b8` → `ff8f3608`): upstream 4.2.0 restructured the banner
  (fragment + conditional `visible` prop + credits buy/history actions +
  embedded webview). REPLAY ANOMALY: the `8fda686f` resolution was first
  committed with unresolved props/type conflict hunks (markers) in both
  files; the immediately-following U25 replay (`ff8f3608`) rebuilt
  `ConversationQuotaBanner.tsx` from the pristine 4.2.0 base plus the
  U7/U25 deltas (resume prop+button, `!resume` dismiss guard per scenario
  7, autoResume prop+chip) and completed the SessionPane merge — final
  tree verified correct; anomaly recorded honestly rather than rewritten.
- ADR-018 (`7b7b492a` → `d38cde55`): `resumeApplicable` gate on the Resume
  button in the 4.2.0 banner structure.
- ADR-019 (`ba509007` → `0d591cb3`): autoResume visibility condition
  re-expressed (reset-boundary / scheduled-automation keyed, not
  entitlement availability) in HEAD's always-mounted banner call.
- `useV4SessionQuotaBanner.ts` (`dd1e0589` → `f7149cb4`): import union;
  the classifier call (`classifySessionQuotaBannerError`, cold-restore
  attribution fallback) replaced three inline resolver calls — three
  now-unused upstream imports trimmed (lint-clean).
- `test-ids.ts` (`5769c0f6` → replay): both-append — upstream's
  browser-extension TIDs + the fork's `TID_SETTINGS_AUTO_RESUME_SWITCH`.

**Gates (real results, 2026-12-09, all run in the worktree):** root
`pnpm typecheck` PASS (6G heap); `pnpm lint` 0 errors, and 0 new warnings
on the four fork-touched UI files (29 vs 29 against upstream main,
per-file oxlint); CLI turbo typecheck 34/34 (required port gate since
ADR-041); full engineering manifest (192 files): 1276 tests passed,
27 skipped, 1 failed — `e2eRuntimePaths.test.ts` asserting `[]` offenders
but finding `browser/settings/manual-review/pending/browser-default-browser-setting.test.ts`
(an upstream 4.2.0 fixture violating upstream's own new assertion) —
REPRODUCED identically on clean vendor main `82a618d4`, so vendor-own
failure, document-and-skip per I-8 (never `--no-verify`);
`architecture:check --changed` OK / 0 violations.

**Anchor audit: 23/23 effective** — scripted symbol checks across the
fork∩upstream-changed intersection (42 files). The single apparent miss
(`useAutoResume` in `scripts/engineering-test-files.json`) is an
audit-pattern artifact: the manifest is bit-identical to patch/4.0.0's
plus upstream's own one-line addition (`e2ePdfPageLimitFixture.test.ts`),
and that 4.0 state was already validated by ADR-041's full-manifest run.

**Intention re-check (per-version loop step 2):** I-1/I-2/I-3 — upstream
4.2.0 still has no `resumeTurn` anywhere (grep over the vendor tree) →
fork-only, survive unchanged. I-12 — upstream still pins node 24.14.0
everywhere (mise.toml, engines, `.node-version`/`.nvmrc`, e2e Dockerfiles;
verified by the pnpm engine warning during the gates) < 24.22.1 threshold
→ U86 re-applied by replay to 14 files. I-4 — upstream touched only
validation.ts/taskIndexRepo.ts near the scheduler, automation-types
untouched → survives. I-6/I-11/I-13 — replayed cleanly, no upstream
obsolescence found. U15 — upstream still ships no desktop version field →
re-expressed with value 4.2.0 (`7b4cafc0`).

**Decision/next:** port accepted; tag `v4.2.0-fork.1` at the meta commit
on `patch/4.2.0` and push branch+tag to origin (affected-test base
`origin/main`). Next numbering: **U97 / N31 / ADR-045**. Packaging
(zcoder 4.2.0-1) is a separate release step pending operator go.

**Not contributed upstream.** Fork-internal process.
