// Phase 0d harness (fork-side): proves the PORTED transport (apps/mobile) completes
// the V2 pairing handshake against the repo's fake relay fixture.
// Runs inside packages/shared's vitest context so monorepo aliases resolve.
import { describe, expect, it } from "vitest";
import { createFakeRelayV2 } from "./fixtures/fake-relay-v2.js";
import { WebRemoteControlTerminalTransport } from "../../../apps/mobile/src/web-remote-control/adapters/webRemoteControlTransport.js";

const JWT = "phase0d-jwt-user1";

type Api = <T = any>(path: string, body?: unknown) => Promise<T>;

function makeApi(httpUrl: string): Api {
  return async (path, body) => {
    const res = await fetch(httpUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${JWT}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.json();
  };
}

describe("Phase 0d: ported transport pairing handshake (fake relay V2)", () => {
  it("reaches state 'paired' when the desktop-side device role is waiting", async () => {
    const relay = await createFakeRelayV2({ users: { [JWT]: "user1" } });
    try {
      const api = makeApi(relay.httpUrl);

      // --- DEVICE role (desktop simulator): register + token + WS auth_init ---
      const reg = await api<{ data: { device_sid: string } }>("/api/v1/remote/device", {
        device_mid: "win-perseus",
      });
      const deviceSid = reg.data.device_sid;
      expect(deviceSid).toBeTruthy();
      const deviceToken = (
        await api<{ data: { token: string } }>("/api/v1/remote/token", { role: "device" })
      ).data.token;
      const ws = new WebSocket(`${relay.wsUrl}?token=${deviceToken}`);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", () => reject(new Error("device WS failed")));
      });
      ws.send(
        JSON.stringify({
          type: "auth_init",
          device_sid: deviceSid,
          meta: { platform: "win32", version: "phase0d", name: "perseus" },
          client_ts: Math.floor(Date.now() / 1000),
        }),
      );
      const deviceSeenTerminal = new Promise<void>((resolve) => {
        ws.addEventListener("message", (event) => {
          if (String((event as MessageEvent).data).includes("pair_status_ack")) resolve();
        });
      });

      // --- TERMINAL role: the ported protocol engine under Node ---
      const states: string[] = [];
      const paired = await new Promise<boolean>((resolve, reject) => {
        const transport = new WebRemoteControlTerminalTransport({
          relayWsUrl: relay.wsUrl,
          deviceSid,
          getToken: async () =>
            (await api<{ data: { token: string } }>("/api/v1/remote/token", { role: "terminal" }))
              .data.token,
          WebSocketCtor: WebSocket as unknown as typeof globalThis.WebSocket,
          appVersion: "phase0d",
          onStateChange: (state) => {
            states.push(state);
            if (state === "paired") resolve(true);
          },
          onFailure: (failure) => console.log("[terminal] failure:", JSON.stringify(failure)),
          onError: (error) => console.log("[terminal] error:", error.message),
          reloadPage: () => {},
        });
        transport.start();
        setTimeout(() => resolve(false), 10_000);
        void reject;
      });

      await Promise.race([deviceSeenTerminal, new Promise((r) => setTimeout(r, 500))]);
      console.log("[terminal] states:", states.join(" -> "));
      ws.close();

      expect(paired, `transport states: ${states.join(" -> ")}`).toBe(true);
      expect(states[0]).toBe("connecting");
      expect(states).toContain("authenticating");
    } finally {
      await relay.close();
    }
  }, 20_000);
});
