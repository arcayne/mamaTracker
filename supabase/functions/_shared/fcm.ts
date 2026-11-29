import { PUSH_COLLAPSE_KEY, PUSH_TIMEOUT_MS, PUSH_TTL_S } from "./constants.ts";
import type { Deps } from "./deps.ts";

/** "unregistered" means FCM no longer knows the token; the caller clears it. */
export type PushResult = "sent" | "failed" | "unregistered";

/** The three fields used from a Firebase service-account JSON file. */
interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

function base64Url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function pemToDer(pem: string) {
  const base64 = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Signs a service-account JWT and exchanges it for a short-lived access token. */
async function accessToken(deps: Deps, account: ServiceAccount): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(account.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const iat = Math.floor(deps.now().getTime() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: account.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  }));
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  const assertion = `${header}.${claims}.${base64Url(new Uint8Array(signature))}`;

  const res = await deps.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`token exchange answered HTTP ${res.status}`);
  }
  const body = await res.json() as { access_token?: string };
  if (!body.access_token) throw new Error("token exchange returned no access_token");
  return body.access_token;
}

interface FcmErrorBody {
  error?: { status?: string; details?: { errorCode?: string }[] };
}

/**
 * Sends the contentless `check_in` data message (section 6.4). Never throws.
 * The message carries no mode: the phone checks in and reads it from `ingest`.
 */
export async function sendCheckIn(deps: Deps, fcmToken: string): Promise<PushResult> {
  if (!deps.env.fcmServiceAccount) {
    console.error("fcm: FCM_SERVICE_ACCOUNT is not set");
    return "failed";
  }
  let account: ServiceAccount;
  try {
    account = JSON.parse(deps.env.fcmServiceAccount) as ServiceAccount;
  } catch {
    // The parser's own message can quote the text, which is a secret. Log a fixed line.
    console.error("fcm: FCM_SERVICE_ACCOUNT is not valid JSON");
    return "failed";
  }
  try {
    const bearer = await accessToken(deps, account);
    const res = await deps.fetch(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            token: fcmToken,
            data: { type: "check_in" },
            android: {
              priority: "HIGH",
              ttl: `${PUSH_TTL_S}s`,
              collapse_key: PUSH_COLLAPSE_KEY,
            },
          },
        }),
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      },
    );
    if (res.ok) {
      await res.body?.cancel();
      return "sent";
    }
    const body = await res.json().catch(() => null) as FcmErrorBody | null;
    const unregistered = body?.error?.details?.some((d) => d.errorCode === "UNREGISTERED");
    if (unregistered) return "unregistered";
    console.error("fcm: send answered HTTP", res.status, body?.error?.status ?? "");
    return "failed";
  } catch (e) {
    console.error("fcm: send failed", String(e));
    return "failed";
  }
}
