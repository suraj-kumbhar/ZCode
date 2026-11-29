import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { WebRemoteControlTerminalTransport } from "#src/web-remote-control/adapters/webRemoteControlTransport.js";

// Phase 1 step 1: pair with the REAL ZCode Desktop through the production relay
// (wss://zcode.z.ai). Auth: paste one-or-more JWT candidates (the whole console
// block is fine — one per line); the app extracts the three-segment JWT from each
// line and tries them until the relay accepts one.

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

export default function ProductionPairing() {
  const [jwtBlob, setJwtBlob] = useState("");
  const [restBase, setRestBase] = useState("https://zcode.z.ai");
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [pairedWith, setPairedWith] = useState<string | null>(null);
  const transportRef = useRef<WebRemoteControlTerminalTransport | null>(null);
  const workingJwtRef = useRef<string | null>(null);

  const append = (line: string) => setLog((prev) => [...prev.slice(-80), line]);

  const loadDevices = async () => {
    const base = restBase.trim().replace(/\/+$/, "");
    const candidates = [
      ...new Set(
        jwtBlob
          .split(/\n+/)
          .map((line) => extractJwt(line) ?? "")
          .filter(Boolean),
      ),
    ];
    if (candidates.length === 0) {
      append("!! no JWT candidates found — paste the console block (one value per line)");
      return;
    }
    append("candidates: " + candidates.length);
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      append(`candidate ${i + 1}/${candidates.length} (len ${candidate.length}) → GET device`);
      try {
        const { status, text, json } = await callApi(base, candidate, "/api/v1/remote/device");
        if (status === 200) {
          workingJwtRef.current = candidate;
          const list = (json?.data ?? []) as DeviceRow[];
          setDevices(list);
          append(`✓ WORKING TOKEN = candidate ${i + 1}`);
          append(`devices: ${list.length} (${list.filter((d) => d.online).length} online)`);
          return;
        }
        append(`candidate ${i + 1}: status ${status} body ${text.slice(0, 60) || "(empty)"}`);
      } catch (error) {
        append(`candidate ${i + 1}: NETWORK ERROR ${String(error)}`);
      }
    }
    append("!! all candidates rejected — grab a fresh block from a logged-in page");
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
          if (state === "paired") setPairedWith(sid);
        },
        onPayload: (payload) => append("payload: " + JSON.stringify(payload).slice(0, 110)),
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
    <View style={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>ZMobile · Production</Text>
      <Text style={styles.hint}>
        Paste ALL JWT candidates (multi-line ok) — the app finds the working one.
      </Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={jwtBlob}
        onChangeText={setJwtBlob}
        placeholder="eyJ… candidates, one per line"
        placeholderTextColor="#5f6368"
        autoCapitalize="none"
        autoCorrect={false}
        multiline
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
        <Text style={styles.buttonText}>Load devices (try all tokens)</Text>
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
          <Text style={styles.pairedText}>
            ● PAIRED with your real desktop — task UI lands in the next increment
          </Text>
        </View>
      ) : null}
      <ScrollView style={styles.logBox}>
        {log.map((line, index) => (
          <Text key={`${index}-${line.slice(0, 12)}`} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0f1115", padding: 18, paddingTop: 54 },
  title: { color: "#e8eaed", fontSize: 22, fontWeight: "700", marginBottom: 6 },
  hint: { color: "#9aa0a6", fontSize: 11, marginBottom: 8 },
  input: {
    backgroundColor: "#1a1d24",
    color: "#e8eaed",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12,
    marginBottom: 8,
  },
  multiline: { height: 90, textAlignVertical: "top" },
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
  logBox: { flex: 1 },
  logLine: { color: "#bdc1c6", fontSize: 11, fontFamily: "monospace", paddingVertical: 2 },
});
