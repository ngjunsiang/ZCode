import { describe, expect, it } from "vitest";
import {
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
