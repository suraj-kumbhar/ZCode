// Fork-side (@zcode/mobile): shared types + small helpers for the production screen.
// Kept outside prod.tsx to respect the module's per-file line budget; this is not an
// expo-router route (underscore prefix).
import type { ZCodeStreamEvent } from "@zcode/shared";

export type DeviceRow = {
  device_sid: string;
  device_mid: string;
  online: boolean;
  meta: Record<string, string>;
};

export type ChatRow = {
  key: string;
  kind: "user" | "assistant" | "tool" | "info" | "warn" | "error";
  text: string;
  toolId?: string;
  running?: boolean;
};

export type ApprovalCard = {
  requestId: string;
  title: string;
  description: string;
  options: Array<{
    optionId: string;
    name: string;
    kind: string;
    // authoritative ZCodePermissionResponse object from the request event
    response: unknown;
  }>;
};

export type ElicitationCard = {
  requestId: string;
  message: string;
  options: Array<{ value: string; label: string }>;
};

export type TaskListItem = { taskId: string; title: string; status?: string };

// Structural slice of the workspace task service we consume. The real accessor comes
// from connectViaProtocol via @zcode/client; the mobile package does not depend on
// @zcode/services directly, so we type the surface we call.
export type TaskServiceLike = {
  listTasks(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<TaskMetaLike[]>;
  getTaskSnapshot(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    messageLimit?: number;
    toolLimit?: number;
  }): Promise<any>;
  respondPermission(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    requestId: string;
    optionId: string;
    response: unknown;
  }): Promise<boolean>;
  respondElicitation(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    requestId: string;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, unknown>;
  }): Promise<boolean>;
  sendPrompt(params: Record<string, unknown>): Promise<unknown>;
  stopGeneration(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
  }): Promise<void>;
  onDynamicTaskEvent(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    clientId?: string;
    deliveryKind?: string;
  }): (listener: (event: ZCodeStreamEvent) => void) => { dispose(): void };
};

type TaskMetaLike = { taskId: string; title: string; status?: string; updatedAt?: number };

export async function callApi(base: string, jwt: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${jwt}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}

// Extract a clean three-segment JWT out of any pasted junk (newlines, arrows, JSON
// wrappers, "Bearer " prefixes): base64url segments joined by dots.
export function extractJwt(raw: string): string | null {
  const match = raw.match(/[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/);
  return match ? match[0] : null;
}

export function makeId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

let rowSeq = 0;
export function row(kind: ChatRow["kind"], text: string, extra?: Partial<ChatRow>): ChatRow {
  return { key: `r${++rowSeq}`, kind, text, ...extra };
}
