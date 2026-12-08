# Spec: Memory bounding for the desktop app tree (ZCodeR)

Status: **approved for S5/S6/S7, draft for S4** (S7 approved 2026-11-20 via
AUQ: "implement U93/N27 watchdog, banner + OS notification"). Owner:
fork-local. Follows the AGENTS.md spec-first rule. Background evidence
chain: sysadmin `incidents/2026-11-12-zcode-oomd-victim-selection.md`
(OOM #7/#8) and
`incidents/2026-11-20-zcode-hang10-cap-throttle.md` (hang #10). PATCHES IDs
**U88 / N26 / U93 / N27** reserved for this spec; **ADR-038** reserved for
the S4 go/no-go decision; **ADR-040** records the S7 decision.

## Background (why the app must be bounded)

ZCode's live working set is healthy (~1.5–2.5G by its own per-role telemetry
at both kill minutes). The hazard is structural: everything the app spawns —
every session CLI, build, shell — lands in one cgroup (`app-zcode-*.scope`),
whose cold pages drift to swap over multi-day lifetimes. systemd-oomd's
victim rules (max-swap leaf / most-pressured leaf) therefore favor that scope
whenever the 16G box hits the aggregate wall, and one kill loses all
sessions. The host-side guards (budgeted app scope via the zcoder desktop
entry, memogarden caps) live in the sysadmin repo; this spec covers what the
fork itself must own.

## Product rules

1. **A runaway agent session must not push the host into the memory wall.**
   The session's own CLI process must fail first, inside the app, with a
   visible error — never drag the machine into swap thrash (S5).
2. **Scope-level resource facts must be visible from app telemetry alone.**
   When oomd or the kernel kills the tree, the `[memory]` heartbeat must
   carry the cgroup totals and process count needed to reconstruct the event
   without journal forensics (S6).
3. **Custom agent commands are untouched.** `ZCODE_AGENT_SERVER_COMMAND`
   deployments (third-party agents) get no Node-specific env injection.
4. **Non-Linux behavior is unchanged.** No cgroup reads, no platform-specific
   spawn behavior outside Linux guards.
5. **No parallel state paths.** S5 injects at the single spawn boundary the
   fork already owns (`ZCodeAgentProcessManager.startClient`); S6 reads facts
   through the existing single telemetry exit (`desktopResourceTelemetry`).
   No new timers, no new writers.
6. **The app must surface its own budget exhaustion before the kernel
   freezes it.** Approaching the budget produces a warn/error log and a
   visible warning (in-app banner; OS notification at the critical tier).
   Silent throttle-to-freeze is a failed design (hang #10: the app had the
   warning data in-process but no thresholds).
7. **The watchdog is observational only.** It reads the same cgroup facts S6
   reads; it never writes cgroup state and takes no automatic action (no
   restart, no session killing, no admission refusal). Degrades to a no-op
   on non-Linux / missing limit files.

## S5 — agent CLI V8 heap cap (U88, approved)

**Owner:** `packages/services/src/zcode-agent/zcodeAgentProcessManager.ts`
(`startClient` env composition — the only spawn boundary for chat/plugin
agent CLIs).

**Mechanism.** Inject `NODE_OPTIONS=--max-old-space-size=<N>` into the child
env, *not* argv. Constraint discovered in the dynamic-workflow harness
(`apps/zcode-cli/packages/dynamic-workflow-runtime/src/harness.ts`): the CLI
can launch as a **SEA native binary, which does not interpret Node CLI
flags** — argv flags would fall into the CLI's strict `parseArgs` and abort
startup. `NODE_OPTIONS` is honored under plain Node and under Electron's
`ELECTRON_RUN_AS_NODE` mode (both bundled/electron-runtime resolver shapes),
and ignored by SEA (cap silently absent — acceptable best-effort; the
deployed-binary shape is the remote/SSH fallback, not the desktop path).

**Contract.**
- Default 1536 MB (observed healthy CLI RSS ~200–230M; a runaway gets stopped
  well before it can starve the box; generous headroom over any legitimate
  session).
- `ZCODE_AGENT_MAX_OLD_SPACE_MB` overrides: positive integer = MB;
  `0` = off; invalid values → warn + ignore (no cap).
- `ZCODE_AGENT_SERVER_COMMAND` set → no injection (rule 3).
- E2E coverage path composes correctly: `buildE2EAgentCoverageEnv` now
  receives the cap-carrying env and joins both `NODE_OPTIONS` values.

**Acceptance scenarios.**
- A1: desktop-packaged app spawns agent CLI → child env carries
  `NODE_OPTIONS=--max-old-space-size=1536`; session works normally.
- A2: `ZCODE_AGENT_MAX_OLD_SPACE_MB=0` → no `NODE_OPTIONS` injection.
- A3: invalid value (`abc`, `-5`) → warn logged, no injection, spawn proceeds.
- A4: `ZCODE_AGENT_SERVER_COMMAND` set → no injection even if the knob is set.
- A5: E2E coverage run → child `NODE_OPTIONS` = `--max-old-space-size=1536
  --require=<coverage preload>` (both preserved).

## S6 — cgroup facts in the `[memory]` heartbeat (N26, approved)

**Owner:** fork-new `packages/desktop/src/main/processResourceCgroupSource.ts`
(single consumer: `desktopResourceTelemetry.logMemorySample`); architecture
gate gets a per-file exception (U82 discipline).

**Design.** On Linux + cgroup v2 unified hierarchy, resolve the app's scope
path once from `/proc/self/cgroup` (`0::` line) and read `memory.current`,
`memory.peak`, `memory.swap.current`, `pids.current`. Reads are async
fire-and-forget, at most one in flight; `logMemorySample` merges the
latest-completed values (lag ≤ one 10s tick) into the existing
`counters` record — no new timers, no sync IO, no lifecycle hooks (nothing
to stop: a pending promise resolves on its own). Values are quantized to
MiB. Keys: `cgroup.memCurrentMib`, `cgroup.memPeakMib`, `cgroup.swapCurrentMib`,
`cgroup.pids`. Non-Linux / non-unified / missing files → keys absent.

**Write-gate note (accepted trade-off).** `memory.current` is volatile, so
the dedup gate now effectively logs one `[memory]` line per ~60s window
instead of only-on-change. Accepted: on the affected box these lines already
appear continuously, and the cgroup keys are the point of the change.

**Acceptance scenarios.**
- B1: Linux desktop under oomd-managed app scope → `[memory]` lines include
  `cgroup.memCurrentMib`/`cgroup.memPeakMib`/`cgroup.swapCurrentMib`/`cgroup.pids`
  matching `cat /sys/fs/cgroup/.../app-zcode-*.scope/*` at the same minute.
- B2: macOS/Windows → no `cgroup.*` keys, no behavior change.
- B3: cgroup v1 or unprivileged-read failure → keys absent, sampling and
  reporting unaffected.

### S6 audit finding — `taskBus.sessionRoutes` growth (reported, NOT fixed here)

`taskRealtimeBus.sessionRoutes` (main process) maps `sessionId → hostId` for
cross-host message routing. Routes are added on every realtime session event
(`rememberSessionRoute`) but only removed when the **owning host
unregisters** (`unregisterSessionRoutesForHost`) or a send finds the target
host missing — never on individual session close. On desktop the window-
scoped Local Host lives as long as the window, so every session ever touched
accumulates for the app lifetime: 374–378 entries observed across an 11h
window with 5 open workspaces. Each entry is two short strings (~100 B), so
this is a slow, bounded-by-usage leak — **not** an OOM contributor and not
worth a risky fix in S6. Pruning needs a session-lifecycle signal from host
to main (a design change): logged here for the next spec cycle, per
AGENTS.md 先对齐再动手.

## S7 — memory-budget watchdog: surface budget exhaustion before the kernel freezes the app (U93/N27 + U94/N28, approved)

**Background.** Hang #10 (2026-11-20 ~06:22–06:41): a 2d9h instance sat at
its 3G swap cap (668 pids, 421 `sessionRoutes`); a phone-remote agent burst
(+2.1G RAM / 15 min) pushed the CAPPED scope over `MemoryHigh=4G` while the
node sat at free-pages 0 → every app process entered synchronous over-high
reclaim and the UI froze (main pipe lag 16–65 s). No guard fired: oomd's
pressure rule is blind to throttled-but-not-stalling cold anon (the scope's
7.4G charged was mostly swapped-out, untouched pages), and kernel OOM never
fired (swap device only 29% used). The app itself held the warning data
in-process — S6 reads the scope counters every 10 s — but evaluated no
thresholds. Decision: ADR-040 (AUQ 2026-11-20: implement watchdog, banner +
OS notification; no auto-actions).

**Owners.**
- `processResourceCgroupSource.ts` (N27a): additionally read `memory.high`
  and `memory.swap.max` → `cgroup.memHighMib` / `cgroup.swapMaxMib` (same
  async fire-and-forget read policy; absent files → keys absent).
- Fork-new `packages/desktop/src/main/memoryBudgetWatchdog.ts` (N27): pure
  threshold state machine `evaluateMemoryBudgetSample(counters, state)`,
  constants only (no env knobs — the sysadmin wrapper owns the budgets; the
  watchdog reads whatever limits exist, so budget changes need no code).
  Wired into the existing 10 s `takeSample` tick (rule 5: no new timers);
  emissions delivered through a registered sink (main/index.ts: logger +
  fan-out `PlatformChannels.MemoryBudgetWarning` to all windows via
  `webContents.send`).
- Shared protocol: channel entry + zod payload schema + preload
  `onMemoryBudgetWarning` + `IPlatformService` callback (renderer platform
  bridge mapping), following the `RendererActionTraceConfigChanged` shape.
- Renderer (ui): small zustand slice + `MemoryBudgetBanner` mounted at the
  app root + i18n (en-US / zh-CN). At the critical tier the renderer
  composes the OS-notification copy (main has no locale context —
  established constraint in `desktopNotifications.ts`) and requests it via
  the existing task-notification path; focus suppression and dedupe are
  inherited from that path.

**Thresholds (constants in N27).**
- **warning**: `swapCurrentMib ≥ 0.85 × swapMaxMib` sustained 30 consecutive
  valid samples (≈5 min) → warn log + banner (no OS notification). Swap
  ratchets monotonically (hang #10 curve: 0 → 3G cap in ~2 days), so this
  fires roughly half a day to a day before the cap pegs; build-storm flap
  risk is negligible because `swap.current` barely retreats.
- **critical**: `memCurrentMib ≥ 0.95 × memHighMib` sustained 12 consecutive
  valid samples (≈2 min) → error log + critical banner + OS notification
  request. This is the live-throttle approach; hang #10 crossed it ~4 min
  before the force-kill.
- **clear (hysteresis)**: warning clears below 0.80 × swap cap; critical
  clears below 0.90 × high (falling to warning or normal depending on the
  swap level). **Every level transition emits** — including demotions
  (`level: "normal"`, `reason: "resolved"`), which is the renderer's banner
  clear signal; the OS notification fires once per critical episode and
  re-arms only after the critical level clears (episode id is minted on
  escalation, kept across demotions). Samples missing counters or limits
  neither advance nor reset a streak (no false transitions on read
  hiccups); only valid samples count.
- **stats refresh (U94/N28)**: while the level is warning or critical,
  every 6th valid sample (≈60 s — the same ×6 cadence the `[memory]`
  heartbeat uses on the 10 s tick) re-emits the current level with the
  same episode id and reason but fresh current/limit readings, so the
  banner stats track the live waterline instead of freezing at trigger
  time. Level transitions still emit immediately and reset the refresh
  counter; invalid samples neither advance the counter nor emit; the
  normal level never refreshes. The OS notification stays one per
  critical episode (all dedupe keys on the unchanged episode id —
  renderer `lastNotifiedEpisodeRef` and main `criticalNotified` alike).
- **banner lifecycle (U94/N28)**: the banner is non-dismissible — no
  close button, no per-episode manual hide (a manually hidden banner
  would mask an episode that is still active, which is exactly the
  pressure the banner exists to surface). It renders exactly while the
  pushed level is warning/critical and hides only on the resolved push.

**Telemetry continuity.** The new limit keys ride the existing `[memory]`
heartbeat (S6 counters merge), so every log line carries current-vs-limit
in one record.

**Acceptance scenarios.**
- E1: swap ≥ 85% cap sustained 5 min → warn log + banner; no OS notification.
  While the episode stays active, every 6th valid sample (≈60 s) re-emits
  the same level/episode id with fresh readings (U94/N28 stats refresh).
- E2: mem ≥ 95% high sustained 2 min → error log + critical banner + OS
  notification requested with renderer-localized copy; suppressed while an
  app window is focused (existing path behavior).
- E3: levels drop below hysteresis → banner clears, streak state resets; a
  later escalation re-fires (edge-triggered transitions only).
- E4: non-Linux / cgroup v1 / missing limit files → watchdog inert; no
  banner, no logs, new telemetry keys absent.
- E5: sporadic read failures inside a streak → neither advance nor reset;
  no emission from invalid samples alone.
- E6: `[memory]` heartbeat includes `cgroup.memHighMib` / `cgroup.swapMaxMib`
  matching the scope's actual limit files.
- E7 (U94/N28): banner stats follow the in-episode refresh payloads; the
  badge is purely state-driven (no manual close — hides only on the
  resolved push); an invalid sample neither advances the refresh counter
  nor emits; escalation/demotion resets the refresh counter; critical
  refreshes do not re-fire the OS notification.

## S8 — graduated response: top-bar budget chip + rotating operator actions + watchdog-triggered agent guidance (U95/N29, approved + landed 2026-11-30)

**Background.** 2026-11-30 sustained episode: the scope sat pegged at its 4G
swap cap (4094–4096/4096) for hours while RAM stayed mid-budget
(2.7–3.3G/6G); the host itself was globally swap-saturated (14.1/15Gi). The
S7 banner warned but (a) renders as a RootShell overlay that covers the
pane-header session menu, (b) offers no remediation direction, and (c)
reaches neither the agents nor the operator with actionable steps. Same-day
operator finding: disabling unused plugins in the Plugin Marketplace removed
their per-session MCP fleets and resolved the pressure — the remediation
exists but the app does not surface it.

**Relationship to ADR-040 ("warn, never act").** This slice AMENDS the
stance: the watchdog starts advising — non-interrupting guidance into busy
agent turns, and operator actions surfaced in the chip — but the ADR-040
rejections stand unchanged: no auto-restart, no automatic session/workspace
killing, no admission refusal. Every operator action is confirm-gated; every
agent message is advisory steering only.

**Decisions locked (user design session, 2026-11-30).**
- D1 the banner becomes a compact chip inside `DesktopTopOverlay` (the h-14
  top strip), replacing the RootShell overlay render; desktop-only (the
  payload subscription already no-ops on web/mobile remote).
- D2 critical = red (destructive palette). Color shift only — no wider
  banner ever re-appears.
- D3 operator actions execute in-place, behind confirm dialogs where they
  change state.
- D4 exactly one action visible at a time; rotation every 30 s; rotation
  pauses while hovered/focused; chip width stays stable across actions.
- D5 guidance is injected into BUSY sessions only (admitted in-flight
  turn). Guide delivery against an idle session would START a turn (token
  cost, nobody home to act) — excluded.
- D6 injection fires on escalation to critical OR when a warning episode
  reaches 30 min of age; once per episode per session. Episode ids are
  minted on escalation and reused by in-episode refreshes (N28), so dedupe
  on episode id is exact.

**Owners + event order.**

```
main watchdog (10s tick)                  renderer                            CLI (per busy session)
  sample → ratios → level
  escalate to critical ──payload→ all windows──▶ store.applyWarning
  warning episode ≥30min (once) ───────────────▶  chip renders (amber/red)
                                                  on transition|sustained, per BUSY session:
                                                    v4 send requestedDelivery:"guide" ──▶ CommandInbox admission
                                                                                           guide admitted → injected into
                                                                                           the running turn (no restart)
  hysteresis clear ──resolved payload──▶ chip hides; episode closed; injection re-arms on next episode
```

- **N29** `memoryBudgetWatchdog.ts`: episode-age tracking (episode start
  timestamp survives demotions — same lifecycle as the episode id, which
  already does). `MemoryBudgetWarningPayload` gains optional
  `sustainedWarning: boolean` (`packages/shared/src/platform.ts` type +
  `validation.ts` zod optional — old consumers unaffected): set `true`
  exactly once when a warning-level episode reaches 30 min, then carried on
  that episode's refresh payloads until it ends. Transition/refresh cadence
  unchanged (N28 semantics intact).
- **U95** renderer: `MemoryBudgetChip` rendered inside `DesktopTopOverlay`'s
  interactive row (`pointer-events-auto` + `[app-region:no-drag]` — the
  established pattern at :135); the RootShell `<MemoryBudgetBanner />`
  render is removed. Chip = icon + level label + one-line current/limit
  numbers; amber at warning, red at critical; hides only on the resolved
  push. The injection handler rides the existing `useMemoryBudgetWarnings`
  subscription: busy-session enumeration via the task service (in-flight
  admitted-turn state, `control.canStop`-style), then one v4 send per
  session with `requestedDelivery: "guide"`; message = banner numbers + 2–3
  remediation bullets (close browser windows you own; stop background
  processes you started); dedupe per episode id per session.
- **Operator actions** (U95 + one main helper): catalog v1, rotated per D4 —
  1. *Disable unused plugins*: opens the Plugin Marketplace filtered to
     enabled plugins. Navigation IS the action — blind disable needs a
     chooser, so this one leg is navigate-not-execute (deviation from D3
     flagged for spec review).
  2. *Close idle agent browsers*: new `IPlatformService` method (renderer
     cannot read /proc — platform-ops boundary) → main kills `chrome`
     processes carrying an `ms-playwright-mcp` user-data-dir profile whose
     owning MCP pair is idle; confirm dialog first; agents relaunch
     browsers on demand (verified behavior).
  3. *Restart app*: existing relaunch path; confirm dialog first.
  Rotation: 30 s interval, hover/focus pause, stable min-width; labels i18n
  (en-US / zh-CN); `TID_MEMORY_BUDGET_BANNER` kept on the chip.

**Acceptance scenarios.**
- E8: normal→critical → chip red; every busy session receives exactly one
  guidance message; idle sessions receive none (D5).
- E9: warning episode crosses 30 min → `sustainedWarning` true exactly once
  → one guidance message per busy session; subsequent ≈60 s refreshes (same
  episode id) inject nothing.
- E10: escalation warning→critical after sustained mints a new episode id →
  one fresh injection round (by design).
- E11: rotation advances every 30 s, pauses on hover/focus, width stable;
  browser action with confirm kills only `ms-playwright-mcp` chrome; restart
  action with confirm relaunches; plugins action opens the filtered
  Marketplace.
- E12: resolved push → chip hides, no injection; next episode re-arms.
- E13: non-Linux / missing limits → no chip, no injection (S7 E4
  inherited); web/mobile remote unaffected (subscription no-op inherited).

**S8 amendment (U96/N30, approved 2026-12-08).** First real episode
(2026-12-02) exposed two defects. (a) The "Close idle agent browsers"
action sits in the D4 rotation unconditionally: with no agent browser
attached it still appeared, and confirming it produced a success toast
"Closed 0 browser process(es)" — success framing on a no-op is misleading.
(b) The killer's busy-sampling walker recursed into chrome subtrees, so
routine renderer CPU ticks falsely marked idle pairs busy (fixed
separately in 32f116d2: sampling truncates at the chrome main process).
Amendment decisions:
1. `MemoryBudgetWarningPayload` gains optional `hasAgentBrowsers: boolean`
   — computed in main per telemetry tick by a zero-sleep `/proc` scan
   (attached-browser existence only, NOT idleness: the 1.5s busy sample
   stays click-time-only; a fully-busy fleet degrades to the neutral toast
   at click). Passed into `evaluateMemoryBudgetSample` as an observation
   input — the watchdog stays IO-free and the value rides the existing 10s
   tick (no new timer; ≤1-tick lag, the same idiom as the N26 cgroup
   counters). Attached to warning/critical payloads only when true;
   absent on normal/resolved.
2. The chip includes "Close idle agent browsers" in the rotation only when
   `hasAgentBrowsers === true` AND `platform.closeIdleAgentBrowsers`
   exists (capability check).
3. `killed === 0` at click → neutral info toast
   (`app.memoryBudget.noBrowsersClosed`), never a success-framed
   "Closed 0". List refresh self-corrects on the next ≤60s watchdog
   refresh — no post-click re-probe IPC.
- E14: no attached agent browsers → close-browsers action absent from the
  rotation (payload lacks `hasAgentBrowsers`); browsers attach → next
  refresh (≤60s) adds it.
- E15: click with zero idle targets → neutral toast, no success framing;
  click with kills → success toast with the process count as before.

**Out of scope (root causes stay separate slices).** MCP-pool idle-retire,
close-session-without-delete verb, healthy-pane workspace restart, persisted-
session registry pruning; the external operator sweep script remains the
interim tool.

## S4 — per-session cgroup isolation (spec for review, decision = ADR-038)

**Goal:** one runaway session must die alone; oomd victim selection becomes
surgical instead of taking the app (956-process blast radius today).

**Owners and event order:**

```text
ZCodeAgentProcessManager (host, owner of session lifecycle)
  │ getClient(workspaceKey) — first use for this workspace
  ├─ systemd-run --user --scope --collect --unit=app-zcode-session-<hash>
  │     -p MemorySwapMax=1.5G            (leaf under app.slice, SIBLING of the
  │                                       budgeted app scope from sysadmin S2)
  ├─ spawn zcode-cli as the scope's child (direct child of the scope unit)
  ├─ session runs; its children (builds, shells) inherit the session limits
  ├─ teardown: dispose protocol client → systemctl --user stop <unit>
  │            (tree kill semantics stay with the existing terminator; scope
  │             stop is the backstop, both idempotent)
  └─ crash/exit: scope empty → --collect garbage-collects the unit

systemd-oomd (observer, unchanged policy): scores each session scope
individually → a runaway session's scope is killed alone; renderer, host and
other sessions survive.
```

**Design decisions to ratify:**
1. Session scopes are *siblings* of the app scope, not children — cgroup v2
   has no interior processes, so a scope child of the app scope is
   impossible for spawned processes (utilityProcess/child processes can't be
   delegated into a sub-cgroup without the app being a cgroup root).
   Consequence: the sysadmin S2 budget (MemoryHigh=4G/MemoryMax=6G) then
   bounds only the UI tree; aggregate bounding = app budget + Σ session
   budgets. Deliberate trade-off: surgical kills vs. one aggregate ceiling.
2. Linux + systemd user session required; `systemd-run` probe at first use,
   permanent fallback to direct spawn (today's behavior) when unavailable.
   Windows/macOS unchanged (rule 4).
3. Limits: `MemorySwapMax=1.5G` per session (bounds the cold-page drift that
   feeds oomd's swap rule); optional `MemoryHigh=2.5G` throttle. Hard
   `MemoryMax` is deliberately NOT set per session — a killed build inside
   the app budget is already S2's job; per-session hard kills would eat
   legitimate tsc/pnpm storms (observed 2–3G peaks on this box).
4. Teardown: existing `cleanupManagedProcessWithRetry` tree-kill stays
   primary; scope stop added as a terminal backstop so orphans cannot hold
   the unit. `--collect` cleans empty units.

**Acceptance scenarios (for the implementation spec if ratified).**
- C1: session under a runaway allocation hits its MemorySwapMax → only that
  session's processes are reclaim-constrained/oom-killed; app + other
  sessions unaffected; UI shows the session's runtime error.
- C2: oomd aggregate kill under full load → victim is the runaway session's
  scope, not `app-zcode-*.scope`; app window survives.
- C3: session close → unit stopped, `systemctl --user list-units
  'app-zcode-session-*'` empty after teardown.
- C4: no systemd (container/CI) → spawn path identical to today, no
  behavior change.
- C5: rapid restart cycle → new unit per generation, no unit-name collision
  (unit name carries workspace hash + generation), stale units collected.

**Open questions for the user:** budget numbers (1.5G swap cap proposal),
whether dev-mode (`pnpm dev:desktop`) should also isolate, and whether the
sysadmin S2 app-scope numbers should shrink once sessions carry their own
caps.

---
**Last Updated:** 2026-11-20 · **Status:** S5/S6/S7 implemented on
patch/3.17.1 · S4 draft for review · **Related:** sysadmin OOM #7/#8 +
hang #10 reports, INTENTS I-13, PATCHES U88/N26/U93/N27, ADR-040
