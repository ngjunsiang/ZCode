import { useEffect, useMemo, useRef, useState } from "react";
import { DesktopCommandIds } from "@zcode/shared";
import { TID_MEMORY_BUDGET_BANNER } from "@zcode/shared/test-ids";
import { TriangleAlertIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { formatMemoryBudgetStats } from "@/store/memoryBudgetStore.js";
import { useMemoryBudgetStore } from "@/store/memoryBudgetStore.js";
import { requestPluginStoreOpen } from "@/lib/pluginStoreNavigation.js";

/**
 * S8/U95-N29 内存预算 chip：住 WorkspaceHeaderActionSection 顶栏右组首位，
 * 替代 RootShell 覆盖层横幅——不再遮挡窗格头会话菜单（用户方向 2026-11-30）。
 *
 * 本组件是纯 store 渲染：看门狗订阅常驻 RootShell（useMemoryBudgetWarnings），
 * chip 随 WorkspaceHeader 卸载不会带走订阅与系统通知；web/手机远控的 store
 * 永远为空，天然不渲染。critical=红（D2：仅变色，无更宽横幅回归）；
 * resolved 推送即隐藏（U94 生命周期不变）；~60s stats refresh 原地更新数字。
 *
 * 操作轮播（D3/D4）：单条可见，30s 轮换，hover/focus 暂停（点击目标不能是
 * 移动靶），宽度用 min-w 稳定不随文案抖动。改状态的动作先 confirm（destructive）：
 * 关闲置浏览器走 IPlatformService.closeIdleAgentBrowsers（主进程执行，仅 Linux）；
 * 重启走 executeDesktopCommand(RelaunchApp)；禁用插件导航到插件市场
 * （导航即动作——盲选禁用需要选择器，spec 已注记该偏差）。
 * S8/N30：close-browsers 按 payload 的 hasAgentBrowsers 门控进轮播（absent =
 * 不进轮播），renderer 不探测；点击后 killed=0 发中性 info toast（≤1 tick
 * 滞后窗口内浏览器可能已退出或全忙碌），不再用成功框架报「已关闭 0 个」。
 */

const ACTION_ROTATION_MS = 30_000;

interface ChipAction {
  id: "disable-plugins" | "close-browsers" | "restart-app";
  label: string;
  run: () => void | Promise<void>;
}

export function MemoryBudgetChip() {
  const warning = useMemoryBudgetStore((state) => state.warning);
  const platform = useOptionalPlatform();
  const { intl } = useZCodeIntl();
  const requestConfirmation = useConfirmDialog();
  const [actionIndex, setActionIndex] = useState(0);
  const rotationPausedRef = useRef(false);

  const actions = useMemo<ChipAction[]>(() => {
    if (!platform) return [];
    // S8/N30：close-browsers 只在 payload 报告存在 agent 浏览器（且平台能力
    // 存在）时进轮播——payload 缺席 = 无/未知，动作不出现（renderer 不探测）。
    const closeBrowsers: ChipAction = {
      id: "close-browsers",
      label: intl.formatMessage({ id: "app.memoryBudget.actionCloseBrowsers" }),
      run: async () => {
        const confirmed = await requestConfirmation({
          title: intl.formatMessage({ id: "app.memoryBudget.confirmCloseBrowsersTitle" }),
          description: intl.formatMessage({
            id: "app.memoryBudget.confirmCloseBrowsersDescription",
          }),
          confirmLabel: intl.formatMessage({ id: "app.memoryBudget.actionCloseBrowsers" }),
          confirmVariant: "destructive",
        });
        if (!confirmed) return;
        const result = await platform.closeIdleAgentBrowsers?.();
        // S8/N30：killed=0（浏览器在 ≤1 tick 滞后窗口内已退出/全忙碌）发中性
        // info toast，不用成功框架报「已关闭 0 个」（E15）。
        if ((result?.killed ?? 0) > 0) {
          toast(
            intl.formatMessage(
              { id: "app.memoryBudget.browsersClosed" },
              { count: result?.killed ?? 0 },
            ),
            { variant: "success" },
          );
        } else {
          toast(intl.formatMessage({ id: "app.memoryBudget.noBrowsersClosed" }), {
            variant: "info",
          });
        }
      },
    };
    return [
      {
        id: "disable-plugins",
        label: intl.formatMessage({ id: "app.memoryBudget.actionDisablePlugins" }),
        // 打开插件市场（导航即动作；启用中的插件在那里统一管理）。
        run: () => requestPluginStoreOpen(),
      },
      ...(warning?.hasAgentBrowsers === true &&
      typeof platform.closeIdleAgentBrowsers === "function"
        ? [closeBrowsers]
        : []),
      {
        id: "restart-app",
        label: intl.formatMessage({ id: "app.memoryBudget.actionRestartApp" }),
        run: async () => {
          const confirmed = await requestConfirmation({
            title: intl.formatMessage({ id: "app.memoryBudget.confirmRestartTitle" }),
            description: intl.formatMessage({ id: "app.memoryBudget.confirmRestartDescription" }),
            confirmLabel: intl.formatMessage({ id: "app.memoryBudget.actionRestartApp" }),
            confirmVariant: "destructive",
          });
          if (!confirmed) return;
          await platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp);
        },
      },
    ];
  }, [intl, platform, requestConfirmation, warning?.hasAgentBrowsers]);

  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const actionCount = actions.length;

  useEffect(() => {
    if (actionCount < 2) return;
    const timer = setInterval(() => {
      if (!rotationPausedRef.current) {
        setActionIndex((index) => (index + 1) % actionCount);
      }
    }, ACTION_ROTATION_MS);
    return () => clearInterval(timer);
  }, [actionCount]);

  if (!warning || warning.level === "normal") {
    return null;
  }

  const critical = warning.level === "critical";
  const stats = formatMemoryBudgetStats(intl, warning);
  const currentAction = actionsRef.current[actionIndex % Math.max(actionsRef.current.length, 1)];

  return (
    <div
      data-testid={TID_MEMORY_BUDGET_BANNER}
      data-level={warning.level}
      role="status"
      aria-live="polite"
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1",
        critical
          ? "border-destructive/40 bg-destructive/10"
          : "border-amber-500/40 bg-amber-500/10",
      )}
    >
      <TriangleAlertIcon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", critical ? "text-destructive" : "text-amber-500")}
      />
      <span className="truncate text-ui-xs font-medium text-foreground">
        {intl.formatMessage({
          id: critical ? "app.memoryBudget.chipCritical" : "app.memoryBudget.chipWarning",
        })}
      </span>
      {stats ? <span className="truncate text-ui-xs text-muted-foreground">{stats}</span> : null}
      {currentAction ? (
        <button
          type="button"
          data-testid={`${TID_MEMORY_BUDGET_BANNER}-action`}
          // 轮播暂停 = 指针/键盘聚焦期间不换目标（移动靶点不到）；离开即恢复。
          onMouseEnter={() => {
            rotationPausedRef.current = true;
          }}
          onMouseLeave={() => {
            rotationPausedRef.current = false;
          }}
          onFocus={() => {
            rotationPausedRef.current = true;
          }}
          onBlur={() => {
            rotationPausedRef.current = false;
          }}
          onClick={() => {
            void currentAction.run();
          }}
          className={cn(
            "min-w-36 max-w-52 shrink-0 cursor-pointer truncate rounded-md border px-1.5 py-0.5 text-left text-ui-xs",
            critical
              ? "border-destructive/30 hover:bg-destructive/20"
              : "border-amber-500/30 hover:bg-amber-500/20",
          )}
        >
          {currentAction.label}
        </button>
      ) : null}
    </div>
  );
}
