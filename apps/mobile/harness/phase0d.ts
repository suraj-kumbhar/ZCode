// Phase 0d harness: end-to-end pairing handshake inside one Node process.
// 1. Starts the repo's fake relay V2 fixture.
// 2. Simulates the DEVICE role (what ZCode Desktop does): register + token(role=device) + WS auth_init.
// 3. Drives the PORTED WebRemoteControlTerminalTransport (the app's protocol engine) as TERMINAL role.
// Exit 0 when the transport reaches state "paired" within 15s.
import { createFakeRelayV2 } from "@zcode/shared/testing/fake-relay-v2";
import { WebRemoteControlTerminalTransport } from "../src/web-remote-control/adapters/webRemoteControlTransport.js";

const JWT = "harness-jwt-user1";

async function api(httpUrl: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(httpUrl + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${JWT}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

async function main(): Promise<boolean> {
  const relay = await createFakeRelayV2({ users: { [JWT]: "user1" } });
  console.log("[relay]   http:", relay.httpUrl);
  console.log("[relay]   ws:  ", relay.wsUrl);

  // --- DEVICE role (desktop simulator) ---
  const reg = await api(relay.httpUrl, "/api/v1/remote/device", { device_mid: "win-perseus" });
  const deviceSid = reg.data.device_sid;
  console.log("[device]  registered sid:", deviceSid);
  const deviceToken = (await api(relay.httpUrl, "/api/v1/remote/token", { role: "device" })).data
    .token;
  const ws = new WebSocket(`${relay.wsUrl}?token=${deviceToken}`);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("device WS failed")));
  });
  ws.send(
    JSON.stringify({
      type: "auth_init",
      device_sid: deviceSid,
      meta: { platform: "win32", version: "harness", name: "perseus" },
      client_ts: Math.floor(Date.now() / 1000),
    }),
  );
  ws.addEventListener("message", (event) => {
    console.log("[device]  <-", String((event as MessageEvent).data).slice(0, 110));
  });
  console.log("[device]  auth_init sent (waiting for terminal)");

  // --- TERMINAL role: the ported protocol engine, running under Node ---
  const paired = await new Promise<boolean>((resolve, reject) => {
    const transport = new WebRemoteControlTerminalTransport({
      relayWsUrl: relay.wsUrl,
      deviceSid,
      getToken: async () =>
        (await api(relay.httpUrl, "/api/v1/remote/token", { role: "terminal" })).data.token,
      WebSocketCtor: WebSocket as unknown as typeof globalThis.WebSocket,
      appVersion: "phase0d",
      onStateChange: (state) => {
        console.log("[terminal] state:", state);
        if (state === "paired") resolve(true);
      },
      onFailure: (failure) => console.log("[terminal] failure:", JSON.stringify(failure)),
      onError: (error) => console.log("[terminal] error:", error.message),
      reloadPage: () => {},
    });
    transport.start();
    setTimeout(() => resolve(false), 15_000);
    void reject; // failures surface via onFailure/onStateChange; timeout is the gate
  });

  ws.close();
  return paired;
}

main()
  .then(async (ok) => {
    console.log(ok ? "=== HANDSHAKE OK ===" : "=== HANDSHAKE FAILED (timeout) ===");
    process.exit(ok ? 0 : 1);
  })
  .catch((error) => {
    console.error("=== HARNESS ERROR ===", error);
    process.exit(1);
  });
