// Fork-side (@zcode/mobile): ZCodeStreamEvent → chat transcript reducer for the
// production screen. Pure logic, no React — keeps prod.tsx under the module's
// per-file line budget. Not an expo-router route (underscore prefix).
import type { ZCodeStreamEvent } from "@zcode/shared";
import { row, type ApprovalCard, type ChatRow, type ElicitationCard } from "./_zmobileTypes";

export interface StreamEventSink {
  addRow(r: ChatRow): void;
  appendAssistantDelta(text: string): void;
  upsertToolRow(toolId: string, text: string, running: boolean): void;
  addApproval(card: ApprovalCard): void;
  removeApproval(requestId: string): void;
  addElicitation(card: ElicitationCard): void;
  removeElicitation(requestId: string): void;
  setRunning(running: boolean): void;
  refetchSnapshotSoon(): void;
  // optimistic user-echo dedupe: the replayable mirror re-delivers our own send
  isOwnEcho(content: string): boolean;
  clearOwnEcho(): void;
}

export function reduceStreamEvent(event: ZCodeStreamEvent, sink: StreamEventSink): void {
  const e = event as any;
  switch (e.type as string) {
    case "task_run_started": {
      sink.setRunning(true);
      return;
    }
    case "agent_message_chunk": {
      if (e.parentToolUseId != null) return; // subagent chatter stays out of v1
      sink.appendAssistantDelta(e.content ?? "");
      return;
    }
    case "tool_call": {
      sink.upsertToolRow(e.toolId, `▸ ${e.title ?? e.toolName ?? "tool"}`, true);
      return;
    }
    case "tool_call_update": {
      const glyph =
        e.status === "completed"
          ? "✓"
          : e.status === "failed"
            ? "✗"
            : e.status === "denied"
              ? "⊘"
              : "▸";
      sink.upsertToolRow(
        e.toolId,
        `${glyph} ${e.title ?? e.toolName ?? "tool"}${
          e.status && e.status !== "completed" ? ` (${e.status})` : ""
        }`,
        e.status === "pending" || e.status === "in_progress",
      );
      return;
    }
    case "permission_request": {
      sink.addApproval({
        requestId: e.requestId,
        title: e.title ?? e.kind ?? "Permission",
        description: e.description ?? "",
        options: (e.options ?? []).map((o: any) => ({
          optionId: o.optionId,
          name: o.name,
          kind: o.kind,
          response: o.response,
        })),
      });
      return;
    }
    case "permission_response": {
      sink.removeApproval(e.requestId);
      return;
    }
    case "elicitation_request": {
      sink.addElicitation({
        requestId: e.requestId,
        message: e.message ?? "",
        options: (e.options ?? []).map((o: any) => ({ value: o.value, label: o.label })),
      });
      return;
    }
    case "elicitation_response": {
      sink.removeElicitation(e.requestId);
      return;
    }
    case "task_complete": {
      sink.setRunning(false);
      sink.addRow(row("info", `turn complete (${e.stopReason ?? "done"})`));
      return;
    }
    case "task_error": {
      sink.setRunning(false);
      sink.addRow(row("error", `agent error: ${e.error ?? "unknown"}`));
      return;
    }
    case "task_warning": {
      sink.addRow(row("warn", e.warning ?? "warning"));
      return;
    }
    case "task_snapshot_updated": {
      sink.refetchSnapshotSoon();
      return;
    }
    case "task_stream_mirror_batch": {
      // mobile replayable path: ordered ops; user-message boundaries live here
      for (const op of e.ops ?? []) {
        if (op.kind === "user_message") {
          if (sink.isOwnEcho(op.content ?? "")) {
            sink.clearOwnEcho();
            continue;
          }
          sink.addRow(row("user", op.content ?? ""));
        } else if (op.kind === "stream_event" && op.event) {
          reduceStreamEvent(op.event, sink);
        }
      }
      return;
    }
    default:
      return;
  }
}
