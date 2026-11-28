import type { Env } from "./types";

const encoder = new TextEncoder();

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

/** Compares two digests without stopping at the first difference. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < 32; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** A key is printable, has no spaces and is 8 to 1,024 characters long. */
function wellFormed(key: string | undefined): key is string {
  return typeof key === "string" && /^[\x21-\x7e]{8,1024}$/.test(key);
}

/**
 * True when the request presents SERVER_KEY (or SERVER_KEY_NEXT during a
 * rotation). Both sides are hashed first, so the comparison takes the same
 * time whatever was presented and however long it was. With no well-formed
 * key configured, nothing is accepted.
 */
export async function keyAccepted(header: string | null, env: Env): Promise<boolean> {
  const match = header ? /^Bearer ([\x21-\x7e]{8,1024})$/.exec(header) : null;
  const presented = await sha256(match?.[1] ?? "");
  let ok = false;
  for (const configured of [env.SERVER_KEY, env.SERVER_KEY_NEXT]) {
    const usable = wellFormed(configured);
    const same = sameBytes(presented, await sha256(usable ? configured : ""));
    ok = (same && usable) || ok;
  }
  return ok && match !== null;
}
