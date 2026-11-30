import { useEffect, useRef } from "react";
import type { MemoryBudgetWarningPayload } from "@zcode/shared";
import { ensureAgentV4ConnectionHandshake } from "@/v4/agentV4ConnectionHandshake.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { formatMemoryBudgetStats } from "@/store/memoryBudgetStore.js";
import { getVisibleTaskMetas } from "@/store/zcodeSessionStoreSelectors.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { resolveWorkspaceRemoteSessionId } from "@/lib/workspaceServiceResolver.js";
import type { IServiceAccessor } from "@zcode/services";
import type { ZCodeTaskMeta } from "@zcode/shared";

/**
 * S8/U95-N29 内存预算 guide 注入（spec-memory-bounding.md S8 D5/D6）：
 *
 * 触发：critical 跃迁（reason=memCeiling 的 critical payload）或 warning 剧集
 * 满足 `sustainedWarning`（N29 恰一次置位）。以 episodeId 去重——每个剧集每个
 * 会话至多注入一次；N28 的 ≈60s stats refresh 复用同一剧集号，天然不重复。
 *
 * 受众：全部「忙碌」会话（task.status === "running" 或 activeInputId 在途），
 * 经 v4 sendText + requestedDelivery:"guide" 注入——guide 由 CLI CommandInbox
 * 接纳进在途 turn，不打断思考；idle 会话不注入（guide 会开新 turn，D5）。
 *
 * 远端路由：与 useTaskInteractionAutoResolutionSnooze 同一裁决——远程 workspace
 * 必须回到原 host 的 service，解析不到就不注入（绝不回退本地 service 误投）。
 *
 * 平台不实现订阅（web/手机远控）时整体 no-op。
 */

interface BusyTarget {
  task: ZCodeTaskMeta;
  services: IServiceAccessor | null;
}

function collectBusyTargets(contextServices: ReturnType<typeof useOptionalServices>): BusyTarget[] {
  const remoteState = useRemoteWorkspaceSessionStore.getState();
  const store = useZCodeSessionStore.getState();
  const targets: BusyTarget[] = [];
  for (const workspaceState of Object.values(store.workspaces)) {
    for (const task of getVisibleTaskMetas(workspaceState)) {
      const runtime = workspaceState.taskRuntimeByTaskId[task.taskId];
      const busy = task.status === "running" || Boolean(runtime?.activeInputId);
      if (!busy) continue;
      const workspaceIdentity = task.workspaceIdentity?.trim() || undefined;
      let services = contextServices;
      if (workspaceIdentity) {
        const resolvedRemoteSessionId = resolveWorkspaceRemoteSessionId(
          {
            workspacePath: task.workspacePath,
            workspaceIdentity,
            remoteTarget: true,
          },
          remoteState,
        );
        services = resolvedRemoteSessionId
          ? (remoteState.sessionsById[resolvedRemoteSessionId]?.services ?? null)
          : null;
        // 远端解析不到原 host：保留 null（跳过并记日志），绝不回退本地 service
        // ——同一 taskId 可能被投递到错误 workspace（snooze 既有结论）。
      }
      targets.push({ task, services });
    }
  }
  return targets;
}

export function useMemoryBudgetGuidance(): void {
  const platform = useOptionalPlatform();
  const contextServices = useOptionalServices();
  const { intl } = useZCodeIntl();
  const injectedEpisodesRef = useRef(new Set<string>());

  useEffect(() => {
    const subscribe = platform?.onMemoryBudgetWarning;
    if (!subscribe) {
      return;
    }
    const dispose = subscribe((payload: MemoryBudgetWarningPayload) => {
      const isTrigger = payload.level === "critical" || payload.sustainedWarning === true;
      if (!isTrigger || injectedEpisodesRef.current.has(payload.episodeId)) {
        return;
      }
      injectedEpisodesRef.current.add(payload.episodeId);
      const stats = formatMemoryBudgetStats(intl, payload) ?? "";
      const text = [
        intl.formatMessage({ id: "app.memoryBudget.injectIntro" }, { stats }),
        intl.formatMessage({ id: "app.memoryBudget.injectBulletBrowsers" }),
        intl.formatMessage({ id: "app.memoryBudget.injectBulletProcesses" }),
      ].join("\n");

      void (async () => {
        const targets = collectBusyTargets(contextServices);
        logger.lifecycle.info("[memory-budget] guide 注入触发", {
          episodeId: payload.episodeId,
          level: payload.level,
          busyTargets: targets.length,
        });
        for (const { task, services } of targets) {
          const agentService = services?.zcodeAgentService;
          if (!agentService) {
            logger.debug("[memory-budget] 跳过未连接 workspace 的忙碌会话", {
              taskId: task.taskId,
              workspaceKey: task.workspaceIdentity ?? task.workspacePath,
            });
            continue;
          }
          try {
            await ensureAgentV4ConnectionHandshake(agentService);
            const envelope = createCommandEnvelope({
              type: "sendText",
              sessionId: task.taskId,
              payload: { text, requestedDelivery: "guide" },
            });
            await agentService.sendConversationCommandV4({
              workspacePath: task.workspacePath,
              ...(task.workspaceIdentity?.trim()
                ? { workspaceIdentity: task.workspaceIdentity.trim() }
                : {}),
              envelope,
            });
          } catch (error) {
            logger.warn("[memory-budget] guide 注入失败（单会话不影响其余目标）", {
              taskId: task.taskId,
              episodeId: payload.episodeId,
              error,
            });
          }
        }
      })();
    });
    return dispose;
  }, [platform, contextServices, intl]);
}
