import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export interface Env {
  telegramBotToken: string;
  telegramChatId: string;
  cronSecret: string;
  /** The Firebase service-account JSON as one string, or null if not configured. */
  fcmServiceAccount: string | null;
}

/** Everything a handler needs from the outside world. Tests replace all of it. */
export interface Deps {
  /** Service-role client. Bypasses RLS; may call the internal SQL functions. */
  db: SupabaseClient;
  /** Client that acts as the caller, given their `Authorization` header value. */
  userDb(authorization: string): SupabaseClient;
  fetch: typeof fetch;
  now(): Date;
  env: Env;
}

export const CLIENT_OPTIONS = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
};

export function productionDeps(): Deps {
  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return {
    db: createClient(url, serviceKey, CLIENT_OPTIONS),
    userDb: (authorization) =>
      createClient(url, anonKey, {
        ...CLIENT_OPTIONS,
        global: { headers: { Authorization: authorization } },
      }),
    fetch: (input, init) => fetch(input, init),
    now: () => new Date(),
    env: {
      telegramBotToken: Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "",
      telegramChatId: Deno.env.get("TELEGRAM_CHAT_ID") ?? "",
      cronSecret: Deno.env.get("CRON_SECRET") ?? "",
      fcmServiceAccount: Deno.env.get("FCM_SERVICE_ACCOUNT") ?? null,
    },
  };
}
