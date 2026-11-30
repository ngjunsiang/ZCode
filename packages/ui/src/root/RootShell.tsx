import type { ReactNode } from "react";
import { AlertDialogHost } from "@/AlertDialogHost.js";
import { ConfirmDialogHost } from "@/ConfirmDialog.js";
import { CuaPermissionObservationAttachment } from "@/cua-permission/CuaPermissionObservationAttachment.js";
import { useMemoryBudgetGuidance } from "@/hooks/useMemoryBudgetGuidance.js";
import { useMemoryBudgetWarnings } from "@/hooks/useMemoryBudgetWarnings.js";
import { PluginUiBackgroundHost, PluginUiFollowUpDialogHost } from "@/plugin-ui/index.js";

export function RootShell({ children }: { children: ReactNode }) {
  // S8/U95：水位订阅常驻 RootShell——横幅退役后这里是唯一常驻订阅点（critical
  // 系统通知 + guide 注入都挂在它上面）；chip 本体住 WorkspaceHeaderActionSection，
  // 随头部卸载，不能带走订阅。Web 远控在手机浏览器里不能用固定 100vh，
  // 地址栏收放会让底部输入区被裁到视口外；根节点改用动态视口高度。
  useMemoryBudgetWarnings();
  useMemoryBudgetGuidance();
  return (
    <div className="relative h-dvh">
      {children}
      <CuaPermissionObservationAttachment />
      <AlertDialogHost />
      <ConfirmDialogHost />
      <PluginUiFollowUpDialogHost />
      <PluginUiBackgroundHost />
    </div>
  );
}
