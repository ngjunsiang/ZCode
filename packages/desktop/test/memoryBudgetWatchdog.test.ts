import { beforeEach, describe, expect, it } from "vitest";
import {
  evaluateMemoryBudgetSample,
  getMemoryBudgetWatchdogStateForTest,
  resetMemoryBudgetWatchdogForTest,
  setMemoryBudgetWarningSink,
} from "../src/main/memoryBudgetWatchdog.js";
import type { MemoryBudgetWarningPayload } from "@zcode/shared";

/**
 * S7/U93-N27 看门狗状态机矩阵（spec-memory-bounding.md S7 验收场景 E1–E7）。
 * 阈值窗口：warning = swap ≥85% 连续 30 个有效样本；critical = mem ≥95% high
 * 连续 12 个；迟滞退场 swap <80% / mem <90%；缺字段的样本不推进不清零。
 * U94/N28 stats refresh：剧集内每 6 个有效样本（≈60s）以同一剧集号/级别
 * 重发最新读数；跃迁发射重置节拍；缺字段样本不推进不发射；normal 不刷新
 * （boundary/blip 用例的「仅 1 次发射」断言即覆盖）。
 */

function counters(partial: {
  memCurrentMib?: number;
  memHighMib?: number;
  swapCurrentMib?: number;
  swapMaxMib?: number;
}): Record<string, number> {
  const out: Record<string, number> = {};
  if (partial.memCurrentMib !== undefined) out["cgroup.memCurrentMib"] = partial.memCurrentMib;
  if (partial.memHighMib !== undefined) out["cgroup.memHighMib"] = partial.memHighMib;
  if (partial.swapCurrentMib !== undefined) out["cgroup.swapCurrentMib"] = partial.swapCurrentMib;
  if (partial.swapMaxMib !== undefined) out["cgroup.swapMaxMib"] = partial.swapMaxMib;
  return out;
}

describe("memoryBudgetWatchdog", () => {
  let emitted: MemoryBudgetWarningPayload[];

  beforeEach(() => {
    resetMemoryBudgetWatchdogForTest();
    emitted = [];
    setMemoryBudgetWarningSink((payload) => emitted.push(payload));
  });

  function feed(n: number, sample: Record<string, number>): void {
    for (let i = 0; i < n; i += 1) {
      evaluateMemoryBudgetSample(sample);
    }
  }

  it("E1: swap ≥85% cap sustained → warning emitted once; steady samples refresh every 6th", () => {
    // swap 2720/3072 ≈ 88.5%
    const sample = counters({ swapCurrentMib: 2720, swapMaxMib: 3072 });
    feed(29, sample);
    expect(emitted).toHaveLength(0);
    feed(1, sample);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("warning");
    expect(emitted[0]?.reason).toBe("swapReserve");
    expect(emitted[0]?.swapCurrentMib).toBe(2720);
    feed(5, sample);
    // 跃迁后的 5 个稳态样本仍在 refresh 窗口内（节拍被跃迁重置为 0）。
    expect(emitted).toHaveLength(1);
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("warning");
    // 第 6 个有效样本触发 stats refresh（U94/N28）：同剧集同级别，读数更新。
    const risen = counters({ swapCurrentMib: 2800, swapMaxMib: 3072 });
    feed(1, risen);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("warning");
    expect(emitted[1]?.reason).toBe("swapReserve");
    expect(emitted[1]?.episodeId).toBe(emitted[0]?.episodeId);
    expect(emitted[1]?.swapCurrentMib).toBe(2800);
    expect(getMemoryBudgetWatchdogStateForTest().refreshSamples).toBe(0);
  });

  it("swap blip below threshold resets the streak (no flap from a build-storm dip)", () => {
    const high = counters({ swapCurrentMib: 2720, swapMaxMib: 3072 });
    const dip = counters({ swapCurrentMib: 2000, swapMaxMib: 3072 });
    feed(29, high);
    feed(1, dip);
    feed(29, high);
    expect(emitted).toHaveLength(0);
    feed(1, high);
    expect(emitted).toHaveLength(1);
  });

  it("E2: mem ≥95% high sustained escalates straight to critical from normal (cross-level)", () => {
    // mem 4200/4096 ≈ 102.5%（越过 high 的节流态）
    const sample = counters({ memCurrentMib: 4200, memHighMib: 4096 });
    feed(11, sample);
    expect(emitted).toHaveLength(0);
    feed(1, sample);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("critical");
    expect(emitted[0]?.reason).toBe("memCeiling");
    expect(emitted[0]?.memCurrentMib).toBe(4200);
    expect(emitted[0]?.memHighMib).toBe(4096);
  });

  it("E3: hysteresis demits resolved, keeps episode; re-escalation mints a new episode", () => {
    const hot = counters({ memCurrentMib: 4200, memHighMib: 4096 });
    const cold = counters({ memCurrentMib: 3500, memHighMib: 4096 });
    feed(12, hot);
    const criticalEpisode = emitted[0]?.episodeId;
    expect(criticalEpisode).toBeTruthy();
    feed(1, cold);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("normal");
    expect(emitted[1]?.reason).toBe("resolved");
    expect(emitted[1]?.episodeId).toBe(criticalEpisode);
    feed(12, hot);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]?.level).toBe("critical");
    expect(emitted[2]?.episodeId).not.toBe(criticalEpisode);
  });

  it("critical falls back to warning (not normal) when mem clears but swap stays high", () => {
    const hot = counters({
      memCurrentMib: 4200,
      memHighMib: 4096,
      swapCurrentMib: 2720,
      swapMaxMib: 3072,
    });
    feed(12, hot);
    expect(emitted[0]?.level).toBe("critical");
    // mem 降回 3500/4096 ≈ 85%（<90% 清除阈值），swap 仍 88.5%（≥80% 迟滞）。
    const mixed = counters({
      memCurrentMib: 3500,
      memHighMib: 4096,
      swapCurrentMib: 2720,
      swapMaxMib: 3072,
    });
    feed(1, mixed);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("warning");
    expect(emitted[1]?.reason).toBe("swapReserve");
  });

  it("E5: samples missing fields neither advance nor reset a streak", () => {
    const high = counters({ swapCurrentMib: 2720, swapMaxMib: 3072 });
    feed(10, high);
    // 读数抖动（缺字段）×20：streak 不推进也不清零。
    feed(20, {});
    feed(19, high);
    expect(emitted).toHaveLength(0);
    feed(1, high);
    expect(emitted).toHaveLength(1);
  });

  it("E7: critical refresh keeps episode and does not re-arm the OS notification", () => {
    // mem 4200/4096 ≈ 102.5% → critical（12 个有效样本）。
    const hot = counters({ memCurrentMib: 4200, memHighMib: 4096 });
    feed(12, hot);
    const episode = emitted[0]?.episodeId;
    expect(episode).toBeTruthy();
    expect(getMemoryBudgetWatchdogStateForTest().criticalNotified).toBe(true);
    feed(5, hot);
    expect(emitted).toHaveLength(1);
    // 第 6 个有效样本 → refresh：读数更新（4200 → 4400），剧集号不变，
    // main 侧 criticalNotified 不被重置（系统通知保持单集一次）。
    const hotter = counters({ memCurrentMib: 4400, memHighMib: 4096 });
    feed(1, hotter);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("critical");
    expect(emitted[1]?.reason).toBe("memCeiling");
    expect(emitted[1]?.episodeId).toBe(episode);
    expect(emitted[1]?.memCurrentMib).toBe(4400);
    expect(getMemoryBudgetWatchdogStateForTest().criticalNotified).toBe(true);
  });

  it("E7: demotion resets the refresh cadence; refresh never mints a new episode", () => {
    const hot = counters({ memCurrentMib: 4200, memHighMib: 4096 });
    feed(12, hot);
    const criticalEpisode = emitted[0]?.episodeId;
    feed(5, hot);
    expect(emitted).toHaveLength(1);
    // mem 退场（3500/4096 ≈ 85% < 90% 清除线）、swap 仍 88.5%（≥80% 迟滞）
    // → 降级 warning：跃迁发射并重置 refresh 节拍（剧集号保留）。
    const mixed = counters({
      memCurrentMib: 3500,
      memHighMib: 4096,
      swapCurrentMib: 2720,
      swapMaxMib: 3072,
    });
    feed(1, mixed);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("warning");
    feed(5, mixed);
    // 重置后的 5 个稳态样本：仍在窗口内，不发射。
    expect(emitted).toHaveLength(2);
    feed(1, mixed);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]?.level).toBe("warning");
    expect(emitted[2]?.episodeId).toBe(criticalEpisode);
  });

  it("E7: invalid samples neither advance the refresh counter nor emit", () => {
    const high = counters({ swapCurrentMib: 2720, swapMaxMib: 3072 });
    feed(30, high);
    expect(emitted).toHaveLength(1);
    feed(5, high);
    expect(emitted).toHaveLength(1);
    // 缺字段读数：refresh 计数不推进（也不发射）。
    feed(3, {});
    expect(emitted).toHaveLength(1);
    expect(getMemoryBudgetWatchdogStateForTest().refreshSamples).toBe(5);
    // 恢复有效读数后第 6 个有效样本 → refresh。
    feed(1, high);
    expect(emitted).toHaveLength(2);
  });

  it("E4: non-Linux / missing limits → inert, never emits", () => {
    feed(50, {});
    feed(50, counters({ memCurrentMib: 5000, swapCurrentMib: 3000 }));
    expect(emitted).toHaveLength(0);
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("normal");
  });

  it("warning threshold boundary: exactly 85% counts, 84.9% does not", () => {
    const at = counters({ swapCurrentMib: 2612, swapMaxMib: 3072 }); // ≈85.03%
    feed(30, at);
    expect(emitted).toHaveLength(1);
    resetMemoryBudgetWatchdogForTest();
    setMemoryBudgetWarningSink((payload) => emitted.push(payload));
    const below = counters({ swapCurrentMib: 2600, swapMaxMib: 3072 }); // ≈84.6%
    feed(40, below);
    expect(emitted).toHaveLength(1);
  });
});

/**
 * S8/N29 sustained warning（spec-memory-bounding.md S8 验收 E9/E10/E12 主进程侧）：
 * warning 剧集满 30min → 恰一次置位 sustainedWarning 并立即发射；其后该剧集的
 * refresh 携带标记；升级 critical 换新剧集（标记清零、critical 跃迁本身不带标记）；
 * 回 normal 清场，下个剧集重新起算。时间用可注入 nowMs 驱动（10s/样本）。
 */
describe("memoryBudgetWatchdog sustained warning (S8/N29)", () => {
  const STEP = 10_000;
  const warnCounters = () =>
    counters({ swapCurrentMib: 3500, swapMaxMib: 4000, memCurrentMib: 3000, memHighMib: 6144 });
  const criticalCounters = () =>
    counters({ swapCurrentMib: 3500, swapMaxMib: 4000, memCurrentMib: 6100, memHighMib: 6144 });

  function feed(countersFactory: () => Record<string, number>, count: number, startMs: number) {
    const payloads: MemoryBudgetWarningPayload[] = [];
    for (let i = 0; i < count; i += 1) {
      evaluateMemoryBudgetSample(countersFactory(), startMs + i * STEP);
      // sink 同步发射——每次 evaluate 后从共享 sink 收集不方便，改在 sink 内收集。
    }
    return payloads;
  }

  function makeCollector() {
    const payloads: MemoryBudgetWarningPayload[] = [];
    setMemoryBudgetWarningSink((payload) => payloads.push(payload));
    return payloads;
  }

  beforeEach(() => {
    resetMemoryBudgetWatchdogForTest();
  });

  it("E9: warning 满 30min 恰一次置位并立即发射；其后 refresh 携带标记；30min 前无标记", () => {
    const payloads = makeCollector();
    const t0 = 1_000_000;
    // 30 个样本进入 warning（第 30 个发射跃迁 payload，无标记）。
    for (let i = 0; i < 30; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("warning");
    // 继续 ~29.9min：refresh 有发射但都不带标记。
    for (let i = 30; i < 209; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    const markedBefore = payloads.filter((p) => p.sustainedWarning === true);
    expect(markedBefore).toEqual([]);
    // 跨越 30min（剧集起始 = 第 30 个样本时刻 t0+29*STEP；209*STEP-29*STEP=1800s）。
    evaluateMemoryBudgetSample(warnCounters(), t0 + 209 * STEP);
    const crossings = payloads.filter((p) => p.sustainedWarning === true);
    expect(crossings).toHaveLength(1);
    expect(crossings[0]?.level).toBe("warning");
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(true);
    // 其后 refresh（每 6 个有效样本）携带标记。
    payloads.length = 0;
    for (let i = 210; i < 216; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    const refreshes = payloads.filter((p) => p.sustainedWarning === true);
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]?.level).toBe("warning");
  });

  it("E10: 升级 critical 换新剧集——critical 跃迁 payload 不带标记，标记清零", () => {
    const payloads = makeCollector();
    const t0 = 1_000_000;
    for (let i = 0; i < 30; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    const warningEpisodeId = getMemoryBudgetWatchdogStateForTest().episodeId;
    // 跨越 30min 置位。
    for (let i = 30; i <= 209; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(true);
    // 升级 critical（12 个连续样本）。
    for (let i = 210; i < 222; i += 1) {
      evaluateMemoryBudgetSample(criticalCounters(), t0 + i * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("critical");
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(false);
    const criticalPayload = payloads.find((p) => p.level === "critical");
    expect(criticalPayload).toBeDefined();
    expect(criticalPayload?.sustainedWarning).toBeUndefined();
    expect(getMemoryBudgetWatchdogStateForTest().episodeId).not.toBe(warningEpisodeId);
  });

  it("E12: 回 normal 清场——新 warning 剧集重新起算 30min", () => {
    const payloads = makeCollector();
    const t0 = 1_000_000;
    for (let i = 0; i < 30; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    for (let i = 30; i <= 209; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(true);
    // swap 退场（<80%）→ normal → 记账清零。
    const clearing = counters({
      swapCurrentMib: 3000,
      swapMaxMib: 4000,
      memCurrentMib: 3000,
      memHighMib: 6144,
    });
    evaluateMemoryBudgetSample(clearing, t0 + 210 * STEP);
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("normal");
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(false);
    expect(getMemoryBudgetWatchdogStateForTest().episodeStartedAtMs).toBeNull();
    // 新 warning 剧集：满 30min 前无标记。
    for (let i = 211; i < 241; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), t0 + i * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().level).toBe("warning");
    const newEpisodeStart = getMemoryBudgetWatchdogStateForTest().episodeStartedAtMs;
    expect(newEpisodeStart).not.toBeNull();
    // 新剧集内走 29.9min：仍无标记。
    for (let i = 241; i < 240 + 179; i += 1) {
      evaluateMemoryBudgetSample(warnCounters(), newEpisodeStart! + (i - 240) * STEP);
    }
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(false);
    // 跨过 30min：置位 + 立即发射。
    evaluateMemoryBudgetSample(warnCounters(), newEpisodeStart! + 1800 * 1000);
    expect(getMemoryBudgetWatchdogStateForTest().sustainedWarningActive).toBe(true);
    const marks = payloads.filter((p) => p.sustainedWarning === true);
    expect(marks.length).toBeGreaterThanOrEqual(1);
  });
});

/**
 * S8/N30 可用性观察输入（spec-memory-bounding.md S8 amendment U96/N30）：
 * availability.hasAgentBrowsers 由 desktopResourceTelemetry 每 tick 零休眠
 * /proc 扫描后传入（本文件只记账，不做 IO）。true 时随 warning/critical
 * 发射携带 hasAgentBrowsers，false/缺省不携带；normal/resolved 恒不携带。
 * 模块态保留最后一次布尔观察（≤1 tick 滞后，镜像 lastReadingCounters 惯例）。
 */
describe("memoryBudgetWatchdog agent-browser availability (S8/N30)", () => {
  const warnCounters = () =>
    counters({ swapCurrentMib: 3500, swapMaxMib: 4000, memCurrentMib: 3000, memHighMib: 6144 });
  const criticalCounters = () =>
    counters({ swapCurrentMib: 3500, swapMaxMib: 4000, memCurrentMib: 6100, memHighMib: 6144 });
  const clearCounters = () =>
    counters({ swapCurrentMib: 3000, swapMaxMib: 4000, memCurrentMib: 3000, memHighMib: 6144 });

  let emitted: MemoryBudgetWarningPayload[];

  beforeEach(() => {
    resetMemoryBudgetWatchdogForTest();
    emitted = [];
    setMemoryBudgetWarningSink((payload) => emitted.push(payload));
  });

  function feed(
    count: number,
    sample: () => Record<string, number>,
    availability?: { hasAgentBrowsers?: boolean },
  ): void {
    for (let i = 0; i < count; i += 1) {
      evaluateMemoryBudgetSample(sample(), undefined, availability);
    }
  }

  it("availability true → warning 跃迁 payload 携带 hasAgentBrowsers，剧集内 refresh 同剧集号也携带", () => {
    feed(30, warnCounters, { hasAgentBrowsers: true });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("warning");
    expect(emitted[0]?.hasAgentBrowsers).toBe(true);
    const episodeId = emitted[0]?.episodeId;
    feed(6, warnCounters, { hasAgentBrowsers: true });
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("warning");
    expect(emitted[1]?.episodeId).toBe(episodeId);
    expect(emitted[1]?.hasAgentBrowsers).toBe(true);
  });

  it("availability false → payload 不携带 hasAgentBrowsers", () => {
    feed(30, warnCounters, { hasAgentBrowsers: false });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("warning");
    expect(emitted[0]?.hasAgentBrowsers).toBeUndefined();
  });

  it("升级 critical 且可用 → critical 跃迁 payload 携带 hasAgentBrowsers", () => {
    feed(12, criticalCounters, { hasAgentBrowsers: true });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("critical");
    expect(emitted[0]?.reason).toBe("memCeiling");
    expect(emitted[0]?.hasAgentBrowsers).toBe(true);
  });

  it("回 normal（resolved）即使可用也不携带 hasAgentBrowsers", () => {
    feed(30, warnCounters, { hasAgentBrowsers: true });
    expect(emitted).toHaveLength(1);
    feed(1, clearCounters, { hasAgentBrowsers: true });
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.level).toBe("normal");
    expect(emitted[1]?.reason).toBe("resolved");
    expect(emitted[1]?.hasAgentBrowsers).toBeUndefined();
  });

  it("可用性只在首个 tick 传入、其后缺省——最后的布尔值在后续 warning 发射中保持（≤1 tick 滞后的模块态语义）", () => {
    evaluateMemoryBudgetSample(warnCounters(), undefined, { hasAgentBrowsers: true });
    feed(29, warnCounters);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.level).toBe("warning");
    expect(emitted[0]?.hasAgentBrowsers).toBe(true);
  });
});
