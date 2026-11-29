import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleSetMode } from "../set-mode/handler.ts";
import {
  createTestDevice, ensureUser, getDevice, harness, type Harness, HOUR, it, makeAdmin, MIN,
  resetDb, setDevice, signIn,
} from "./helpers.ts";

const ADMIN_EMAIL = "admin1@test.local";
const OUTSIDER_EMAIL = "outsider@test.local";
const LIVE = 30 * MIN;
const PUSH_TOKEN = "test-fcm-registration-token";
const CLIENT_EMAIL = "push@test-project.iam.gserviceaccount.com";
const OAUTH_URL = "https://oauth2.googleapis.com/token";

/** A throwaway RSA key in the shape of a Firebase service-account file, made once per run. */
const serviceAccount = (async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let binary = "";
  for (const b of der) binary += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----\n`;
  return {
    publicKey: pair.publicKey,
    json: JSON.stringify({
      project_id: "test-project",
      client_email: CLIENT_EMAIL,
      private_key: pem,
    }),
  };
})();

function fromBase64Url(text: string) {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** One device with a push token, one admin (signed in), one outsider. */
async function arrange(deviceOverrides: Record<string, unknown> = {}) {
  await resetDb();
  await makeAdmin(await ensureUser(ADMIN_EMAIL));
  await ensureUser(OUTSIDER_EMAIL);
  const deviceId = await createTestDevice({ fcm_token: PUSH_TOKEN, ...deviceOverrides });
  const h = harness();
  h.deps.env.fcmServiceAccount = (await serviceAccount).json;
  const { authorization } = await signIn(ADMIN_EMAIL);
  return { h, deviceId, authorization };
}

async function call(h: Harness, authorization: string | null, payload: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (authorization) headers.Authorization = authorization;
  const res = await handleSetMode(
    new Request("http://local/set-mode", {
      method: "POST",
      headers,
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    h.deps,
  );
  return { status: res.status, json: await res.json() as Record<string, any> };
}

it("refuses a call with no Authorization header", async () => {
  const { h, deviceId } = await arrange();
  const res = await call(h, null, { device_id: deviceId, action: "start" });
  assertEquals(res.status, 401);
  assertEquals((await getDevice(deviceId)).mode, "normal");
  assertEquals(h.net.calls.length, 0);
});

it("refuses the public key, a bad token and a signed-in user who is not an admin", async () => {
  const { h, deviceId } = await arrange();
  const outsider = await signIn(OUTSIDER_EMAIL);
  const attempts = [
    `Bearer ${Deno.env.get("ANON_KEY")}`,
    "Bearer not-a-token",
    outsider.authorization,
  ];
  for (const authorization of attempts) {
    const res = await call(h, authorization, { device_id: deviceId, action: "start" });
    assertEquals(res.status, 403);
    assertEquals(res.json, { error: "forbidden" });
  }
  assertEquals((await getDevice(deviceId)).mode, "normal");
  assertEquals(h.net.calls.length, 0);
});

it("refuses a malformed request", async () => {
  const { h, deviceId, authorization } = await arrange();
  const bodies: unknown[] = [
    "this is not JSON",
    [],
    { action: "start" },
    { device_id: "not-a-uuid", action: "start" },
    { device_id: deviceId },
    { device_id: deviceId, action: "pause" },
  ];
  for (const payload of bodies) {
    const res = await call(h, authorization, payload);
    assertEquals(res.status, 400, JSON.stringify(payload));
    assertEquals(res.json.error, "bad_request");
  }
  assertEquals((await getDevice(deviceId)).mode, "normal");
});

it("answers 404 for a device that does not exist", async () => {
  const { h, authorization } = await arrange();
  const res = await call(h, authorization, { device_id: crypto.randomUUID(), action: "start" });
  assertEquals(res.status, 404);
  assertEquals(res.json, { error: "unknown_device" });
  assertEquals(h.net.calls.length, 0);
});

it("start switches to live for 30 minutes and pokes the phone", async () => {
  const { h, deviceId, authorization } = await arrange();
  const res = await call(h, authorization, { device_id: deviceId, action: "start" });
  assertEquals(res.status, 200);
  assertEquals(res.json.mode, "live");
  assertEquals(res.json.push, "sent");
  assertEquals(Date.parse(res.json.live_until), h.clock.ms + LIVE);
  const d = await getDevice(deviceId);
  assertEquals(d.mode, "live");
  assertEquals(Date.parse(d.live_until), h.clock.ms + LIVE);
  assertEquals(Date.parse(d.live_started_at), h.clock.ms);
  assertEquals(h.net.fcm().length, 1);
});

it("start while live keeps the session start and never shortens the deadline", async () => {
  const { h, deviceId, authorization } = await arrange();
  const t0 = h.clock.ms;
  await call(h, authorization, { device_id: deviceId, action: "start" });
  h.clock.advance(10 * MIN);
  await call(h, authorization, { device_id: deviceId, action: "start" });
  let d = await getDevice(deviceId);
  assertEquals(Date.parse(d.live_until), t0 + 40 * MIN);
  assertEquals(Date.parse(d.live_started_at), t0);

  await setDevice(deviceId, { live_until: h.clock.iso(2 * HOUR) });
  const res = await call(h, authorization, { device_id: deviceId, action: "start" });
  assertEquals(Date.parse(res.json.live_until), h.clock.ms + 2 * HOUR);
  d = await getDevice(deviceId);
  assertEquals(Date.parse(d.live_until), h.clock.ms + 2 * HOUR);
  assertEquals(Date.parse(d.live_started_at), t0);
});

it("extend adds 30 minutes to the current deadline", async () => {
  const { h, deviceId, authorization } = await arrange();
  const t0 = h.clock.ms;
  await call(h, authorization, { device_id: deviceId, action: "start" });
  h.clock.advance(10 * MIN);
  const res = await call(h, authorization, { device_id: deviceId, action: "extend" });
  assertEquals(res.json.mode, "live");
  assertEquals(Date.parse(res.json.live_until), t0 + 60 * MIN);
  const d = await getDevice(deviceId);
  assertEquals(Date.parse(d.live_until), t0 + 60 * MIN);
  assertEquals(Date.parse(d.live_started_at), t0);
});

it("extend after the deadline has passed behaves as start", async () => {
  const { h, deviceId, authorization } = await arrange();
  await call(h, authorization, { device_id: deviceId, action: "start" });
  h.clock.advance(31 * MIN);
  const res = await call(h, authorization, { device_id: deviceId, action: "extend" });
  assertEquals(res.json.mode, "live");
  const d = await getDevice(deviceId);
  assertEquals(Date.parse(d.live_until), h.clock.ms + LIVE);
  assertEquals(Date.parse(d.live_started_at), h.clock.ms);
});

it("extend after the watchdog has reset the row behaves as start", async () => {
  const { h, deviceId, authorization } = await arrange();
  const res = await call(h, authorization, { device_id: deviceId, action: "extend" });
  assertEquals(res.json.mode, "live");
  const d = await getDevice(deviceId);
  assertEquals(d.mode, "live");
  assertEquals(Date.parse(d.live_until), h.clock.ms + LIVE);
  assertEquals(Date.parse(d.live_started_at), h.clock.ms);
});

it("start on an expired row the watchdog has not cleared begins a new session", async () => {
  const { h, deviceId, authorization } = await arrange();
  await setDevice(deviceId, {
    mode: "live",
    live_until: h.clock.iso(-5 * MIN),
    live_started_at: h.clock.iso(-35 * MIN),
  });
  await call(h, authorization, { device_id: deviceId, action: "start" });
  const d = await getDevice(deviceId);
  assertEquals(Date.parse(d.live_until), h.clock.ms + LIVE);
  assertEquals(Date.parse(d.live_started_at), h.clock.ms);
});

it("stop returns to normal and still pokes the phone", async () => {
  const { h, deviceId, authorization } = await arrange();
  await call(h, authorization, { device_id: deviceId, action: "start" });
  h.clock.advance(5 * MIN);
  const res = await call(h, authorization, { device_id: deviceId, action: "stop" });
  assertEquals(res.status, 200);
  assertEquals(res.json, { mode: "normal", live_until: null, push: "sent" });
  const d = await getDevice(deviceId);
  assertEquals(d.mode, "normal");
  assertEquals(d.live_until, null);
  assertEquals(d.live_started_at, null);
  assertEquals(h.net.fcm().length, 2);
});

it("the push is a contentless check_in with high priority, a 10-minute life and a collapse key", async () => {
  const { h, deviceId, authorization } = await arrange();
  await call(h, authorization, { device_id: deviceId, action: "start" });
  const [push] = h.net.fcm();
  assertEquals(push.url, "https://fcm.googleapis.com/v1/projects/test-project/messages:send");
  assertEquals(push.method, "POST");
  assertEquals(push.headers.authorization, "Bearer fake-access");
  assertEquals(JSON.parse(push.body), {
    message: {
      token: PUSH_TOKEN,
      data: { type: "check_in" },
      android: { priority: "HIGH", ttl: "600s", collapse_key: "check_in" },
    },
  });
});

it("the access token request is signed with the service-account key", async () => {
  const { h, deviceId, authorization } = await arrange();
  await call(h, authorization, { device_id: deviceId, action: "start" });
  const oauth = h.net.calls.find((c) => c.url === OAUTH_URL)!;
  const params = new URLSearchParams(oauth.body);
  assertEquals(params.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [head, payload, signature] = params.get("assertion")!.split(".");
  assertEquals(JSON.parse(new TextDecoder().decode(fromBase64Url(payload))), {
    iss: CLIENT_EMAIL,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: OAUTH_URL,
    iat: h.clock.ms / 1000,
    exp: h.clock.ms / 1000 + 3600,
  });
  assert(
    await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      (await serviceAccount).publicKey,
      fromBase64Url(signature),
      new TextEncoder().encode(`${head}.${payload}`),
    ),
  );
});

it("an unregistered token is cleared and the mode still changes", async () => {
  const { h, deviceId, authorization } = await arrange();
  h.net.fcmStatus = 404;
  h.net.fcmBody = {
    error: {
      code: 404,
      status: "NOT_FOUND",
      message: "Requested entity was not found.",
      details: [{
        "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
        errorCode: "UNREGISTERED",
      }],
    },
  };
  const res = await call(h, authorization, { device_id: deviceId, action: "start" });
  assertEquals(res.status, 200);
  assertEquals(res.json.mode, "live");
  assertEquals(res.json.push, "failed");
  const d = await getDevice(deviceId);
  assertEquals(d.fcm_token, null);
  assertEquals(d.mode, "live");
});

it("any other FCM failure keeps the token", async () => {
  const { h, deviceId, authorization } = await arrange();
  h.net.fcmStatus = 500;
  h.net.fcmBody = { error: { code: 500, status: "INTERNAL" } };
  let res = await call(h, authorization, { device_id: deviceId, action: "start" });
  assertEquals(res.json.push, "failed");
  assertEquals((await getDevice(deviceId)).fcm_token, PUSH_TOKEN);
  // A 404 that does not name the token as unregistered is not proof that the token is dead.
  h.net.fcmStatus = 404;
  h.net.fcmBody = {
    error: { code: 404, status: "NOT_FOUND", message: "Requested entity was not found." },
  };
  res = await call(h, authorization, { device_id: deviceId, action: "extend" });
  assertEquals(res.status, 200);
  assertEquals(res.json.push, "failed");
  assertEquals((await getDevice(deviceId)).fcm_token, PUSH_TOKEN);
});

it("without a push token or a service account no push is attempted", async () => {
  const first = await arrange({ fcm_token: null });
  let res = await call(first.h, first.authorization, { device_id: first.deviceId, action: "start" });
  assertEquals(res.json.mode, "live");
  assertEquals(res.json.push, "failed");
  assertEquals(first.h.net.calls.length, 0);

  const second = await arrange();
  second.h.deps.env.fcmServiceAccount = null;
  res = await call(second.h, second.authorization, { device_id: second.deviceId, action: "start" });
  assertEquals(res.json.push, "failed");
  assertEquals(second.h.net.calls.length, 0);
  assertEquals((await getDevice(second.deviceId)).fcm_token, PUSH_TOKEN);
});

it("answers the browser's preflight request and marks responses for any origin", async () => {
  const { h, deviceId, authorization } = await arrange();
  const preflight = await handleSetMode(
    new Request("http://local/set-mode", { method: "OPTIONS" }),
    h.deps,
  );
  assertEquals(preflight.status, 204);
  assertEquals(preflight.headers.get("Access-Control-Allow-Origin"), "*");
  assert(preflight.headers.get("Access-Control-Allow-Headers")!.includes("authorization"));
  const res = await handleSetMode(
    new Request("http://local/set-mode", {
      method: "POST",
      headers: { Authorization: authorization },
      body: JSON.stringify({ device_id: deviceId, action: "stop" }),
    }),
    h.deps,
  );
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  await res.body?.cancel();
});
