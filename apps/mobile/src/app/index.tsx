import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { Link } from "expo-router";
import { WebRemoteControlTerminalTransport } from "#src/web-remote-control/adapters/webRemoteControlTransport.js";

// Phase 0d part 2 harness: this phone pairs as the TERMINAL role against a reachable
// relay (fake relay via cloudflared tunnel, or the production relay later).
// Paste the relay base URL (e.g. https://<something>.trycloudflare.com) and press Connect.
export default function Index() {
  const [baseUrl, setBaseUrl] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const jwtRef = useRef("harness-jwt-user1");
  const transportRef = useRef<WebRemoteControlTerminalTransport | null>(null);

  const append = (line: string) => setLog((prev) => [...prev.slice(-60), line]);

  const connect = async () => {
    const base = baseUrl.trim().replace(/\/+$/, "");
    if (!base) {
      append("!! enter a relay base URL first");
      return;
    }
    const wsBase = base.replace(/^http/, "ws");
    append("connecting: " + base);
    try {
      const token = (
        await fetch(`${base}/api/v1/remote/token`, {
          method: "POST",
          headers: { authorization: `Bearer ${jwtRef.current}`, "content-type": "application/json" },
          body: JSON.stringify({ role: "terminal" }),
        }).then((r) => r.json())
      ).data.token as string;
      append("terminal token acquired");

      const devices = (
        await fetch(`${base}/api/v1/remote/device`, {
          headers: { authorization: `Bearer ${jwtRef.current}` },
        }).then((r) => r.json())
      ).data as Array<{ device_sid: string; online: boolean; meta: Record<string, string> }>;
      append(`devices: ${devices.length}`);
      const target = devices[0];
      if (!target) {
        append("!! no device registered yet — is relay-host running?");
        return;
      }
      append(`target: ${target.device_sid} online=${String(target.online)}`);

      const transport = new WebRemoteControlTerminalTransport({
        relayWsUrl: `${wsBase}/api/v1/remote/ws2`,
        deviceSid: target.device_sid,
        getToken: async () => {
          const t = (
            await fetch(`${base}/api/v1/remote/token`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${jwtRef.current}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ role: "terminal" }),
            }).then((r) => r.json())
          ).data.token as string;
          return t;
        },
        WebSocketCtor: WebSocket as unknown as typeof globalThis.WebSocket,
        appVersion: "phase0d-phone",
        onStateChange: (state) => append("state: " + state),
        onPayload: (payload) => append("payload: " + JSON.stringify(payload).slice(0, 90)),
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
      <Text style={styles.title}>ZMobile · Phase 0d</Text>
      <Text style={styles.hint}>relay base URL (https tunnel or http LAN)</Text>
      <TextInput
        style={styles.input}
        value={baseUrl}
        onChangeText={setBaseUrl}
        placeholder="https://xxxx.trycloudflare.com"
        placeholderTextColor="#5f6368"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable style={styles.button} onPress={connect}>
        <Text style={styles.buttonText}>Connect as terminal</Text>
      </Pressable>
      <Link href="/prod" asChild>
        <Pressable style={styles.linkButton}>
          <Text style={styles.buttonText}>Production pairing (real desktop) →</Text>
        </Pressable>
      </Link>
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
  hint: { color: "#9aa0a6", fontSize: 12, marginBottom: 8 },
  input: {
    backgroundColor: "#1a1d24",
    color: "#e8eaed",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    marginBottom: 10,
  },
  button: {
    backgroundColor: "#2563eb",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
  },
  linkButton: {
    backgroundColor: "#0ea5e9",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    marginBottom: 10,
  },
  buttonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  logBox: { flex: 1, marginTop: 12 },
  logLine: { color: "#bdc1c6", fontSize: 11, fontFamily: "monospace", paddingVertical: 2 },
});
