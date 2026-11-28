import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

// Never scanned: installed packages, git's own store, wrangler's local state,
// the git-ignored local secrets file, and the lockfile (its integrity hashes
// are long random strings by design).
const SKIP = new Set(["node_modules", ".git", ".wrangler", ".dev.vars", "pnpm-lock.yaml"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

// Built from pieces so this file does not match itself.
const upToken = new RegExp(["up", "yeah", "[A-Za-z0-9]{8,}"].join(":"));
// A run of 40 or more key-like characters that mixes upper case, lower case
// and digits: the shape of a generated key or token.
const longRun = /[A-Za-z0-9+/_=-]{40,}/g;
const looksRandom = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s);

describe("the tree holds no secret", () => {
  const all = files(root);

  it("finds files to scan", () => {
    expect(all.length).toBeGreaterThan(10);
  });

  it("has no string shaped like an Up token or a long random key", () => {
    const found: string[] = [];
    for (const path of all) {
      const text = readFileSync(path, "utf8");
      if (upToken.test(text)) found.push(`${relative(root, path)}: Up token shape`);
      for (const run of text.match(longRun) ?? []) {
        if (looksRandom(run)) found.push(`${relative(root, path)}: long random string of ${run.length} characters`);
      }
    }
    expect(found).toEqual([]);
  });

  it("keeps local secrets out of git", () => {
    const ignore = readFileSync(join(root, ".gitignore"), "utf8").split(/\r?\n/);
    for (const line of [".dev.vars", "node_modules/", ".wrangler/"]) expect(ignore).toContain(line);
  });

  it("commits no account id, route or hostname in the Worker's config", () => {
    const config = readFileSync(join(root, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    for (const key of ["account_id", "routes", "route", "zone_id", "zone_name", "custom_domain", "pattern"]) {
      expect(config).not.toContain(`"${key}"`);
    }
  });
});
