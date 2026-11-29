#!/usr/bin/env node
// Sends the Gate 2 "check_in" data push through the FCM HTTP v1 API.
// No npm dependencies: needs Node 18 or newer.
// Usage: node send-push.mjs [--count N] [--every-min M] [--token TOKEN] [--key PATH]
import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const keyPath = arg('key', join(here, 'service-account.json'));
const tokenPath = join(here, 'fcm-token.txt');
const token = arg('token', existsSync(tokenPath) ? readFileSync(tokenPath, 'utf8').trim() : '');
const count = Number(arg('count', '1'));
const everyMin = Number(arg('every-min', '60'));

if (!existsSync(keyPath)) {
  console.error(`Missing service-account key: ${keyPath}`);
  process.exit(1);
}
if (!token) {
  console.error(`Missing FCM token: pass --token or create ${tokenPath}`);
  process.exit(1);
}
// A broken key file must not make Node print the line it stopped at: that line is the private key.
let account;
try {
  account = JSON.parse(readFileSync(keyPath, 'utf8'));
} catch {
  console.error(`Service-account key is not valid JSON: ${keyPath}`);
  process.exit(1);
}

const b64url = (value) => Buffer.from(value).toString('base64url');

// Trades a self-signed JWT for a short-lived Google access token.
async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 600,
  }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(account.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`token request failed ${res.status}: ${JSON.stringify(body)}`);
  return body.access_token;
}

async function sendOnce(n) {
  const bearer = await accessToken();
  const sentAt = new Date().toISOString();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        data: { type: 'check_in', sent_at: sentAt },
        android: { priority: 'HIGH', ttl: '600s', collapse_key: 'check_in' },
      },
    }),
  });
  const text = (await res.text()).replace(/\s+/g, ' ');
  console.log(`${n}/${count} sent_at=${sentAt} http=${res.status} ${text}`);
}

for (let n = 1; n <= count; n++) {
  try {
    await sendOnce(n);
  } catch (e) {
    console.log(`${n}/${count} at=${new Date().toISOString()} error=${e.message} ${e.cause?.code ?? ''}`);
  }
  if (n < count) await new Promise((resolve) => setTimeout(resolve, everyMin * 60_000));
}
