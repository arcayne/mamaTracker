import { assertEquals, assertMatch, assertNotEquals } from "jsr:@std/assert@1";
import {
  generateToken,
  normalizeToken,
  sha256Hex,
  TOKEN_ALPHABET,
  TOKEN_LENGTH,
} from "../_shared/token.ts";

Deno.test("alphabet has 32 unambiguous characters", () => {
  assertEquals(TOKEN_ALPHABET.length, 32);
  for (const c of "IO01") assertEquals(TOKEN_ALPHABET.includes(c), false);
});

Deno.test("generateToken returns 20 characters from the alphabet", () => {
  const t = generateToken();
  assertEquals(t.length, TOKEN_LENGTH);
  assertMatch(t, /^[A-HJ-NP-Z2-9]{20}$/);
  assertNotEquals(t, generateToken());
});

Deno.test("normalizeToken upper-cases and drops every space, inner ones too", () => {
  assertEquals(normalizeToken("  abcd2345 \n"), "ABCD2345");
  assertEquals(normalizeToken("abcd 2345\tefgh"), "ABCD2345EFGH");
});

Deno.test("sha256Hex matches the known vector", async () => {
  assertEquals(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});
