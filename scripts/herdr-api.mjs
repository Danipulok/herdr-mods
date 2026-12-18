#!/usr/bin/env node
// Writes scripts/herdr-api.json from the installed Herdr: what each module offered to mods exports (values only, as
// JavaScript imports them) and the accessibility roles, read from the herdr.d.ts and gpui-kit.d.ts Herdr generates in
// its app folder. scripts/check.mjs checks the mods against it where Herdr is not installed, in CI.
//
// Usage: node scripts/herdr-api.mjs (just api). Run after upgrading Herdr, and commit the result.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const env = globalThis.process.env;
const ROOT = join(dirname(new URL(import.meta.url).pathname), "..");
const home = env.HERDR_APP_HOME ?? join(env.XDG_CONFIG_HOME ?? join(env.HOME, ".config"), "herdr-app");
const version = execFileSync("herdr-app", ["--version"], { encoding: "utf8" }).trim().split(/\s+/)[1];
const VALUE = /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:function|const|let|var|class|enum|namespace)\s+([\w$]+)/;

const modules = {};
const add = (module, name) => (modules[module] ??= new Set()).add(name);

// herdr.d.ts is the `herdr` module itself, at the top level.
for (const line of readFileSync(join(home, "herdr.d.ts"), "utf8").split("\n")) {
  const m = line.match(VALUE);
  if (m) add("herdr", m[1]);
}

// gpui-kit.d.ts declares one block per module: `declare module "gpui-base" {` … `}`.
const kit = readFileSync(join(home, "gpui-kit.d.ts"), "utf8");
let current = null;
for (const line of kit.split("\n")) {
  const open = line.match(/^declare module "([^"]+)"/);
  if (open) { current = open[1]; modules[current] ??= new Set(); continue; }
  if (line.startsWith("}")) { current = null; continue; }
  const m = current && line.match(VALUE);
  if (m) add(current, m[1]);
}

const roleType = kit.match(/export type Role =([\s\S]*?);/);
if (!roleType) throw new Error("no `export type Role` in gpui-kit.d.ts");
const roles = [...roleType[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();

const out = {
  "herdr-app": version,
  modules: Object.fromEntries(Object.keys(modules).sort().map((k) => [k, [...modules[k]].sort()])),
  roles,
};
writeFileSync(join(ROOT, "scripts/herdr-api.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(`scripts/herdr-api.json: Herdr ${version}, ${Object.keys(modules).length} modules, ${roles.length} roles`);
