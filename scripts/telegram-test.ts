// Sends one test message to the admin group, to prove the bot token and the
// chat id before handover (section 6.6).
import { sendTelegram } from "../supabase/functions/_shared/telegram.ts";

if (import.meta.main) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
  const chatId = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
  if (!token || !chatId) {
    console.error("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (see .env.admin.example).");
    Deno.exit(2);
  }
  const result = await sendTelegram(
    {
      fetch: (input, init) => fetch(input, init),
      env: {
        telegramBotToken: token,
        telegramChatId: chatId,
        cronSecret: "",
        fcmServiceAccount: null,
      },
    },
    "✅ mamaTracker test message. If you can read this, alerts can reach this group.",
  );
  if (!result.ok) {
    console.error(`Telegram did not accept the message: ${result.error}`);
    Deno.exit(1);
  }
  console.log("Sent. Check the group.");
}
