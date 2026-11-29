// Fork-side (@zcode/mobile): app-payload router for the production screen — the RN
// mirror of packages/web/src/main.tsx's onPayload (L1155-1211). Pure wiring, no
// React; keeps prod.tsx under the module's per-file line budget. Not an expo-router
// route (underscore prefix).
import type {
  WebRemoteControlAppPayload,
  WebRemoteControlWorkspaceListResult,
} from "@zcode/shared";
import { acceptWebRemoteControlBridgeInvalidation } from "#src/web-remote-control/app/webRemoteControlBridgeRecovery.js";
import type { createAcknowledgedWebRemoteControlRelayProtocol } from "@zcode/client";
import type { createWebRemoteControlAppPayloadRequester } from "#src/web-remote-control/adapters/payloadRequester.js";
import type { createWebRemoteControlTaskViewPublisher } from "#src/web-remote-control/app/webRemoteControlTaskView.js";

type RelayProtocol = ReturnType<typeof createAcknowledgedWebRemoteControlRelayProtocol>;
type Requester = ReturnType<typeof createWebRemoteControlAppPayloadRequester>;
type TaskView = ReturnType<typeof createWebRemoteControlTaskViewPublisher>;

export interface PayloadHandlerCtx {
  isDisposed(): boolean;
  getPending(): RelayProtocol | null;
  getActive(): RelayProtocol | null;
  getRequester(): Requester | null;
  getTaskView(): TaskView | null;
  applyWorkspaceList(result: WebRemoteControlWorkspaceListResult): void;
  scheduleBridgeRecovery(reason: string): void;
  append(line: string): void;
}

export function createPayloadHandler(ctx: PayloadHandlerCtx) {
  return (payload: WebRemoteControlAppPayload) => {
    if (ctx.isDisposed()) return;
    const p = payload as any;
    const type = p.zcode_type as string | undefined;
    if (type === "mobile-task-view-request") {
      ctx.getTaskView()?.request(p.epoch);
      return;
    }
    if (type === "rpc-frame" || type === "rpc-frame-ack") {
      if (!ctx.getPending()?.acceptPayload(payload)) {
        ctx.getActive()?.acceptPayload(payload);
      }
      return;
    }
    if (ctx.getRequester()?.acceptPayload(payload)) {
      return;
    }
    if (type === "workspace-list-updated") {
      ctx.applyWorkspaceList(p.result);
      return;
    }
    if (type === "bridge-degraded") {
      acceptWebRemoteControlBridgeInvalidation(
        ctx.getPending() ?? undefined,
        p.bridgeSessionId,
        p.reason,
      );
      acceptWebRemoteControlBridgeInvalidation(
        ctx.getActive() ?? undefined,
        p.bridgeSessionId,
        p.reason,
      );
      ctx.scheduleBridgeRecovery(`bridge-degraded:${p.reason ?? "unknown"}`);
      return;
    }
    if (type === "workspace-bridge-error") {
      const pending = ctx.getPending();
      if (pending && p.bridgeSessionId === pending.getBridgeSessionId()) {
        pending.markDegraded(p.reason);
      }
      if (p.bridgeSessionId === ctx.getActive()?.getBridgeSessionId()) {
        ctx.append("workspace-bridge-error: " + String(p.reason ?? "unknown"));
        acceptWebRemoteControlBridgeInvalidation(
          ctx.getActive() ?? undefined,
          p.bridgeSessionId,
          p.reason,
        );
      }
      ctx.scheduleBridgeRecovery(`workspace-bridge-error:${p.reason ?? "unknown"}`);
      return;
    }
    if (type === "app-error") {
      ctx.append(`app-error: ${p.reason} ${p.error ?? ""}`);
    }
  };
}

// Note vs the web orchestrator: the web keeps a bridge-service registration handle and
// disposes it inside the workspace-bridge-error branch; on RN the registration object
// lives in prod.tsx and the recovery flow (bootstrap → new bridge) rebuilds it, so the
// degradation path surfaces through scheduleBridgeRecovery instead.
