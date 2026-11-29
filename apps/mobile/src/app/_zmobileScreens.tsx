// Fork-side (@zcode/mobile): presentation components for the production screen
// (pair / task home / chat). Props-driven and dumb — the orchestrator lives in
// prod.tsx. Not an expo-router route (underscore prefix).
import { useEffect, useRef } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { ScrollViewInstance } from "react-native";
import { Link } from "expo-router";
import type {
  ApprovalCard,
  ChatRow,
  DeviceRow,
  ElicitationCard,
  TaskListItem,
} from "./_zmobileTypes";
import { zmobileStyles as styles } from "./_zmobileStyles";

export function PairScreen(props: {
  jwtBlob: string;
  onJwtChange: (v: string) => void;
  restBase: string;
  onRestBaseChange: (v: string) => void;
  onLoadDevices: () => void;
  devices: DeviceRow[];
  onPair: (device: DeviceRow) => void;
  pairedWith: string | null;
  log: string[];
}) {
  return (
    <>
      <TextInput
        style={styles.input}
        value={props.jwtBlob}
        onChangeText={props.onJwtChange}
        placeholder="account JWT (Bearer token)"
        placeholderTextColor="#5f6368"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
      />
      <TextInput
        style={styles.input}
        value={props.restBase}
        onChangeText={props.onRestBaseChange}
        placeholder="https://zcode.z.ai"
        placeholderTextColor="#5f6368"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable style={styles.button} onPress={props.onLoadDevices}>
        <Text style={styles.buttonText}>Load devices</Text>
      </Pressable>
      <View style={styles.deviceBox}>
        {props.devices.map((device) => (
          <Pressable key={device.device_sid} style={styles.deviceRow} onPress={() => props.onPair(device)}>
            <Text style={styles.deviceName}>
              {device.meta?.name || device.device_mid}{" "}
              <Text style={device.online ? styles.online : styles.offline}>
                {device.online ? "● online" : "○ offline"}
              </Text>
            </Text>
            <Text style={styles.deviceSid}>{device.device_sid}</Text>
          </Pressable>
        ))}
      </View>
      {props.pairedWith ? (
        <View style={styles.pairedBanner}>
          <Text style={styles.pairedText}>● PAIRED — bootstrapping session…</Text>
        </View>
      ) : null}
      <ScrollView style={styles.logBox}>
        {props.log.map((line, index) => (
          <Text key={`${index}-${line.slice(0, 12)}`} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </ScrollView>
      <Link href="/" asChild>
        <Pressable style={styles.linkButton}>
          <Text style={styles.linkText}>← Phase 0d tunnel harness</Text>
        </Pressable>
      </Link>
    </>
  );
}

export function HomeScreen(props: {
  workspaces: Array<{
    key: string;
    label: string;
    path: string;
    bridgeable: boolean;
    isActive: boolean;
    stateLabel: string;
    stateOnline: boolean;
  }>;
  activeTaskId?: string;
  onOpen: (workspaceKey: string, taskId?: string) => void;
}) {
  return (
    <>
      <View style={styles.pairedBanner}>
        <Text style={styles.pairedText}>● Connected — pick a workspace</Text>
      </View>
      {props.workspaces.map((workspace) => (
        <Pressable
          key={workspace.key}
          style={styles.deviceRow}
          onPress={() => {
            if (workspace.bridgeable) {
              props.onOpen(workspace.key, workspace.isActive ? props.activeTaskId : undefined);
            }
          }}
        >
          <Text style={styles.deviceName}>
            {workspace.label} {workspace.isActive ? "· active" : ""}{" "}
            <Text style={workspace.stateOnline ? styles.online : styles.offline}>
              {workspace.stateLabel}
            </Text>
          </Text>
          <Text style={styles.deviceSid}>
            {workspace.bridgeable ? workspace.path : "not bridgeable (disconnected remote)"}
          </Text>
        </Pressable>
      ))}
    </>
  );
}

export function ChatScreen(props: {
  label: string;
  agentRunning: boolean;
  rows: ChatRow[];
  approvals: ApprovalCard[];
  elicitations: ElicitationCard[];
  tasks: TaskListItem[];
  currentTaskId: string | null;
  input: string;
  onInputChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  onBack: () => void;
  onOpenTask: (taskId: string) => void;
  onRespondPermission: (card: ApprovalCard, optionId: string) => void;
  onRespondElicitation: (card: ElicitationCard, action: "accept" | "decline" | "cancel", optionValue?: string) => void;
}) {
  const transcriptRef = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    transcriptRef.current?.scrollToEnd({ animated: false });
  }, [props.rows.length, props.approvals.length]);

  return (
    <>
      <View style={styles.chatHeader}>
        <Pressable style={styles.backButton} onPress={props.onBack}>
          <Text style={styles.backText}>←</Text>
        </Pressable>
        <Text style={styles.chatTitle} numberOfLines={1}>
          {props.label}
          {props.agentRunning ? "  · running" : ""}
        </Text>
      </View>

      {props.elicitations.map((card) => (
        <View key={card.requestId} style={styles.card}>
          <Text style={styles.cardTitle}>Question</Text>
          <Text style={styles.cardBody}>{card.message}</Text>
          <View style={styles.cardOptions}>
            {card.options.map((option) => (
              <Pressable
                key={option.value}
                style={styles.cardButton}
                onPress={() => props.onRespondElicitation(card, "accept", option.value)}
              >
                <Text style={styles.cardButtonText}>{option.label}</Text>
              </Pressable>
            ))}
            <Pressable
              style={[styles.cardButton, styles.cardButtonDeny]}
              onPress={() => props.onRespondElicitation(card, "decline")}
            >
              <Text style={styles.cardButtonText}>Decline</Text>
            </Pressable>
          </View>
        </View>
      ))}

      {props.approvals.map((card) => (
        <View key={card.requestId} style={styles.card}>
          <Text style={styles.cardTitle}>⚠ {card.title}</Text>
          <Text style={styles.cardBody}>{card.description}</Text>
          <View style={styles.cardOptions}>
            {card.options.map((option) => (
              <Pressable
                key={option.optionId}
                style={[styles.cardButton, option.kind.includes("deny") ? styles.cardButtonDeny : null]}
                onPress={() => props.onRespondPermission(card, option.optionId)}
              >
                <Text style={styles.cardButtonText}>{option.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ))}

      <ScrollView ref={transcriptRef} style={styles.transcript}>
        {props.rows.map((r) => (
          <View key={r.key} style={[styles.bubbleRow, r.kind === "user" ? styles.bubbleRowUser : null]}>
            <Text
              style={[
                styles.bubble,
                r.kind === "user" ? styles.bubbleUser : null,
                r.kind === "tool" ? styles.bubbleTool : null,
                r.kind === "info" ? styles.bubbleInfo : null,
                r.kind === "warn" ? styles.bubbleWarn : null,
                r.kind === "error" ? styles.bubbleError : null,
              ]}
            >
              {r.text}
              {r.running && r.kind === "assistant" ? " ▌" : ""}
            </Text>
          </View>
        ))}
        {props.rows.length === 0 ? (
          <Text style={styles.bubbleInfo}>Loading conversation…</Text>
        ) : null}
      </ScrollView>

      {props.tasks.length > 0 ? (
        <ScrollView style={styles.taskListBox}>
          {props.tasks.slice(0, 12).map((task) => (
            <Pressable key={task.taskId} style={styles.taskRow} onPress={() => props.onOpenTask(task.taskId)}>
              <Text
                style={[styles.taskRowText, task.taskId === props.currentTaskId ? styles.taskRowActive : null]}
                numberOfLines={1}
              >
                {task.status === "running" ? "▶ " : ""}
                {task.title}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={styles.composer}>
        <TextInput
          style={styles.composerInput}
          value={props.input}
          onChangeText={props.onInputChange}
          placeholder={props.currentTaskId ? "Message the agent…" : "pick a task first"}
          placeholderTextColor="#5f6368"
          editable={Boolean(props.currentTaskId)}
          multiline
        />
        {props.agentRunning ? (
          <Pressable style={styles.stopButton} onPress={props.onStop}>
            <Text style={styles.buttonText}>■</Text>
          </Pressable>
        ) : null}
        <Pressable
          style={[styles.sendButton, !props.currentTaskId ? styles.sendDisabled : null]}
          onPress={props.onSend}
          disabled={!props.currentTaskId}
        >
          <Text style={styles.buttonText}>↑</Text>
        </Pressable>
      </View>
    </>
  );
}
