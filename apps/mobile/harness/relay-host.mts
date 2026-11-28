// Phase 0d part 2 host: fake relay (fixed port) + DEVICE role simulator (desktop stand-in),
// left running so a real phone in Expo Go can pair as the TERMINAL role.
// Run: cd apps/mobile && node --experimental-strip-types harness/relay-host.ts
// (or: pnpm dlx tsx harness/relay-host.ts)
import { createFakeRelayV2 } from "@zcode/shared/testing/fake-relay-v2";

const JWT = "harness-jwt-user1";
const PORT = Number(process.env.RELAY_PORT ?? 7878);

const relay = await createFakeRelayV2({ users: { [JWT]: "user1" }, port: PORT });
console.log("[relay]  http:", relay.httpUrl);
console.log("[relay]  ws:  ", relay.wsUrl);

// --- DEVICE role (desktop stand-in): register + token(role=device) + WS auth_init ---
const reg = (await fetch(`${relay.httpUrl}/api/v1/remote/device`, {
  method: "POST",
  headers: { authorization: `Bearer ${JWT}`, "content-type": "application/json" },
  body: JSON.stringify({ device_mid: "win-perseus" }),
}).then((r) => r.json())) as { data: { device_sid: string } };
const deviceSid = reg.data.device_sid;
console.log("[device] registered sid:", deviceSid);

const deviceToken = (
  await fetch(`${relay.httpUrl}/api/v1/remote/token`, {
    method: "POST",
    headers: { authorization: `Bearer ${JWT}`, "content-type": "application/json" },
    body: JSON.stringify({ role: "device" }),
  }).then((r) => r.json())
).data.token as string;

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
  console.log("[device] <-", String((event as MessageEvent).data).slice(0, 140));
});
console.log("[device] auth_init sent — waiting for a terminal (phone) to pair");
console.log("[host]   relay base URL for the phone (before tunneling):", relay.httpUrl);

// Keep the process alive; device connection stays open so pair_status flips to matched.
setInterval(() => {}, 1 << 30);
