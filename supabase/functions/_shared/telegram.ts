import { TELEGRAM_TIMEOUT_MS } from "./constants.ts";
import type { Deps } from "./deps.ts";

export type SendResult = { ok: true } | { ok: false; error: string };

/** Error text is stored in the database, so the bot token must never appear in it. */
function scrub(text: string, token: string): string {
  return token ? text.replaceAll(token, "[token]") : text;
}

/** One request to the Bot API. Never throws. Needs only the network and the secrets. */
export async function sendTelegram(
  deps: Pick<Deps, "fetch" | "env">,
  text: string,
): Promise<SendResult> {
  const token = deps.env.telegramBotToken;
  try {
    const res = await deps.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: deps.env.telegramChatId, text }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    const detail = (await res.text()).slice(0, 200);
    if (res.ok) return { ok: true };
    return { ok: false, error: scrub(`HTTP ${res.status}: ${detail}`, token) };
  } catch (e) {
    return { ok: false, error: scrub(String(e), token) };
  }
}
