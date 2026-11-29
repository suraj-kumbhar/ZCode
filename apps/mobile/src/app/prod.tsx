import { useEffect, useRef, useState } from "react";
import { AppState, ScrollView, Text } from "react-native";
import { StatusBar } from "expo-status-bar";
import type {
  WebRemoteControlExternalWorkspaceBridge,
  WebRemoteControlFailure,
  WebRemoteControlWindowBootstrapResult,
  WebRemoteControlWorkspaceListResult,
  WebRemoteControlWorkspaceTarget,
} from "@zcode/shared";
import {
  isWebRemoteControlBridgeableWorkspaceTarget,
  resolveWebRemoteControlWorkspaceKey,
} from "@zcode/shared";
import { WebRemoteControlTerminalTransport } from "#src/web-remote-control/adapters/webRemoteControlTransport.js";
import { createWebRemoteControlAppPayloadRequester } from "#src/web-remote-control/adapters/payloadRequester.js";
import { createWebRemoteControlTaskViewPublisher } from "#src/web-remote-control/app/webRemoteControlTaskView.js";
import {
  getWebRemoteControlBridgeRecoveryRetryDelay,
  resolveWebRemoteControlRecoveryTarget,
} from "#src/web-remote-control/app/webRemoteControlBridgeRecovery.js";
import {
  replayWebRemoteControlWorkspaceBridgeFrames,
  type WebRemoteControlWorkspaceBridgeServiceRegistration,
} from "#src/web-remote-control/app/webRemoteControlWorkspaceBridgeSession.js";
import {
  callApi,
  extractJwt,
  makeId,
  row,
  type ApprovalCard,
  type ChatRow,
  type DeviceRow,
  type ElicitationCard,
  type TaskListItem,
  type TaskServiceLike,
} from "./_zmobileTypes";
import { reduceStreamEvent, type StreamEventSink } from "./_zmobileEvents";
import { createPayloadHandler } from "./_zmobilePayload";
import { createBridgeOpener } from "./_zmobileBridge";
import { ChatScreen, HomeScreen, PairScreen } from "./_zmobileScreens";
import { zmobileStyles as styles } from "./_zmobileStyles";

// Fork-side (@zcode/mobile): Phase 1 step 2 — the RN mirror of the production web
// client's post-pairing orchestrator (packages/web/src/main.tsx,
// bootstrapExternalRelayWebRemoteControl): pair → bootstrap (epoch + workspaces) →
// push listeners → task-view answers → bridge-open → acknowledged adapter → services
// → chat stream + permission approval cards + stop. React state + sequence stay here;
// payload routing (_zmobilePayload), bridge mechanics (_zmobileBridge), stream
// decoding (_zmobileEvents) and presentation (_zmobileScreens/_zmobileStyles) are
// split out per the module's per-file line budget. RN ports: AppState for document
// visibility, no version-guard notice UI, optimistic user-echo dedupe.

export default function ProductionPairing() {
  const [jwtBlob, setJwtBlob] = useState("");
  const [restBase, setRestBase] = useState("https://zcode.z.ai");
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [pairedWith, setPairedWith] = useState<string | null>(null);
  const [view, setView] = useState<"pair" | "home" | "chat">("pair");
  const [workspaces, setWorkspaces] = useState<WebRemoteControlWorkspaceTarget[]>([]);
  const [activeWorkspaceKey, setActiveWorkspaceKey] = useState<string | undefined>(undefined);
  const [activeTaskId, setActiveTaskId] = useState<string | undefined>(undefined);
  const [bridgeLabel, setBridgeLabel] = useState<string | null>(null);
  const [rows, setRows] = useState<ChatRow[]>([]);
  const [approvals, setApprovals] = useState<ApprovalCard[]>([]);
  const [elicitations, setElicitations] = useState<ElicitationCard[]>([]);
  const [tasks, setTasks] = useState<TaskListItem[]>([]);
  const [currentTaskId, setCurrentTaskId] = useState<string | null>(null);
  const [agentRunning, setAgentRunning] = useState(false);
  const [input, setInput] = useState("");

  const transportRef = useRef<WebRemoteControlTerminalTransport | null>(null);
  const requesterRef = useRef<ReturnType<typeof createWebRemoteControlAppPayloadRequester> | null>(
    null,
  );
  const taskViewRef = useRef<ReturnType<typeof createWebRemoteControlTaskViewPublisher> | null>(
    null,
  );
  const activeProtoRef = useRef<ReturnType<
    typeof import("@zcode/client").createAcknowledgedWebRemoteControlRelayProtocol
  > | null>(null);
  const pendingProtoRef = useRef<ReturnType<
    typeof import("@zcode/client").createAcknowledgedWebRemoteControlRelayProtocol
  > | null>(null);
  const registrationRef = useRef<WebRemoteControlWorkspaceBridgeServiceRegistration | null>(null);
  const streamSubRef = useRef<{ dispose: () => void } | null>(null);
  const bridgeAbortRef = useRef<AbortController | null>(null);
  const nextBridgeGenRef = useRef(0);
  const terminalClientSessionIdRef = useRef<string>(makeId("terminal-page"));
  const transportStateRef = useRef<string>("idle");
  const bootstrappingRef = useRef(false);
  const bootstrapAttemptRef = useRef(0);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const disposedRef = useRef(false);
  const workingJwtRef = useRef<string | null>(null);
  const lastLocalSentRef = useRef<string | null>(null);
  const currentWorkspaceKeyRef = useRef<string | undefined>(undefined);
  const currentTaskIdRef = useRef<string | undefined>(undefined);
  const bridgeRef = useRef<WebRemoteControlExternalWorkspaceBridge | null>(null);
  const taskServiceRef = useRef<TaskServiceLike | null>(null);
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const append = (line: string) => setLog((prev) => [...prev.slice(-140), line]);
  const addRow = (r: ChatRow) => setRows((prev) => [...prev.slice(-300), r]);

  // ---- stream sink (stable callbacks consumed by reduceStreamEvent) --------

  const appendAssistantDelta = (text: string) => {
    setRows((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.kind === "assistant" && last.running) {
        return [...prev.slice(0, -1), { ...last, text: last.text + text }];
      }
      return [...prev.slice(-300), row("assistant", text, { running: true })];
    });
  };

  const upsertToolRow = (toolId: string, text: string, running: boolean) => {
    setRows((prev) => {
      const index = prev.findIndex((r) => r.kind === "tool" && r.toolId === toolId);
      const nextRow = row("tool", text, { toolId, running });
      if (index >= 0) {
        const next = prev.slice();
        next[index] = nextRow;
        return next;
      }
      return [...prev.slice(-300), nextRow];
    });
  };

  const sink: StreamEventSink = {
    addRow,
    appendAssistantDelta,
    upsertToolRow,
    addApproval: (card) =>
      setApprovals((prev) =>
        prev.some((c) => c.requestId === card.requestId) ? prev : [...prev, card],
      ),
    removeApproval: (requestId) =>
      setApprovals((prev) => prev.filter((c) => c.requestId !== requestId)),
    addElicitation: (card) =>
      setElicitations((prev) =>
        prev.some((c) => c.requestId === card.requestId) ? prev : [...prev, card],
      ),
    removeElicitation: (requestId) =>
      setElicitations((prev) => prev.filter((c) => c.requestId !== requestId)),
    setRunning: setAgentRunning,
    refetchSnapshotSoon: () => {
      if (snapshotTimerRef.current) return;
      snapshotTimerRef.current = setTimeout(() => {
        snapshotTimerRef.current = undefined;
        const bridge = bridgeRef.current;
        const taskService = taskServiceRef.current;
        const taskId = currentTaskIdRef.current;
        if (bridge && taskService && taskId) void loadSnapshot(bridge, taskService, taskId);
      }, 800);
    },
    isOwnEcho: (content) => lastLocalSentRef.current === content,
    clearOwnEcho: () => {
      lastLocalSentRef.current = null;
    },
  };

  const handleStreamEvent = (event: Parameters<typeof reduceStreamEvent>[0]) => {
    reduceStreamEvent(event, sink);
  };

  // ---- dispose helpers ----------------------------------------------------

  const disposeStream = () => {
    streamSubRef.current?.dispose();
    streamSubRef.current = null;
  };

  const disposeBridgeObjects = () => {
    disposeStream();
    registrationRef.current?.dispose();
    registrationRef.current = null;
    bridgeAbortRef.current?.abort();
    bridgeAbortRef.current = null;
    activeProtoRef.current?.dispose();
    activeProtoRef.current = null;
    pendingProtoRef.current?.dispose();
    pendingProtoRef.current = null;
    bridgeRef.current = null;
    taskServiceRef.current = null;
    currentWorkspaceKeyRef.current = undefined;
    currentTaskIdRef.current = undefined;
    bootstrapAttemptRef.current = 0;
  };

  const disposeAll = () => {
    disposedRef.current = true;
    if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
    disposeBridgeObjects();
    transportRef.current?.dispose();
    transportRef.current = null;
    taskViewRef.current = null;
    requesterRef.current = null;
    setPairedWith(null);
    setBridgeLabel(null);
    setWorkspaces([]);
    setRows([]);
    setApprovals([]);
    setElicitations([]);
    setTasks([]);
    setCurrentTaskId(null);
    setAgentRunning(false);
    setView("pair");
    disposedRef.current = false;
  };

  // ---- payload routing + workspace push (mirrors main.tsx onPayload) -------

  const applyWorkspaceList = (result: WebRemoteControlWorkspaceListResult) => {
    // mirror normalizeWorkspaceListResult: fill active from current bridge state
    const normalized = {
      ...result,
      activeWorkspaceKey: result.activeWorkspaceKey ?? currentWorkspaceKeyRef.current,
      activeTaskId: result.activeTaskId ?? currentTaskIdRef.current,
    };
    setWorkspaces(normalized.workspaces);
    setActiveWorkspaceKey(normalized.activeWorkspaceKey);
    setActiveTaskId(normalized.activeTaskId);
  };

  const scheduleBridgeRecovery = (reason: string) => {
    if (disposedRef.current || recoveryTimerRef.current) return;
    const delay = getWebRemoteControlBridgeRecoveryRetryDelay(bootstrapAttemptRef.current);
    if (delay === null) {
      append("recovery: retry budget exhausted — tap the workspace to reopen");
      return;
    }
    bootstrapAttemptRef.current += 1;
    append(`recovery: ${reason} — retrying in ${delay}ms`);
    recoveryTimerRef.current = setTimeout(() => {
      recoveryTimerRef.current = undefined;
      void runBootstrapFlow(`bridge-rebuild-retry:${reason}`);
    }, delay);
  };

  const payloadHandler = createPayloadHandler({
    isDisposed: () => disposedRef.current,
    getPending: () => pendingProtoRef.current,
    getActive: () => activeProtoRef.current,
    getRequester: () => requesterRef.current,
    getTaskView: () => taskViewRef.current,
    applyWorkspaceList,
    scheduleBridgeRecovery,
    append,
  });

  // ---- bridge open (mechanics in _zmobileBridge, React state here) ---------

  const onBridgeActive = async (
    bridge: WebRemoteControlExternalWorkspaceBridge,
    services: any,
    taskId?: string,
  ) => {
    currentWorkspaceKeyRef.current = bridge.workspaceKey;
    currentTaskIdRef.current = (bridge as any).initialTaskId;
    bootstrapAttemptRef.current = 0;
    // mirror updateMobileViewState (L1380 region)
    transportRef.current?.sendPayload({
      zcode_type: "mobile-view-state-update",
      viewState: {
        activeWorkspaceKey: bridge.workspaceKey,
        activeTaskId: (bridge as any).initialTaskId,
        updatedAt: Date.now(),
      },
    } as any);
    bridgeRef.current = bridge;
    taskServiceRef.current = services.zcodeTaskService as TaskServiceLike;
    setBridgeLabel(bridge.workspacePath.split("/").pop() || bridge.workspaceKey);
    setView("chat");
    append("bridge ready — chat live");
    await enterChat(bridge, services, (taskId ?? (bridge as any).initialTaskId) ?? undefined);
  };

  const openWorkspaceBridge = createBridgeOpener({
    isDisposed: () => disposedRef.current,
    getTransport: () => transportRef.current,
    getRequester: () => requesterRef.current,
    getPending: () => pendingProtoRef.current,
    getActive: () => activeProtoRef.current,
    setActive: (protocol) => {
      activeProtoRef.current = protocol;
    },
    setPending: (protocol) => {
      pendingProtoRef.current = protocol;
    },
    getRegistration: () => registrationRef.current,
    setRegistration: (registration) => {
      registrationRef.current = registration;
    },
    getTaskView: () => taskViewRef.current,
    abortPendingBridge: () => bridgeAbortRef.current?.abort(),
    setBridgeAbort: (abort) => {
      bridgeAbortRef.current = abort;
    },
    nextBridgeGeneration: () => ++nextBridgeGenRef.current,
    getActiveGeneration: () => nextBridgeGenRef.current,
    getTerminalClientSessionId: () => terminalClientSessionIdRef.current,
    onBridgeActive: (bridge, services) => onBridgeActive(bridge, services),
    scheduleBridgeRecovery,
    append,
  });

  const enterChat = async (
    bridge: WebRemoteControlExternalWorkspaceBridge,
    services: any,
    taskId?: string,
  ) => {
    const taskService = services.zcodeTaskService as TaskServiceLike;
    // workspace task list (titles) — cheap, best-effort
    try {
      const metas = await taskService.listTasks({
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
      });
      setTasks(
        metas.slice(0, 40).map((m) => ({ taskId: m.taskId, title: m.title, status: m.status })),
      );
    } catch {
      append("task list unavailable (non-fatal)");
    }
    if (taskId) {
      setCurrentTaskId(taskId);
      currentTaskIdRef.current = taskId;
      subscribeTask(bridge, taskService, taskId);
      await loadSnapshot(bridge, taskService, taskId);
    } else {
      setCurrentTaskId(null);
      currentTaskIdRef.current = undefined;
      disposeStream();
      setRows([
        row("info", "No active task on the desktop — pick one below or send a message from the desktop."),
      ]);
    }
  };

  const subscribeTask = (
    bridge: WebRemoteControlExternalWorkspaceBridge,
    taskService: TaskServiceLike,
    taskId: string,
  ) => {
    disposeStream();
    const disposable = taskService.onDynamicTaskEvent({
      workspacePath: bridge.workspacePath,
      workspaceIdentity: (bridge as any).workspaceIdentity,
      taskId,
      clientId: terminalClientSessionIdRef.current,
      deliveryKind: "replayable",
    })(handleStreamEvent);
    streamSubRef.current = disposable;
  };

  const loadSnapshot = async (
    bridge: WebRemoteControlExternalWorkspaceBridge,
    taskService: TaskServiceLike,
    taskId: string,
  ) => {
    try {
      const snapshot = await taskService.getTaskSnapshot({
        taskId,
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
        messageLimit: 30,
        toolLimit: 40,
      });
      if (!snapshot) {
        setRows([row("info", "Task has no persisted messages yet — say hello.")]);
        return;
      }
      const next: ChatRow[] = [];
      for (const message of snapshot.messages) {
        next.push(row(message.role === "user" ? "user" : "assistant", message.content || "…"));
        for (const tool of message.tools ?? []) {
          next.push(
            row(
              "tool",
              `${tool.status === "failed" ? "✗" : tool.status === "denied" ? "⊘" : "✓"} ${
                tool.title ?? tool.toolName ?? "tool"
              }`,
            ),
          );
        }
      }
      setAgentRunning(snapshot.meta?.status === "running");
      setRows(next);
    } catch (error: any) {
      addRow(row("warn", "snapshot failed: " + String(error?.message ?? error)));
    }
  };

  // ---- bootstrap flow (mirror of bootstrapPairedSession) -------------------

  const runBootstrapFlow = async (reason = "paired") => {
    const transport = transportRef.current;
    const requester = requesterRef.current;
    if (!transport || !requester || disposedRef.current) return;
    if (bootstrappingRef.current) return;
    // healthy bridge + fresh pairing → nothing to do (mirror L1228-1230)
    if (activeProtoRef.current && !activeProtoRef.current.isDegraded() && reason === "paired") {
      return;
    }
    bootstrappingRef.current = true;
    try {
      if (activeProtoRef.current?.isDegraded()) {
        disposeBridgeObjects();
        setView("home");
      }
      append(`bootstrap (${reason})`);
      const bootId = makeId("bootstrap");
      const response = await requester.requestAppPayload<any>(
        {
          zcode_type: "bootstrap-request",
          requestId: bootId,
          terminalClientSessionId: terminalClientSessionIdRef.current,
        } as any,
        ((p: any) => p.zcode_type === "bootstrap-response" && p.requestId === bootId) as any,
        { timeoutMs: 15_000 },
      );
      const result = response.result as WebRemoteControlWindowBootstrapResult;
      taskViewRef.current?.seed(result.mobileTaskViewEpoch);
      applyWorkspaceList({
        workspaces: result.workspaces,
        activeWorkspaceKey: result.mobileViewState?.activeWorkspaceKey,
        activeTaskId: result.mobileViewState?.activeTaskId,
      });
      append(
        `bootstrap OK — ${result.workspaces.length} workspace(s)${
          result.desktopAppVersion ? ` · desktop ${result.desktopAppVersion}` : ""
        }`,
      );
      // mirror resolveWebRemoteControlRecoveryTarget: keep current view on recovery
      const selection = resolveWebRemoteControlRecoveryTarget(result, {
        ...(currentWorkspaceKeyRef.current
          ? { preferredWorkspaceKey: currentWorkspaceKeyRef.current }
          : {}),
        ...(currentTaskIdRef.current ? { preferredTaskId: currentTaskIdRef.current } : {}),
      });
      bootstrapAttemptRef.current = 0;
      if (selection?.canBridge) {
        await openWorkspaceBridge(selection.workspaceKey, selection.taskId);
      } else {
        setView("home");
        append(
          selection ? "workspace exists but cannot bridge yet" : "no workspaces on the desktop",
        );
      }
    } catch (error: any) {
      const reasonCode = error?.reason ?? "unexpected-error";
      append("bootstrap failed: " + JSON.stringify(reasonCode));
      scheduleBridgeRecovery(`bootstrap:${reasonCode}`);
    } finally {
      bootstrappingRef.current = false;
    }
  };

  // ---- pairing (transport construction) ------------------------------------

  const pair = async (device: DeviceRow) => {
    const base = restBase.trim().replace(/\/+$/, "");
    const wsBase = base.replace(/^http/, "ws");
    const sid = device.device_sid;
    const jwt = workingJwtRef.current;
    if (!jwt) {
      append("!! no working token yet — Load devices first");
      return;
    }
    if (transportRef.current) {
      disposeBridgeObjects();
      transportRef.current.dispose();
      transportRef.current = null;
    }
    setPairedWith(null);
    setView("pair");
    terminalClientSessionIdRef.current = makeId("terminal-page");
    append(`pairing with ${sid} (${device.meta?.name ?? device.meta?.platform ?? "desktop"})`);
    try {
      const transport = new WebRemoteControlTerminalTransport({
        relayWsUrl: `${wsBase}/api/v1/remote/ws2`,
        deviceSid: sid,
        getToken: async () => {
          const { status, json } = await callApi(base, jwt, "/api/v1/remote/token", {
            role: "terminal",
          });
          if (status !== 200) {
            throw new Error(`token endpoint status ${status}`);
          }
          return json.data.token as string;
        },
        WebSocketCtor: WebSocket as unknown as typeof globalThis.WebSocket,
        appVersion: "zmobile-phase1",
        onRawTransportPayload: (payload) =>
          pendingProtoRef.current?.acceptPayload(payload) ||
          activeProtoRef.current?.acceptPayload(payload) ||
          false,
        onRawTransportFault: (reasonCode) => {
          pendingProtoRef.current?.markDegraded(reasonCode);
          activeProtoRef.current?.markDegraded(reasonCode);
        },
        onPayload: payloadHandler,
        onStateChange: (state) => {
          const previous = transportStateRef.current;
          transportStateRef.current = state;
          append("state: " + state);
          taskViewRef.current?.transportStateChanged(state as any, previous as any);
          if (state === "paired") {
            setPairedWith(sid);
            void runBootstrapFlow("paired");
          } else if (state === "kicked" || state === "error") {
            disposeAll();
            append("session ended — pair again");
          }
        },
        onSendReady: () => {
          taskViewRef.current?.flush();
          replayWebRemoteControlWorkspaceBridgeFrames({
            activeRelayProtocol: (activeProtoRef.current ?? undefined) as any,
            pendingRelayProtocol: (pendingProtoRef.current ?? undefined) as any,
          });
        },
        onFailure: (failure: WebRemoteControlFailure) =>
          append("failure: " + JSON.stringify(failure)),
        onError: (error) => append("error: " + error.message),
        reloadPage: () => {},
      });
      transportRef.current = transport;
      requesterRef.current = createWebRemoteControlAppPayloadRequester({
        sendPayload: (payload) => transport.sendPayload(payload),
      });
      taskViewRef.current = createWebRemoteControlTaskViewPublisher((payload) =>
        transport.sendPayload(payload as any),
      );
      transport.start();
    } catch (error) {
      append("ERROR: " + String(error));
    }
  };

  const loadDevices = async () => {
    const base = restBase.trim().replace(/\/+$/, "");
    const token = extractJwt(jwtBlob) ?? "";
    if (!token) {
      append("!! no valid JWT (three eyJ-segments) found in the paste — re-copy it");
      return;
    }
    workingJwtRef.current = token;
    append("token length: " + token.length + " (cleaned)");
    append("GET " + base + "/api/v1/remote/device");
    try {
      const { status, text, json } = await callApi(base, token, "/api/v1/remote/device");
      append("status: " + status + " body: " + (text.slice(0, 160) || "(empty)"));
      if (status !== 200) {
        append(
          "!! " +
            (status === 401
              ? "token rejected — re-grab it with the console hook + CLICK a device in the page first"
              : "unexpected status"),
        );
        return;
      }
      const list = (json?.data ?? []) as DeviceRow[];
      setDevices(list);
      append(`devices: ${list.length} (${list.filter((d) => d.online).length} online)`);
    } catch (error) {
      append("NETWORK ERROR: " + String(error));
    }
  };

  // ---- chat actions ---------------------------------------------------------

  const respondPermission = async (card: ApprovalCard, optionId: string) => {
    const bridge = bridgeRef.current;
    const taskService = taskServiceRef.current;
    const taskId = currentTaskIdRef.current;
    if (!bridge || !taskService || !taskId) return;
    const option = card.options.find((o) => o.optionId === optionId);
    if (!option) return;
    setApprovals((prev) => prev.filter((c) => c.requestId !== card.requestId));
    try {
      await taskService.respondPermission({
        taskId,
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
        requestId: card.requestId,
        optionId,
        response: option.response as any,
      });
      append(`permission "${option.name}" sent`);
    } catch (error: any) {
      append("permission respond failed: " + String(error?.message ?? error));
    }
  };

  const respondElicitation = async (
    card: ElicitationCard,
    action: "accept" | "decline" | "cancel",
    optionValue?: string,
  ) => {
    const bridge = bridgeRef.current;
    const taskService = taskServiceRef.current;
    const taskId = currentTaskIdRef.current;
    if (!bridge || !taskService || !taskId) return;
    setElicitations((prev) => prev.filter((c) => c.requestId !== card.requestId));
    // answerDrafts in the request event key answers as "answer_0"/"answer_1"…; mirror
    // that shape best-effort for single-question cards (v1).
    const content =
      action === "accept" && optionValue !== undefined ? { answer_0: [optionValue] } : undefined;
    try {
      await taskService.respondElicitation({
        taskId,
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
        requestId: card.requestId,
        action,
        ...(content ? { content } : {}),
      });
      append(`question ${action}`);
    } catch (error: any) {
      append("elicitation respond failed: " + String(error?.message ?? error));
    }
  };

  const sendCurrentInput = async () => {
    const bridge = bridgeRef.current;
    const taskService = taskServiceRef.current;
    const taskId = currentTaskIdRef.current;
    const content = input.trim();
    if (!content) return;
    if (!bridge || !taskService) {
      append("!! not bridged yet");
      return;
    }
    if (!taskId) {
      append("!! no task open — pick a task below first");
      return;
    }
    setInput("");
    lastLocalSentRef.current = content;
    setAgentRunning(true);
    addRow(row("user", content));
    try {
      // taskId routes to the bridged workspace on the desktop side; the v4 send
      // path does not take workspace echo params.
      await taskService.sendPrompt({
        taskId,
        traceId: makeId("trace") as any,
        content,
        clientId: terminalClientSessionIdRef.current,
      } as any);
    } catch (error: any) {
      addRow(row("warn", "send failed: " + String(error?.message ?? error)));
    }
  };

  const stopGeneration = async () => {
    const bridge = bridgeRef.current;
    const taskService = taskServiceRef.current;
    const taskId = currentTaskIdRef.current;
    if (!bridge || !taskService || !taskId) return;
    try {
      await taskService.stopGeneration({
        taskId,
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
      });
      append("stop requested");
    } catch (error: any) {
      append("stop failed: " + String(error?.message ?? error));
    }
  };

  const openTask = async (taskId: string) => {
    const bridge = bridgeRef.current;
    const taskService = taskServiceRef.current;
    if (!bridge || !taskService) return;
    setCurrentTaskId(taskId);
    currentTaskIdRef.current = taskId;
    setRows([]);
    subscribeTask(bridge, taskService, taskId);
    await loadSnapshot(bridge, taskService, taskId);
  };

  // ---- lifecycle (RN AppState = web document visibility port) ---------------

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const transport = transportRef.current;
      if (!transport) return;
      if (state === "active") {
        if (
          transportStateRef.current === "suspended" ||
          transportStateRef.current === "reconnecting"
        ) {
          transport
            .recoverConnection()
            .then(() => append("recovered after foreground"))
            .catch(() => transport.recoverInBackground());
        }
      }
    });
    return () => sub.remove();
  }, []);

  // report the visible view to the desktop (task view telemetry)
  useEffect(() => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    if (view === "chat" && currentTaskIdRef.current) {
      taskViewRef.current?.update(bridge, {
        workspacePath: bridge.workspacePath,
        workspaceIdentity: (bridge as any).workspaceIdentity,
        taskId: currentTaskIdRef.current,
      });
    } else {
      taskViewRef.current?.suspend();
    }
  }, [view, currentTaskId]);

  // ---- UI -------------------------------------------------------------------

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>ZMobile · Production</Text>

      {view === "pair" ? (
        <PairScreen
          jwtBlob={jwtBlob}
          onJwtChange={setJwtBlob}
          restBase={restBase}
          onRestBaseChange={setRestBase}
          onLoadDevices={() => void loadDevices()}
          devices={devices}
          onPair={(device) => void pair(device)}
          pairedWith={pairedWith}
          log={log}
        />
      ) : null}

      {view === "home" ? (
        <HomeScreen
          workspaces={workspaces.map((workspace) => {
            const key = resolveWebRemoteControlWorkspaceKey(workspace);
            return {
              key,
              label: workspace.label,
              path: workspace.workspacePath,
              bridgeable: isWebRemoteControlBridgeableWorkspaceTarget(workspace),
              isActive: key === activeWorkspaceKey,
              stateLabel: workspace.connectionState ?? workspace.kind,
              stateOnline:
                workspace.connectionState === "connected" || workspace.kind === "local",
            };
          })}
          activeTaskId={activeTaskId}
          onOpen={(workspaceKey, taskId) => void openWorkspaceBridge(workspaceKey, taskId)}
        />
      ) : null}

      {view === "chat" && bridgeLabel ? (
        <ChatScreen
          label={bridgeLabel}
          agentRunning={agentRunning}
          rows={rows}
          approvals={approvals}
          elicitations={elicitations}
          tasks={tasks}
          currentTaskId={currentTaskId}
          input={input}
          onInputChange={setInput}
          onSend={() => void sendCurrentInput()}
          onStop={() => void stopGeneration()}
          onBack={() => {
            setView("home");
            taskViewRef.current?.suspend();
          }}
          onOpenTask={(taskId) => void openTask(taskId)}
          onRespondPermission={(card, optionId) => void respondPermission(card, optionId)}
          onRespondElicitation={(card, action, optionValue) =>
            void respondElicitation(card, action, optionValue)
          }
        />
      ) : null}
    </ScrollView>
  );
}
