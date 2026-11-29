import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { Link } from "expo-router";
import {
  WebRemoteControlTerminalTransport,
} from "#src/web-remote-control/adapters/webRemoteControlTransport.js";
import { createWebRemoteControlAppPayloadRequester } from "#src/web-remote-control/adapters/payloadRequester.js";
import type { WebRemoteControlAppPayload } from "@zcode/shared";

// Phase 1 step 2: pair with the REAL ZCode Desktop through the production relay,
// then bootstrap the session and list workspaces/tasks.

type DeviceRow = {
  device_sid: string;
  device_mid: string;
  online: boolean;
  meta: Record<string, string>;
};

async function callApi(base: string, jwt: string, path: string, body?: unknown) {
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
function extractJwt(raw: string): string | null {
  const match = raw.match(/[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/);
  return match ? match[0] : null;
}

function makeId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

export default function ProductionPairing() {
  const [jwtBlob, setJwtBlob] = useState("");
  const [restBase, setRestBase] = useState("https://zcode.z.ai");
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [pairedWith, setPairedWith] = useState<string | null>(null);
  const [session, setSession] = useState<{ bootstrap: any; workspaces: any } | null>(null);
  const transportRef = useRef<WebRemoteControlTerminalTransport | null>(null);
  const requesterRef = useRef<ReturnType<typeof createWebRemoteControlAppPayloadRequester> | null>(
    null,
  );
  const sessionStartedRef = useRef(false);
  const workingJwtRef = useRef<string | null>(null);

  const append = (line: string) => setLog((prev) => [...prev.slice(-100), line]);

  const handlePayload = (payload: WebRemoteControlAppPayload) => {
    requesterRef.current?.acceptPayload(payload);
    if ((payload as any).zcode_type === "workspace-list-updated") {
      setSession((prev) => (prev ? { ...prev, workspaces: (payload as any).result } : prev));
    }
    const type = (payload as any).zcode_type;
    if (type && type !== "rpc-frame" && type !== "mobile-task-view-update") {
      append("payload: " + type);
    }
  };

  const startSession = async (sid: string) => {
    if (sessionStartedRef.current) return;
    sessionStartedRef.current = true;
    const transport = transportRef.current;
    if (!transport) return;
    const base = restBase.trim().replace(/\/+$/, "");
    const jwt = workingJwtRef.current ?? "";

    const requester = createWebRemoteControlAppPayloadRequester({
      sendPayload: (payload) => transport.sendPayload(payload),
    });
    requesterRef.current = requester;

    const recovery = async <T,>(request: () => Promise<T>): Promise<T> => {
      try {
        return await request();
      } catch (error: any) {
        if (error?.reason === "relay-unavailable") {
          append("relay unavailable — restarting transport");
          transport.start();
          await new Promise((r) => setTimeout(r, 1500));
          return request();
        }
        throw error;
      }
    };

    // 1. bootstrap-request → bootstrap-response
    const bootId = makeId("boot");
    append("bootstrap-request sent");
    let boot: any = null;
    try {
      boot = await recovery(() =>
        requester.requestAppPayload<any>(
          {
            zcode_type: "bootstrap-request",
            requestId: bootId,
            terminalClientSessionId: makeId("tcs"),
          } as any,
          ((p: any) => p.zcode_type === "bootstrap-response" && p.requestId === bootId) as any,
          { timeoutMs: 15_000 },
        ),
      );
    } catch (error: any) {
      append("bootstrap failed: " + JSON.stringify(error?.reason ?? String(error)));
      sessionStartedRef.current = false;
      return;
    }
    if (!boot?.success) {
      append("bootstrap not successful");
      sessionStartedRef.current = false;
      return;
    }
    setSession({ bootstrap: boot.result, workspaces: null });
    append("bootstrap OK — requesting workspace list");

    // 2. workspace-list-request → workspace-list-response
    const listId = makeId("ws");
    let list: any = null;
    try {
      list = await recovery(() =>
        requester.requestAppPayload<any>(
          { zcode_type: "workspace-list-request", requestId: listId } as any,
          ((p: any) => p.zcode_type === "workspace-list-response" && p.requestId === listId) as any,
          { timeoutMs: 15_000 },
        ),
      );
    } catch (error: any) {
      append("workspace list failed: " + JSON.stringify(error?.reason ?? String(error)));
      return;
    }
    if (list?.success) {
      setSession((prev) => ({ bootstrap: prev?.bootstrap ?? null, workspaces: list.result }));
      append("workspace list OK — see Workspaces section");
    }
    void sid;
    void jwt;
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
        append("!! " + (status === 401 ? "token rejected — re-grab it with the console hook + CLICK a device in the page first" : "unexpected status"));
        return;
      }
      const list = (json?.data ?? []) as DeviceRow[];
      setDevices(list);
      append(`devices: ${list.length} (${list.filter((d) => d.online).length} online)`);
    } catch (error) {
      append("NETWORK ERROR: " + String(error));
    }
  };

  const pair = async (device: DeviceRow) => {
    const base = restBase.trim().replace(/\/+$/, "");
    const wsBase = base.replace(/^http/, "ws");
    const sid = device.device_sid;
    const jwt = workingJwtRef.current;
    if (!jwt) {
      append("!! no working token yet — Load devices first");
      return;
    }
    setPairedWith(null);
    setSession(null);
    sessionStartedRef.current = false;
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
        onStateChange: (state) => {
          append("state: " + state);
          if (state === "paired") {
            setPairedWith(sid);
            void startSession(sid);
          }
        },
        onPayload: handlePayload,
        onFailure: (failure) => append("failure: " + JSON.stringify(failure)),
        onError: (error) => append("error: " + error.message),
        reloadPage: () => {},
      });
      transportRef.current = transport;
      transport.start();
    } catch (error) {
      append("ERROR: " + String(error));
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>ZMobile · Production</Text>
      <TextInput
        style={styles.input}
        value={jwtBlob}
        onChangeText={setJwtBlob}
        placeholder="account JWT (Bearer token)"
        placeholderTextColor="#5f6368"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
      />
      <TextInput
        style={styles.input}
        value={restBase}
        onChangeText={setRestBase}
        placeholder="https://zcode.z.ai"
        placeholderTextColor="#5f6368"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable style={styles.button} onPress={loadDevices}>
        <Text style={styles.buttonText}>Load devices</Text>
      </Pressable>
      <View style={styles.deviceBox}>
        {devices.map((device) => (
          <Pressable
            key={device.device_sid}
            style={styles.deviceRow}
            onPress={() => pair(device)}
          >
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
      {pairedWith ? (
        <View style={styles.pairedBanner}>
          <Text style={styles.pairedText}>● PAIRED — bootstrapping session…</Text>
        </View>
      ) : null}
      {session ? (
        <View style={styles.sessionBox}>
          <Text style={styles.sectionTitle}>Session</Text>
          <Text style={styles.sessionLine}>
            bootstrap: {session.bootstrap ? "OK" : "—"}
          </Text>
          {session.workspaces ? (
            <Text style={styles.sessionLine}>
              workspaces: {JSON.stringify(session.workspaces).slice(0, 400)}
            </Text>
          ) : (
            <Text style={styles.sessionLine}>workspaces: requesting…</Text>
          )}
        </View>
      ) : null}
      <ScrollView style={styles.logBox}>
        {log.map((line, index) => (
          <Text key={`${index}-${line.slice(0, 12)}`} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </ScrollView>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: "#0f1115" },
  container: { padding: 18, paddingTop: 54 },
  title: { color: "#e8eaed", fontSize: 22, fontWeight: "700", marginBottom: 10 },
  input: {
    backgroundColor: "#1a1d24",
    color: "#e8eaed",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12,
    marginBottom: 8,
  },
  button: {
    backgroundColor: "#2563eb",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    marginBottom: 10,
  },
  buttonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  deviceBox: { marginBottom: 8 },
  deviceRow: {
    backgroundColor: "#1a1d24",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
  },
  deviceName: { color: "#e8eaed", fontSize: 14, fontWeight: "600" },
  deviceSid: { color: "#5f6368", fontSize: 10, marginTop: 2 },
  online: { color: "#34d399", fontSize: 12 },
  offline: { color: "#9aa0a6", fontSize: 12 },
  pairedBanner: {
    backgroundColor: "#064e3b",
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
  },
  pairedText: { color: "#34d399", fontSize: 13, fontWeight: "600" },
  sessionBox: {
    backgroundColor: "#161a22",
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
  },
  sectionTitle: { color: "#e8eaed", fontSize: 14, fontWeight: "700", marginBottom: 6 },
  sessionLine: { color: "#bdc1c6", fontSize: 11, fontFamily: "monospace", paddingVertical: 2 },
  logBox: { minHeight: 120 },
  logLine: { color: "#bdc1c6", fontSize: 11, fontFamily: "monospace", paddingVertical: 2 },
});
