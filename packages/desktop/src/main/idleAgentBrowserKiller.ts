import { readFile, readdir } from "node:fs/promises";

/**
 * S8/U95-N29「关闭闲置 agent 浏览器」的主进程执行体（spec-memory-bounding.md
 * S8 操作目录第 2 项）。Renderer 无 /proc 访问能力，动作经 IPlatformService
 * invoke 到这里执行；仅 Linux 桌面有意义，其它平台恒返回 { killed: 0 }。
 * S8/N30 另外导出 tick 侧可用性探测 hasAgentBrowsers()（只判存在不判闲），
 * 供遥测采样接线进看门狗 payload。
 *
 * 判闲启发式与运维脚本 zcode-playwright-mcp-sweep 同族：
 * - 目标限定 `@playwright/mcp` MCP 进程对（npm 包装 + node 服务）后代中、
 *   命令行携带 `ms-playwright-mcp` profile 的 chrome 进程——其它 chrome
 *   （用户自开的浏览器）永不触碰；
 * - 采样 ~1.5s CPU tick：MCP 进程对仍在服务调用（tick 增长）→ 视为忙碌，
 *   跳过（关掉正在服务的浏览器会直接打断会话的工具调用）；
 * - 选中即 SIGTERM。会话下次调用浏览器工具时由 playwright MCP 自行重启
 *   浏览器（已验证行为），故此动作对忙碌会话的风险面 = 一次可恢复的
 *   工具错误，confirm 弹窗先行（D3）。
 */

/** 纯快照：一个进程的平铺事实（/proc 采集产物，测试可 wholly 合成）。 */
export interface AgentBrowserProcSnapshot {
  pid: number;
  ppid: number;
  comm: string;
  cmdline: string;
}

const PLAYWRIGHT_MCP_MARK = "@playwright/mcp";
const PROFILE_MARK = "ms-playwright-mcp";

/**
 * 纯选择器：给定进程快照 + 忙碌 MCP 进程对 pid 集合，返回应终止的
 * chrome pid（闲置进程对后代中携带 ms-playwright-mcp profile 的全部进程）。
 * 无主 chrome（不在任何 @playwright/mcp 进程对之下）永不选中。
 */
export function selectIdleAgentBrowserTargets(
  snapshots: AgentBrowserProcSnapshot[],
  busyWrapperPids: ReadonlySet<number>,
): number[] {
  const byPid = new Map<number, AgentBrowserProcSnapshot>();
  const childrenByPpid = new Map<number, number[]>();
  for (const proc of snapshots) {
    byPid.set(proc.pid, proc);
    const list = childrenByPpid.get(proc.ppid);
    if (list) {
      list.push(proc.pid);
    } else {
      childrenByPpid.set(proc.ppid, [proc.pid]);
    }
  }

  const wrappers = snapshots.filter(
    (proc) => proc.cmdline.includes(PLAYWRIGHT_MCP_MARK) && proc.comm !== "chrome",
  );

  const targets = new Set<number>();
  const collectBrowserDescendants = (pid: number): void => {
    for (const child of childrenByPpid.get(pid) ?? []) {
      const proc = byPid.get(child);
      if (!proc) continue;
      if (proc.cmdline.includes(PROFILE_MARK)) {
        targets.add(child);
      }
      // chrome 树本身也要下钻（renderer/gpu 等 --type 子进程挂在 chrome 主进程下）。
      collectBrowserDescendants(child);
    }
  };

  // 祖先链上任一进程对成员忙碌 → 整个进程对（含 node 子进程这一"wrapper"）
  // 视为忙碌：node 是 npm 包装的直接子进程，忙碌必须沿 ppid 链向上传播。
  const hasBusyAncestor = (proc: AgentBrowserProcSnapshot): boolean => {
    let current = proc;
    const seen = new Set<number>([proc.pid]);
    for (;;) {
      const parent = byPid.get(current.ppid);
      if (!parent || seen.has(parent.pid)) return false;
      seen.add(parent.pid);
      if (busyWrapperPids.has(parent.pid)) return true;
      current = parent;
    }
  };

  for (const wrapper of wrappers) {
    if (busyWrapperPids.has(wrapper.pid) || hasBusyAncestor(wrapper)) continue;
    collectBrowserDescendants(wrapper.pid);
  }
  return [...targets];
}

/**
 * 纯采样集收集器：给定进程快照，返回每个 @playwright/mcp 进程对应采样
 * CPU tick 的 pid 集合（进程对自身 + 非 chrome 后代）。chrome 主进程
 * （命令行携带 ms-playwright-mcp profile 且 comm 为 chrome）自身不采样，
 * 且采样在此截断、不进入其子树：chrome 子进程（renderer/gpu 等）命令行
 * 不重复 --user-data-dir（profile 标记只在主进程），继续下钻会把它们误
 * 采样，而其例行 tick 会把闲置进程对误判为忙碌 → 闲置浏览器永远关不掉。
 */
export function collectBusySamplePids(
  snapshots: AgentBrowserProcSnapshot[],
): Map<number, number[]> {
  const byPid = new Map<number, AgentBrowserProcSnapshot>();
  const childrenByPpid = new Map<number, number[]>();
  for (const proc of snapshots) {
    byPid.set(proc.pid, proc);
    const list = childrenByPpid.get(proc.ppid);
    if (list) {
      list.push(proc.pid);
    } else {
      childrenByPpid.set(proc.ppid, [proc.pid]);
    }
  }

  const wrappers = snapshots.filter(
    (proc) => proc.cmdline.includes(PLAYWRIGHT_MCP_MARK) && proc.comm !== "chrome",
  );

  const samplePidsByWrapper = new Map<number, number[]>();
  for (const wrapper of wrappers) {
    const samplePids = [wrapper.pid];
    const walk = (pid: number): void => {
      for (const child of childrenByPpid.get(pid) ?? []) {
        const proc = byPid.get(child);
        if (!proc) continue;
        if (proc.cmdline.includes(PROFILE_MARK) && proc.comm === "chrome") {
          // chrome 主进程：自身 tick 非忙碌信号，子树全是 chrome 内部进程，
          // 同样非忙碌信号——不再下钻（否则 renderer 例行 tick 误判忙碌）。
          continue;
        }
        samplePids.push(child);
        walk(child);
      }
    };
    walk(wrapper.pid);
    samplePidsByWrapper.set(wrapper.pid, samplePids);
  }
  return samplePidsByWrapper;
}

async function readProcSnapshot(pid: number): Promise<AgentBrowserProcSnapshot | null> {
  try {
    const [comm, cmdline, status] = await Promise.all([
      readFile(`/proc/${pid}/comm`, "utf8"),
      readFile(`/proc/${pid}/cmdline`, "utf8"),
      readFile(`/proc/${pid}/status`, "utf8"),
    ]);
    const ppidMatch = /^PPid:\s+(\d+)/m.exec(status);
    if (!ppidMatch) return null;
    return {
      pid,
      ppid: Number(ppidMatch[1]),
      comm: comm.trim(),
      cmdline: cmdline.replaceAll("\0", " "),
    };
  } catch {
    return null; // 进程已退出 / 权限不足——跳过。
  }
}

async function listProcessPids(): Promise<number[]> {
  const entries = await readdir("/proc");
  return entries.filter((entry) => /^\d+$/.test(entry)).map((entry) => Number(entry));
}

/**
 * /proc 平铺快照采集——closeIdleAgentBrowserTrees 与 hasAgentBrowsers 共用的
 * 单一来源（S8/N30 抽取，避免第二份拷贝）。/proc 目录列举失败（容器/权限）
 * 降级为空数组：两个调用方都把空快照视为「无事可做」（关闭返回 killed 0，
 * 可用性返回 false），与既有失败语义一致。
 */
async function collectProcSnapshots(): Promise<AgentBrowserProcSnapshot[]> {
  let pids: number[];
  try {
    pids = await listProcessPids();
  } catch {
    return [];
  }
  return (await Promise.all(pids.map((pid) => readProcSnapshot(pid)))).filter(
    (proc): proc is AgentBrowserProcSnapshot => proc !== null,
  );
}

/** /proc/<pid>/stat 的 utime+stime（第 14/15 字段；comm 可含空格，从最后一个 `)` 后切分）。 */
async function readCpuTicks(pid: number): Promise<number | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 1);
    const fields = rest.trim().split(/\s+/);
    // rest 自原第 3 字段（state）起：utime = 第 12、stime = 第 13（0 基）。
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    return utime + stime;
  } catch {
    return null;
  }
}

const BUSY_SAMPLE_MS = 1500;

/**
 * 执行体：扫描 /proc → 采样判闲 → SIGTERM 选中目标。返回终止的进程数
 * （信号已送达计 1；进程中途自行退出的不计）。
 */
export async function closeIdleAgentBrowserTrees(): Promise<{ killed: number }> {
  if (process.platform !== "linux") {
    return { killed: 0 };
  }
  const snapshots = await collectProcSnapshots();

  const wrappers = snapshots.filter(
    (proc) => proc.cmdline.includes(PLAYWRIGHT_MCP_MARK) && proc.comm !== "chrome",
  );
  if (wrappers.length === 0) {
    return { killed: 0 };
  }

  // 判忙采样：进程对自身 + 非 chrome 后代的 CPU tick（chrome 渲染进程自己会
  // 周期性耗 tick，不能作为忙碌信号——判据是 MCP 进程对是否在服务调用）。
  // chrome 子进程（renderer/gpu 等）命令行不携带 profile 标记，会被误采样；
  // 其例行 tick 会把闲置进程对误判为忙碌 → 采样在 chrome 主进程处截断，
  // 不进入其子树（见 collectBusySamplePids）。
  const samplePidsByWrapper = collectBusySamplePids(snapshots);

  const ticksBefore = new Map<number, number | null>();
  for (const samplePids of samplePidsByWrapper.values()) {
    for (const pid of samplePids) {
      ticksBefore.set(pid, await readCpuTicks(pid));
    }
  }
  await new Promise((resolve) => setTimeout(resolve, BUSY_SAMPLE_MS));

  const busyWrapperPids = new Set<number>();
  for (const [wrapperPid, samplePids] of samplePidsByWrapper) {
    for (const pid of samplePids) {
      const before = ticksBefore.get(pid);
      if (before === null || before === undefined) continue;
      const after = await readCpuTicks(pid);
      if (after === null) continue;
      if (after > before) {
        busyWrapperPids.add(wrapperPid);
        break;
      }
    }
  }

  const targets = selectIdleAgentBrowserTargets(snapshots, busyWrapperPids);
  let killed = 0;
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGTERM");
      killed += 1;
    } catch {
      // 进程已退出 / 权限不足——不计入。
    }
  }
  return { killed };
}

/**
 * S8/N30 可用性探测：是否存在挂 ms-playwright-mcp 浏览器的 @playwright/mcp
 * 进程对。只在遥测 tick 上调（desktopResourceTelemetry 接线），零休眠 /proc
 * 扫描：可用性只判存在不判闲——判闲需 1.5s 采样，tick 上太贵；全忙碌舰队
 * 的极端情形由点击时的中性 toast 兜底。选择器以空忙碌集调用，与点击时的
 * 闲置选择共用同一「进程对 + 已挂 chrome」判据（单一事实来源）。
 * 非 Linux / /proc 不可读 → false（安全降级：chip 隐藏该动作）。
 */
export async function hasAgentBrowsers(): Promise<boolean> {
  if (process.platform !== "linux") {
    return false;
  }
  const snapshots = await collectProcSnapshots();
  return selectIdleAgentBrowserTargets(snapshots, new Set()).length > 0;
}
