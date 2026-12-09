# ZCodeR intent charter

**v1, adopted 2026-10-23 (ADR-030).** This file is the durable contract of the
fork: what ZCodeR is, and the intentions every patch fulfills. PATCHES.md rows
carry an `Intent` column referencing the IDs below. Intentions survive version
bumps; patches are per-version expressions that can be adapted, rewritten, or
retired.

**Status lines updated at the 4.2.0 port (ADR-044, 2026-12-09).** v4.0.0 →
v4.2.0 in one replay (worktree `~/ngjunsiang/ZCode-4.2.0`; untagged vendor
sync `82a618d4`); zero intent retires — resume family still fork-only (no
upstream `resumeTurn`), node pins still below threshold (upstream
24.14.0 < 24.22.1), scheduler/auth/memory/Linux families survive; U15
re-expressed (4.2.0); one vendor-own manifest failure documented
(`e2eRuntimePaths`, I-8 document-and-skip). 4.0's re-derivations (oauth
snapshot-CAS, migration 0008) stand; row anchors remain 3.17.1-era symbol
hints pending the release-run re-anchor pass.

## What ZCodeR is

ZCodeR is my personal daily-driver build of ZCode: the AI coding workbench I
actually run, on Arch Linux, installed as the `zcoder` pacman package. It exists
because upstream develops for Windows/macOS, their own update channel, and a
different plan shape — and waiting for them is not a strategy. The daily
workflow runs on a metered Z.ai plan, so quota interruptions are a first-class
UX problem here, not an edge case.

ZCodeR stays as close to upstream as a minimal, manifest-registered patch
series per release allows, so every version bump is cheap and every divergence
is deliberate and documented — never an accident.

## The intentions

Patches are per-version expressions of these intentions. On each new vendor
version: check every intention against upstream — if upstream now fulfills it,
retire the patch and keep the intention; otherwise re-express it (adapt the old
patch, or rewrite from scratch where the code moved). An intention with no
current patch is still an intention (upstream-covered, or a watch).

### I-1 Quota-interrupted sessions are resumable
A turn killed by quota exhaustion resumes with one click from the failure
point — model-only continuation, no prompt re-entry, no context loss — and
still works after a full app restart (cold restore). Resume rides upstream's
own command/CAS/admission machinery; it never invents parallel paths.
- Expressed by: U1–U4, U7–U14, U36, U39–U41, C1, N1–N5, N10–N13
- Status @3.16.2: fully survives — zero upstream code; U6 re-derived
  (upstream gained a second settlement path), U40/N10 re-anchored (sidebar
  parity target moved out of `v4/`, still present).

### I-2 Quota recovery is automatic — and trustworthy
By default, a session that dies on quota schedules its own recovery at the
server's next reset boundary (one-shot, self-cleaning). Trust rules: user
cancellation wins and is never un-proposed; the fire-time decision verifies
rather than assumes — entitlement pinned, quota-less readings dispatch per
policy with a warn, never silently abort; scheduling is host-side so
unmounted/remote sessions are covered; finished schedules settle honestly
(obsolete → recorded, retries never double-run). Desktop-first: web/remote
surfaces get it only where the automation RPC exists.
- Expressed by: U16–U35, N6–N9 (v1); U59–U65, N16–N17 (default-on, ADR-026);
  U44/U45 + U67/N19 (reliability, ADR-018/019); U68–U73/N20–N21 (host-side,
  ADR-028); U74–U75/N22–N23 (hydration fallback + obsolete settlement,
  ADR-029) — hydra-only on 3.15.x, ported to patch/3.16.2 2026-10-23.
- Status @3.16.2: fully survives — zero upstream code.

### I-3 Failure handling is honest, in both directions
Never retry the unrecoverable; never silently give up on the recoverable.
Terminal business codes veto stream-recovery retries even when a transient
code matches; a quota-less entitlement reading is not evidence of exhaustion —
dispatch per policy and log it.
- Expressed by: U5/U6 (terminal veto), U67/N19 (quota-less readings)
- Status @3.16.2: survives; U6 re-derived for upstream's second settlement
  path. Cross-cutting principle — overlaps I-2 by design.

### I-4 Scheduled client-side work is reliable
The desktop scheduler (automations + auto-resume) is correct for its users:
one-shot work cleans up after itself, retries are exempt from the misfire
guard (re-arms are retries, not misfires), failures are observable (warn, not
silent), and run history survives row deletion.
- Expressed by: U20/U21/U24, U46/N14, N7
- Status @3.16.2: survives; re-anchored at the port — upstream added an off-peak claim lane
  to the same scheduler; keep the two paths semantically separate.

### I-5 The client meets general frontend responsiveness and performance expectations
Responsiveness and resource use are product requirements, not afterthoughts:
interactions stay snappy, long sessions never degrade the UI, and RPC/render
volume stays proportional to what the user is doing rather than to frame
counts or background churn. This is an acceptance criterion enforced by
measurement when needed (bench harness in `.fork/bench/`); fixes are
per-version expressions — e.g. the 3.14.3-era streaming-storm patches
(U42–U48/ADR-016), retired at 3.16.1 when upstream's project-sidebar redesign
removed the storm path. Re-measure after data-layer/UX redesigns; re-express a
patch only on a measured regression.
- Expressed by: U42–U48, U52, ADR-016 + bench harness (.fork/bench/)
- Status @3.16.2: family fully retired — U42 re-validated 2026-10-23 (the
  storm driver `useWorkspaceTaskLists` + membership-signature busting were
  deleted upstream; remaining per-frame `notifyOnce` is microtask-batched and
  consumers render from cached registry state — no measured regression,
  re-express only on measurement); the
  criterion remains, now stated generally.

### I-6 Linux is a first-class platform
ZCodeR ships and develops on Linux as a peer of Windows/macOS:
- Packaging: single-target release builds; pacman owns upgrades — builds must
  not be hard-locked by server force-update gates (build-time kill switch,
  default-safe).
- Desktop UX parity: tray menus must work on Linux SNI hosts (stale-id click
  drops).
- Dev workflow: Linux dev shells work (desktop package version field,
  supervised dev relaunch, fork launcher dev.sh/dev.ps1 with owned OAuth
  deep-link callbacks).
- Expressed by: U15, U50/U51 (ADR-024), U66/N18 (ADR-027), ADR-021,
  47c05f65, .fork/dev.sh + dev.ps1; PKGBUILDs in ~/sysadmin/aur/
- Status @3.16.2: all survive; U66 re-anchored (tray gained a badge pipeline).

### I-7 Auth survives real-world topology
Sign-in and credential validation work against the actual API surface
(business/pay endpoint prefixes, shared-JWT session restore), not just the
happy path; sessions survive restarts.
- Expressed by: U54–U56 (ADR-025, hydra/patch/3.15.3 only) — **retired at
  3.16.2: upstream carries all three fixes natively** (verified 2026-10-23:
  `startsWith` business-prefix matching, `resolveBusinessCredentialValidationRequest`
  plumbing wired in node.ts, dual-token batch expiry read in
  `restoreCachedSessionState`; plus the U57 `quitAndInstallState` machine).
  They were upstream's own official 3.15.2/3.15.3 releases; the hydra line
  only back-ported them.
- Status @3.16.2: fulfilled upstream — patches NOT ported; intention kept as
  a watch on auth/updater changes.

### I-8 Gates stay green, honestly
Fork edits keep upstream's test gates green without evasion: fork-forced
assertion updates are registered rows; vendor environment-dependent failures
are document-and-skip (never --no-verify); affected suites run before
landing, every time.
- Expressed by: U34–U38, U52, U53, vitest conversions, ADR-013 addendum
- Status: process intention, permanent.

### I-9 Every divergence is known and deprecatable
The fork is self-documenting: PATCHES.md as the single source of truth for
ours vs upstream's, an ADR for every decision, .fork/ tracked on patch
branches, and this charter as the contract patches fulfill. Superseded
patches are deleted, never left as dual paths.
- Expressed by: ADR-013/017, 5a0ea2f9, 8d1acf1c
- Status: meta-intention, permanent.

### I-10 Remote terminals show output
A terminal opened over a slow/remote link shows its first output —
create/subscribe races must never silently drop the initial prompt.
- Expressed by: U49/N15 (ADR-023) — retired at 3.16.1: upstream shipped its
  own buffered replay emitter (same design, bounded at 1MB).
- Status: upstream-covered; watch on remote-terminal changes.

### I-11 Multi-account is a first-class login topology
Several platform logins (ZAI/BigModel OAuth identities) coexist in one shared
credentials file; switching accounts is a serialized transaction that keeps the
active-login mirror bit-identical with upstream's single-login semantics, so
the official build and the CLI keep working on the same file. The switcher
lives beside the sidebar account pill; add-account reuses the always-available
login entry. Known upstream constraint honored, not fought: the shared
`zcodejwttoken` slot is clobbered cross-provider — switch flows freeze before
write; startup restore reads the active account through the legacy slots the
mirror keeps fresh.
- Expressed by: U78–U82, N24–N25 (promoted from C-1 / exp-01–04 by user
  decision 2026-10-23, ADR-032; ported to 3.16.x same day; consolidated onto
  every patch line 2026-10-29, ADR-034).
  The 3.16.x expression needed no sidebar redesign: the account pill and its
  icon cluster survived the project-sidebar rework inside
  `WorkspaceSidebarFooter.tsx`; only `Root.tsx`'s surrounding JSX re-anchored.
- Status: intention; expressed on every patch line since the ADR-034
  consolidation (2026-10-29) — the hydra/patch branch split is retired.

### I-12 The Node runtime pin stays on a bundled-CA-fixed Node
Dev, gates, and the SEA release all execute on the pinned Node, whose bundled
CA store is compiled in — lockfile scanners cannot see it. The pin must
always resolve to a Node build carrying the eMudhra/emSign intermediate-CA
trust update (24.x ≥ 24.22.1, 26.x ≥ 26.12.1 — the 2026-10-25 sysadmin
incident's first-fixed set). On every vendor pull: re-check upstream's pins
(`mise.toml`, `apps/zcode-cli` engines/`.node-version`/`.nvmrc`, e2e
Dockerfiles, `third-party/runtime` ledger); anything below the threshold is
replaced with the latest fixed release of the same major line without
waiting for upstream, and the matching SEA license material is registered
before the next `build:sea`. Historical test-log version mentions are
records, never edited. Sunset: upstream's own pins are ≥ threshold (retire
the patch, keep the per-pull check), or Node redesigns the bundled trust
store so the class is moot. Provenance: sysadmin
`incidents/2026-10-25-emudhra-ca-compromise.md`; the Electron leg of the
same event is ADR-033.
- Expressed by: U86
- Status: re-checked at the 3.17.1 port (ADR-036) — upstream still pins
  24.14.0 everywhere; U86 re-applied to patch/3.17.1 unchanged. (3.16.x lines
  have carried 24.22.1 since 2026-10-26.)

### I-13 The desktop app tree cannot push the host into the memory wall
This 16 GB daily-driver box OOMs at the aggregate: oomd's victim rules
structurally favor the biggest long-lived leaf cgroup — always the
`app-zcode-*.scope`, because every agent CLI, build and shell lands inside
it (2026-11-11/12: two correct-but-biased kills, 424/956 processes). ZCodeR
bounds what it controls: the agent CLI heap is capped so a runaway session
dies in-process; scope-level cgroup facts ride the `[memory]` heartbeat so
incidents are diagnosable from app logs alone; the app watches its own
budget (swap-cap reserve / memory-high approach) and surfaces exhaustion
before the kernel freezes it — visible warning, never automatic action
(2026-11-20 hang #10: a capped scope throttled to a silent freeze; decision
ADR-040: warn, never act); and (pending approval) each session runs in its
own cgroup so oomd kills surgically. The host-side guards (budgeted app
scope via the desktop entry, memogarden caps) live in the sysadmin repo,
not here. Provenance: sysadmin `incidents/2026-11-12-zcode-oomd-victim-selection.md`
(OOM #7/#8) and `incidents/2026-11-20-zcode-hang10-cap-throttle.md` (hang
#10).
- Expressed by: U88, N26, U93/N27
- Status: S5/S6 landed on patch/3.17.1; S7 (budget watchdog) landed
  2026-11-20; S4 (per-session cgroups) spec drafted for review —
  `.fork/spec-memory-bounding.md`, decision = ADR-038.

## Candidates (not yet intentions — decide)
- C-2 Web/mobile parity for Auto-Resume — blocked on upstream automation RPC
  for web-remote; deliberately desktop-only for now (I-2 scope note).

## The per-version loop
1. Sync main; diff upstream against every manifest path (README checklist).
2. For each intention: fulfilled upstream? → retire patches, keep the
   intention. Otherwise re-express — adapt the old patch if anchors allow,
   rewrite for refactored/new code if not.
3. Update manifest + status lines here; run affected gates honestly (I-8).
