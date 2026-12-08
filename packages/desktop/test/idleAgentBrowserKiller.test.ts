import { describe, expect, it } from "vitest";
import {
  collectBusySamplePids,
  selectIdleAgentBrowserTargets,
  type AgentBrowserProcSnapshot,
} from "../src/main/idleAgentBrowserKiller.js";

/**
 * S8/U95-N29「关闭闲置 agent 浏览器」纯选择器矩阵（spec E11 的选择器部分）。
 * 只选：@playwright/mcp 进程对后代中携带 ms-playwright-mcp profile 的 chrome；
 * 忙碌进程对的后代、无主 chrome、其它 profile 的 chrome 永不选中。
 * 执行体（/proc 采集 + tick 采样 + SIGTERM）不在单测范围——进程副作用。
 */

function snap(pid: number, ppid: number, comm: string, cmdline: string): AgentBrowserProcSnapshot {
  return { pid, ppid, comm, cmdline };
}

const IDLE_WRAPPER = snap(100, 1, "npm", "npm exec @playwright/mcp@latest");
const IDLE_NODE = snap(101, 100, "node", "node /home/x/.npm/_npx/@playwright/mcp/serve.js");

function chromeTree(mainPid: number, rendererPid: number, ppidOfMain: number) {
  return [
    snap(
      mainPid,
      ppidOfMain,
      "chrome",
      `chrome --user-data-dir=/home/x/.cache/ms-playwright-mcp/mcp-chrome-abc --no-first-run`,
    ),
    snap(
      rendererPid,
      mainPid,
      "chrome",
      `chrome --type=renderer --user-data-dir=/home/x/.cache/ms-playwright-mcp/mcp-chrome-abc`,
    ),
  ];
}

describe("selectIdleAgentBrowserTargets", () => {
  it("E11a: 闲置进程对的整棵 chrome 树（含 renderer 子进程）都被选中", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, ...chromeTree(200, 201, 101)];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set())).toEqual([200, 201]);
  });

  it("E11b: 忙碌进程对的后代不选中", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, ...chromeTree(200, 201, 101)];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set([100]))).toEqual([]);
  });

  it("E11c: 无主 chrome（不在任何 @playwright/mcp 进程对之下）永不选中", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, ...chromeTree(300, 301, 1)];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set())).toEqual([]);
  });

  it("E11d: 闲置进程对但没有挂浏览器 → 空集", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set())).toEqual([]);
  });

  it("E11e: 其它 profile 的 chrome（用户浏览器）挂在闲置进程对下也不选中", () => {
    const userChrome = snap(
      400,
      101,
      "chrome",
      "chrome --user-data-dir=/home/x/.config/google-chrome",
    );
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, userChrome];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set())).toEqual([]);
  });

  it("E11f: 两个进程对一忙一闲 → 只选闲置方的 chrome", () => {
    const busyWrapper = snap(500, 1, "npm", "npm exec @playwright/mcp@latest");
    const busyNode = snap(501, 500, "node", "node .../@playwright/mcp/serve.js");
    const snapshots = [
      IDLE_WRAPPER,
      IDLE_NODE,
      busyWrapper,
      busyNode,
      ...chromeTree(200, 201, 101),
      ...chromeTree(600, 601, 501),
    ];
    expect(selectIdleAgentBrowserTargets(snapshots, new Set([500]))).toEqual([200, 201]);
  });

  it("E11g: npm 包装与其 node 子进程都匹配 @playwright/mcp，但都不作为 chrome 目标", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE];
    const targets = selectIdleAgentBrowserTargets(snapshots, new Set());
    expect(targets).toEqual([]);
    // 选择器不会把进程对自身当目标（comm 不是 chrome 且无 profile 路径）。
    expect(targets).not.toContain(100);
    expect(targets).not.toContain(101);
  });
});

// 判忙采样矩阵：chrome 子进程命令行不重复 --user-data-dir（profile 标记只在
// chrome 主进程），采样必须截断在主进程处；非 chrome 后代一律照常采样。
function samplingChromeTree(mainPid: number, rendererPid: number, gpuPid: number, ppidOfMain: number) {
  return [
    snap(
      mainPid,
      ppidOfMain,
      "chrome",
      `chrome --user-data-dir=/home/x/.cache/ms-playwright-mcp/mcp-chrome-abc --no-first-run`,
    ),
    snap(rendererPid, mainPid, "chrome", "chrome --type=renderer"),
    snap(gpuPid, mainPid, "chrome", "chrome --type=gpu-process"),
  ];
}

describe("collectBusySamplePids", () => {
  it("chrome 主进程及其子树（renderer/gpu，无 profile 标记）不进入采样集", () => {
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, ...samplingChromeTree(200, 201, 202, 101)];
    const samplePids = collectBusySamplePids(snapshots);
    // 只采样进程对自身（npm 包装 + node）；chrome 主进程与 chrome 内部子进程
    // 的例行 tick 不是忙碌信号，全部排除。
    expect(samplePids.get(100)).toEqual([100, 101]);
  });

  it("仅有非 chrome 后代的进程对全部采样（含携带 profile 路径的非 chrome 进程，不过度裁剪）", () => {
    const logTailer = snap(
      110,
      101,
      "tail",
      "tail -f /home/x/.cache/ms-playwright-mcp/mcp-chrome-abc/chrome_debug.log",
    );
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, logTailer];
    const samplePids = collectBusySamplePids(snapshots);
    // 非 chrome 进程即使命令行携带 ms-playwright-mcp 也照常采样——截断条件
    // 是 profile 标记 + comm 为 chrome，二者缺一不可。
    expect(samplePids.get(100)).toEqual([100, 101, 110]);
  });

  it("两个进程对都无 chrome 子树 → 各自完整采样", () => {
    const wrapper2 = snap(500, 1, "npm", "npm exec @playwright/mcp@latest");
    const node2 = snap(501, 500, "node", "node .../@playwright/mcp/serve.js");
    const snapshots = [IDLE_WRAPPER, IDLE_NODE, wrapper2, node2];
    const samplePids = collectBusySamplePids(snapshots);
    expect(samplePids.get(100)).toEqual([100, 101]);
    expect(samplePids.get(500)).toEqual([500, 501]);
  });
});
