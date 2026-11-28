import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { WebRemoteControlTerminalTransport } from "#src/web-remote-control/adapters/webRemoteControlTransport.js";

// Phase 1 step 1: pair with the REAL ZCode Desktop through the production relay
// (wss://zcode.z.ai). Auth is the account JWT (same account as the desktop);
// proper OAuth with a registered redirect URI lands in a later increment.
export default function ProductionPairing() {
  const [jwt, setJwt] = useState("");
  const [restBase, setRestBase] = useState("https://zcode.z.ai");
  const [devices, setDevices] = useState<
    Array<{ device_sid: string; device_mid: string; online: boolean; meta: Record<string, string> }>
  >([]);
  const [log, setLog] = useState<string[]>([]);
  const [pairedWith, setPairedWith] = useState<string | null>(null);
  const transportRef = useRef<WebRemoteControlTerminalTransport | null>(null);

  const append = (line: string) => setLog((prev) => [...prev.slice(-80), line]);

  const loadDevices = async () => {
    const base = restBase.trim().replace(/\/+$/, "");
    if (!jwt.trim()) {
      append("!! paste your account JWT first");
      return;
    }
    append("loading devices from " + base);
    try {
      const res = await fetch(`${base}/api/v1/remote/device`, {
        headers: { authorization: `Bearer ${jwt.trim()}` },
      }).then((r) => r.json());
      const list = (res?.data ?? []) as typeof devices;
      setDevices(list);
      append(`devices: ${list.length} (${list.filter((d) => d.online).length} online)`);
    } catch (error) {
      append("ERROR: " + String(error));
    }
  };

  const pair = async (device: { device_sid: string; meta: Record<string, string> }) => {
    const base = restBase.trim().replace(/\/+$/, "");
    const wsBase = base.replace(/^http/, "ws");
    const sid = device.device_sid;
    setPairedWith(null);
    append(`pairing with ${sid} (${device.meta?.name ?? device.meta?.platform ?? "desktop"})`);
    try {
      const transport = new WebRemoteControlTerminalTransport({
        relayWsUrl: `${wsBase}/api/v1/remote/ws2`,
        deviceSid: sid,
        getToken: async () => {
          const token = (
            await fetch(`${base}/api/v1/remote/token`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${jwt.trim()}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ role: "terminal" }),
            }).then((r) => r.json())
          ).data.token as string;
          return token;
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
      <TextInput
        style={styles.input}
        value={jwt}
        onChangeText={setJwt}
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
          <Text style={styles.pairedText}>● PAIRED — tap a task below to continue (Phase 1 UI next)</Text>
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
  logBox: { flex: 1 },
  logLine: { color: "#bdc1c6", fontSize: 11, fontFamily: "monospace", paddingVertical: 2 },
});
