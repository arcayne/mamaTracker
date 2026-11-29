// Creates the single device row, or replaces its token with --rotate (section 6.6).
// The token is printed once and only its hash is stored.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { CLIENT_OPTIONS } from "../supabase/functions/_shared/deps.ts";
import { generateToken, sha256Hex } from "../supabase/functions/_shared/token.ts";

export type CreateResult =
  | { ok: true; token: string; deviceId: string; name: string; rotated: boolean }
  | { ok: false; error: string };

export async function createDevice(
  db: SupabaseClient,
  opts: { name: string; rotate: boolean },
): Promise<CreateResult> {
  const existing = await db.from("devices").select("id, name");
  if (existing.error) return { ok: false, error: existing.error.message };
  const rows = existing.data as { id: string; name: string }[];
  const token = generateToken();
  const tokenHash = await sha256Hex(token);

  if (opts.rotate) {
    if (rows.length === 0) {
      return { ok: false, error: "there is no device yet; run without --rotate first" };
    }
    if (rows.length > 1) {
      return { ok: false, error: "more than one device exists; this version supports one" };
    }
    const updated = await db.from("devices").update({ token_hash: tokenHash })
      .eq("id", rows[0].id).select("id");
    if (updated.error) return { ok: false, error: updated.error.message };
    return { ok: true, token, deviceId: rows[0].id, name: rows[0].name, rotated: true };
  }

  const name = opts.name.trim();
  if (!name) return { ok: false, error: "give the device a name" };
  if (rows.length > 0) {
    return {
      ok: false,
      error: `a device already exists (${rows[0].name}); use --rotate to replace its token`,
    };
  }
  const inserted = await db.from("devices").insert({ name, token_hash: tokenHash })
    .select("id").single();
  if (inserted.error) return { ok: false, error: inserted.error.message };
  return { ok: true, token, deviceId: inserted.data.id as string, name, rotated: false };
}

const USAGE = `Usage:
  deno task create-device "<device name>"    create the device
  deno task create-device --rotate           replace the token of the existing device`;

if (import.meta.main) {
  const flags = Deno.args.filter((a) => a.startsWith("--"));
  const words = Deno.args.filter((a) => !a.startsWith("--"));
  const rotate = flags.includes("--rotate");
  const badArgs = flags.some((f) => f !== "--rotate") || words.length > 1 ||
    (rotate ? words.length !== 0 : words.length !== 1);
  if (badArgs) {
    console.error(USAGE);
    Deno.exit(2);
  }
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see .env.admin.example).");
    Deno.exit(2);
  }
  const result = await createDevice(createClient(url, key, CLIENT_OPTIONS), {
    name: words[0] ?? "",
    rotate,
  });
  if (!result.ok) {
    console.error(`Failed: ${result.error}`);
    Deno.exit(1);
  }
  console.log(result.rotated ? `Token replaced for: ${result.name}` : `Device created: ${result.name}`);
  console.log("Token (shown only now; type it into the phone at setup):");
  console.log("");
  console.log(`    ${result.token}`);
  console.log("");
  if (result.rotated) console.log("The old token no longer works.");
}
