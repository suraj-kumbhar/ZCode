// Fork-side (@zcode/mobile): workspace bridge-open mechanics for the production
// screen — the RN mirror of packages/web/src/main.tsx openWorkspaceBridge
// (L1440-1539): bridge-open request → bridge-ready → acknowledged relay adapter →
// connectViaProtocol services → service registration → active swap. Pure protocol
// wiring, no React; prod.tsx supplies the refs/callbacks via the context. Not an
// expo-router route (underscore prefix).
import type { WebRemoteControlAppPayload, WebRemoteControlExternalWorkspaceBridge } from "@zcode/shared";
import { createAcknowledgedWebRemoteControlRelayProtocol } from "@zcode/client";
import type { AcknowledgedWebRemoteControlRelayProtocolAdapter } from "@zcode/client";
import type { createWebRemoteControlAppPayloadRequester } from "#src/web-remote-control/adapters/payloadRequester.js";
import type { createWebRemoteControlTaskViewPublisher } from "#src/web-remote-control/app/webRemoteControlTaskView.js";
import type { WebRemoteControlTerminalTransport } from "#src/web-remote-control/adapters/webRemoteControlTransport.js";
import {
  connectWebRemoteControlWorkspaceBridgeServices,
  registerWebRemoteControlWorkspaceBridgeServices,
  type WebRemoteControlWorkspaceBridgeServiceRegistration,
} from "#src/web-remote-control/app/webRemoteControlWorkspaceBridgeSession.js";
import { makeId } from "./_zmobileTypes";

type RelayProtocol = AcknowledgedWebRemoteControlRelayProtocolAdapter;
type Requester = ReturnType<typeof createWebRemoteControlAppPayloadRequester>;
type TaskView = ReturnType<typeof createWebRemoteControlTaskViewPublisher>;

export interface BridgeOpenerCtx {
  isDisposed(): boolean;
  getTransport(): WebRemoteControlTerminalTransport | null;
  getRequester(): Requester | null;
  getPending(): RelayProtocol | null;
  getActive(): RelayProtocol | null;
  setActive(protocol: RelayProtocol | null): void;
  setPending(protocol: RelayProtocol | null): void;
  getRegistration(): WebRemoteControlWorkspaceBridgeServiceRegistration | null;
  setRegistration(registration: WebRemoteControlWorkspaceBridgeServiceRegistration | null): void;
  getTaskView(): TaskView | null;
  abortPendingBridge(): void;
  setBridgeAbort(abort: AbortController | null): void;
  nextBridgeGeneration(): number;
  getActiveGeneration(): number;
  getTerminalClientSessionId(): string;
  /** Called once the new bridge is active: React-state updates + enterChat on the RN side. */
  onBridgeActive(bridge: WebRemoteControlExternalWorkspaceBridge, services: any): Promise<void>;
  scheduleBridgeRecovery(reason: string): void;
  append(line: string): void;
}

export function createBridgeOpener(ctx: BridgeOpenerCtx) {
  return async function openWorkspaceBridge(workspaceKey: string, taskId?: string): Promise<void> {
    const transport = ctx.getTransport();
    const requester = ctx.getRequester();
    if (!transport || !requester || ctx.isDisposed()) return;

    const bridgeSessionId = makeId("bridge");
    const bridgeGeneration = ctx.nextBridgeGeneration();
    const generationAtStart = bridgeGeneration;
    const isCurrent = () =>
      !ctx.isDisposed() && generationAtStart === ctx.getActiveGeneration();
    ctx.abortPendingBridge();
    const bridgeAbort = new AbortController();
    ctx.setBridgeAbort(bridgeAbort);

    ctx.append(`bridge-open: ${workspaceKey}${taskId ? ` task ${taskId}` : ""}`);
    let response: any;
    try {
      response = await requester.requestAppPayload<any>(
        {
          zcode_type: "workspace-bridge-open",
          terminalClientSessionId: ctx.getTerminalClientSessionId(),
          requestId: makeId("workspace-bridge"),
          bridgeSessionId,
          bridgeGeneration,
          workspaceKey,
          ...(taskId ? { taskId } : {}),
        } as any,
        ((p: any) =>
          p.zcode_type === "workspace-bridge-ready" &&
          p.bridgeSessionId === bridgeSessionId) as any,
        { timeoutMs: 20_000 },
      );
    } catch (error: any) {
      ctx.append("bridge-open failed: " + JSON.stringify(error?.reason ?? String(error)));
      return;
    }
    if (!isCurrent() || bridgeAbort.signal.aborted) {
      ctx.append("bridge superseded");
      return;
    }
    const bridge = response.bridge as WebRemoteControlExternalWorkspaceBridge;

    // acknowledged adapter wired to the transport's rpc-frame path (mirror L1476-1489)
    const relayProtocol = createAcknowledgedWebRemoteControlRelayProtocol({
      bridgeSessionId: (bridge as any).bridgeSessionId,
      bridgeGeneration: (bridge as any).bridgeGeneration,
      recoveryId: (bridge as any).recoveryId,
      measureFrameBytes: ((frame: unknown) =>
        transport.measurePayloadBytes(frame as WebRemoteControlAppPayload)) as any,
      sendFrame: (frame: unknown) => {
        if (ctx.isDisposed()) return false;
        const result = transport.sendPayloadResult(frame as WebRemoteControlAppPayload);
        if (result.kind === "oversize") {
          // mirror: oversize is a real protocol violation — degrade terminally
          throw new Error("remote.rpcFrame.envelopeTooLarge");
        }
        return result.kind === "sent";
      },
    });
    relayProtocol.onDegraded((fault) => {
      if (ctx.getActive() !== relayProtocol) return;
      ctx.append(`bridge degraded: ${fault.reasonCode}`);
      ctx.setRegistration(null);
      ctx.scheduleBridgeRecovery(`degraded:${fault.reasonCode}`);
    });

    let services: any;
    try {
      services = await connectWebRemoteControlWorkspaceBridgeServices({
        relayProtocol: relayProtocol as any,
        windowProjectDirectory:
          bridge.kind === "remote" &&
          (bridge as any).capabilities?.windowProjectDirectory === true,
        activateTransport: () => {
          ctx.setPending(relayProtocol);
          return () => {
            if (ctx.getPending() === relayProtocol) ctx.setPending(null);
          };
        },
        isCurrent,
        signal: bridgeAbort.signal,
      });
    } catch (error: any) {
      ctx.append("bridge services failed: " + String(error?.message ?? error));
      return;
    }
    if (!isCurrent()) {
      relayProtocol.dispose();
      ctx.append("bridge superseded after services");
      return;
    }

    const registration = registerWebRemoteControlWorkspaceBridgeServices({
      bridge: bridge as any,
      services: services as any,
    });

    // swap active (mirror L1525-1533): dispose previous AFTER the new one is live
    const previousProto = ctx.getActive();
    const previousRegistration = ctx.getRegistration();
    ctx.setActive(relayProtocol);
    ctx.setRegistration(registration);
    ctx.setPending(null);
    ctx.getTaskView()?.setBridge(bridge);
    previousProto?.dispose();
    previousRegistration?.dispose();

    await ctx.onBridgeActive(bridge, services);
  };
}
