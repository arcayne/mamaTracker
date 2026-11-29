// 24 letters (no I, no O) + 8 digits (no 0, no 1) = 32 characters.
export const TOKEN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const TOKEN_LENGTH = 20;

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_LENGTH));
  let out = "";
  // 256 is a multiple of 32, so the modulo introduces no bias.
  for (const b of bytes) out += TOKEN_ALPHABET[b % TOKEN_ALPHABET.length];
  return out;
}

/**
 * What the admin types at setup may carry lower case and spaces, also inside: a token read out
 * or copied in groups. The alphabet has no space, so dropping them all loses nothing.
 */
export function normalizeToken(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
