import { TriangleAlertIcon } from "lucide-react";
import { TID_MEMORY_BUDGET_BANNER } from "@zcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useMemoryBudgetStore } from "@/store/memoryBudgetStore.js";

/**
 * S8/U95-N29 内存预算 chip：住 WorkspaceHeaderActionSection 顶栏右组首位，
 * 替代 RootShell 覆盖层横幅——不再遮挡窗格头会话菜单（用户方向 2026-11-30）。
 *
 * 本组件是纯 store 渲染：看门狗订阅常驻 RootShell（useMemoryBudgetWarnings），
 * chip 随 WorkspaceHeader 卸载不会带走订阅与系统通知；web/手机远控的 store
 * 永远为空，天然不渲染。critical=红（D2：仅变色，无更宽横幅回归）；
 * resolved 推送即隐藏（U94 生命周期不变）；~60s stats refresh 原地更新数字。
 */
export function MemoryBudgetChip() {
  const warning = useMemoryBudgetStore((state) => state.warning);
  const { intl } = useZCodeIntl();

  if (!warning || warning.level === "normal") {
    return null;
  }

  const critical = warning.level === "critical";
  const swapText =
    warning.swapCurrentMib !== undefined && warning.swapMaxMib !== undefined
      ? intl.formatMessage(
          { id: "app.memoryBudget.swapValues" },
          {
            current: warning.swapCurrentMib,
            limit: warning.swapMaxMib,
          },
        )
      : null;
  const memText =
    warning.memCurrentMib !== undefined && warning.memHighMib !== undefined
      ? intl.formatMessage(
          { id: "app.memoryBudget.memValues" },
          {
            current: warning.memCurrentMib,
            limit: warning.memHighMib,
          },
        )
      : null;
  const stats = [swapText, memText].filter(Boolean).join(" · ");

  return (
    <div
      data-testid={TID_MEMORY_BUDGET_BANNER}
      data-level={warning.level}
      role="status"
      aria-live="polite"
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1",
        critical ? "border-destructive/40 bg-destructive/10" : "border-amber-500/40 bg-amber-500/10",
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
      {stats ? (
        <span className="truncate text-ui-xs text-muted-foreground">{stats}</span>
      ) : null}
    </div>
  );
}
