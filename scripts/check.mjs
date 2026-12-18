#!/usr/bin/env node
// Checks the mods without Herdr, so CI can run them on every pull request: each file parses, every import names
// something its module exports (Herdr's own modules through scripts/herdr-api.json), accessibility roles and the
// mods' own icons exist, `just deploy` copies every file a mod holds, the shared handoff.js copies match, and
// version.js agrees with the release manifest. `herdr-app check` (just lint) still is the one test that runs a mod.
//
// Usage: node scripts/check.mjs. Exits 1 on any problem. On GitHub Actions each problem is also an annotation on
// its line of the diff, and the run's summary lists the checks.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const ROOT = join(dirname(new URL(import.meta.url).pathname), "..");
const API_FILE = "scripts/herdr-api.json";
// What `just deploy` copies from a mod's folder.
const DEPLOYED = /(\.js|\.svg|\.mp3|^mod\.json)$/;
const env = globalThis.process.env;

const problems = [];
const checks = [];
const fail = (file, line, message) => problems.push({ file, line, message });
const check = (name, fn) => {
  const before = problems.length;
  fn();
  checks.push({ name, failed: problems.length - before });
};

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean)
  .filter((f) => existsSync(join(ROOT, f)));
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const mods = [...new Set(tracked.filter((f) => /^mods\/[^/]+\//.test(f)).map((f) => f.split("/")[1]))].sort();
const sources = tracked.filter((f) => f.startsWith("mods/") && f.endsWith(".js"));
const api = JSON.parse(read(API_FILE));

// The names a mod file exports: declarations, `export { a, b as c }`, `export default`.
function exportsOf(text) {
  const names = new Set();
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class)\s+([\w$]+)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export\s+(?:const|let|var)\s+([^\n;]+)/gm)) {
    // `export const a = 1, b = () => {}`: the names at the start and after each top-level comma.
    let depth = 0, start = 0;
    const decl = m[1];
    for (let i = 0; i <= decl.length; i++) {
      const c = decl[i];
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      else if ((c === "," && depth === 0) || i === decl.length) {
        const name = decl.slice(start, i).trim().match(/^([\w$]+)/);
        if (name) names.add(name[1]);
        start = i + 1;
      }
    }
  }
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  if (/^export\s+default\b/m.test(text)) names.add("default");
  return names;
}

// The source with strings, regular expressions and comments blanked to spaces (newlines and offsets kept), so names
// inside them are not read as code. A `/` after an operator or bracket starts a regular expression.
function code(text) {
  const out = text.split(""), n = text.length;
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "; };
  let i = 0, last = "";
  while (i < n) {
    const c = text[i], next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      blank(i, end < 0 ? n : end);
      i = end < 0 ? n : end;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      blank(i, end < 0 ? n : end + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === '"' || c === "'" || c === "`" || (c === "/" && /^$|[(,=:[!&|?{};]/.test(last))) {
      let j = i + 1, inClass = false;
      while (j < n) {
        const d = text[j];
        if (d === "\\") { j += 2; continue; }
        if (c === "/" && d === "[") inClass = true;
        else if (c === "/" && d === "]") inClass = false;
        else if (d === c && !inClass) break;
        else if (d === "\n" && c !== "`") break;
        j++;
      }
      blank(i + 1, Math.min(j, n));
      i = j + 1;
      last = "x";
    } else {
      if (!/\s/.test(c)) last = c;
      i++;
    }
  }
  return out.join("");
}

// Every static import of a file: where it is, what it names, from where.
function importsOf(text) {
  const out = [];
  for (const m of text.matchAll(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/gm)) {
    const clause = m[1], line = lineOf(text, m.index);
    const names = [];
    let namespace = null;
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) for (const part of braces[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (name) names.push(name);
    }
    const ns = clause.match(/\*\s+as\s+([\w$]+)/);
    if (ns) namespace = ns[1];
    const head = clause.replace(/\{[\s\S]*\}/, "").replace(/\*\s+as\s+[\w$]+/, "").replace(/,/g, "").trim();
    if (head) names.push("default");
    out.push({ line, from: m[2], names, namespace });
  }
  return out;
}

check("JSON files parse", () => {
  for (const f of tracked.filter((f) => f.endsWith(".json"))) {
    try { JSON.parse(read(f)); } catch (e) { fail(f, 1, `not valid JSON: ${e.message}`); }
  }
});

check("Mod files parse as ES modules", () => {
  for (const f of sources) {
    const r = spawnSync(globalThis.process.execPath, ["--input-type=module", "--check"], { input: read(f), encoding: "utf8" });
    if (r.status === 0) continue;
    const at = r.stderr.match(/\[stdin\]:(\d+)/);
    const message = r.stderr.split("\n").find((l) => /Error/.test(l)) ?? r.stderr.trim();
    fail(f, at ? Number(at[1]) : 1, message.trim());
  }
});

check("Imports name what their modules export", () => {
  const local = new Map(sources.map((f) => [f, exportsOf(read(f))]));
  for (const f of sources) {
    const text = read(f);
    for (const imp of importsOf(text)) {
      if (imp.from.startsWith(".")) {
        const target = normalize(join(dirname(f), imp.from));
        if (!local.has(target)) { fail(f, imp.line, `\`${imp.from}\` is not a file of this repository`); continue; }
        if (dirname(target) !== dirname(f)) fail(f, imp.line, `\`${imp.from}\` is outside this mod's folder, and \`just deploy\` copies each mod on its own`);
        for (const name of imp.names) if (!local.get(target).has(name)) fail(f, imp.line, `\`${name}\` is not exported by \`${imp.from}\``);
        continue;
      }
      const known = api.modules[imp.from];
      if (!known) { fail(f, imp.line, `\`${imp.from}\` is not a module Herdr ${api["herdr-app"]} offers mods`); continue; }
      for (const name of imp.names) {
        if (!known.includes(name)) fail(f, imp.line, `\`${name}\` is not exported by \`${imp.from}\` in Herdr ${api["herdr-app"]}; if a newer Herdr has it, refresh ${API_FILE} with \`just api\``);
      }
      if (!imp.namespace) continue;
      // `import * as herdr from "herdr"`: each `herdr.name` it reads.
      const seen = new Set(), bare = code(text);
      for (const m of bare.matchAll(new RegExp(`(?<![\\w$.])${imp.namespace}\\.([\\w$]+)`, "g"))) {
        if (known.includes(m[1]) || seen.has(m[1])) continue;
        seen.add(m[1]);
        fail(f, lineOf(text, m.index), `\`${imp.namespace}.${m[1]}\` is not exported by \`${imp.from}\` in Herdr ${api["herdr-app"]}`);
      }
    }
  }
});

check("Accessibility roles are Herdr's", () => {
  // An unknown role throws when the element renders, so the view shows an error banner instead.
  for (const f of sources) {
    const text = read(f);
    for (const m of text.matchAll(/\.role\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
      if (!api.roles.includes(m[1])) {
        const near = api.roles.find((r) => r.replace(/_/g, "") === m[1].replace(/[_-]/g, "").toLowerCase());
        fail(f, lineOf(text, m.index), `\`${m[1]}\` is not an accessibility role${near ? `; did you mean \`${near}\`?` : ""} (the Role type in gpui-kit.d.ts)`);
      }
    }
  }
});

check("The mods' own icons and sounds exist", () => {
  // Only paths into this repository's mods; Herdr's shipped mods (mods/workspace-chrome/…) are not here.
  for (const f of sources) {
    const text = read(f);
    for (const m of text.matchAll(/["'`](mods\/([\w-]+)\/[^"'`$]+\.(?:svg|png|mp3))["'`]/g)) {
      if (mods.includes(m[2]) && !tracked.includes(m[1])) fail(f, lineOf(text, m.index), `\`${m[1]}\` is not in the repository`);
    }
  }
});

check("Each mod has what Herdr loads, and `just deploy` copies all of it", () => {
  for (const mod of mods) {
    const files = tracked.filter((f) => f.startsWith(`mods/${mod}/`));
    for (const need of ["mod.json", "main.js"]) if (!files.includes(`mods/${mod}/${need}`)) fail(`mods/${mod}`, 1, `no ${need}`);
    for (const f of files) {
      const rest = f.slice(`mods/${mod}/`.length);
      if (rest.includes("/")) fail(f, 1, "in a subfolder, which `just deploy` does not copy");
      else if (!DEPLOYED.test(rest)) fail(f, 1, "`just deploy` copies only .js, .svg, .mp3 and mod.json, so it would not reach Herdr");
    }
    const manifest = `mods/${mod}/mod.json`;
    if (files.includes(manifest)) {
      try {
        if (typeof JSON.parse(read(manifest)).title !== "string") fail(manifest, 1, "no `title`");
      } catch { /* reported by the JSON check */ }
    }
  }
});

check("handoff.js is the same in every mod", () => {
  const copies = tracked.filter((f) => /^mods\/[^/]+\/handoff\.js$/.test(f));
  const [first, ...rest] = copies;
  for (const f of rest) if (read(f) !== read(first)) fail(f, 1, `differs from ${first}; the mods share it, so change every copy`);
});

check("version.js matches the release manifest", () => {
  const manifest = JSON.parse(read(".release-please-manifest.json"))["."];
  const version = read("mods/folders/version.js").match(/VERSION = "([^"]+)"/)?.[1];
  if (version !== manifest) fail("mods/folders/version.js", 1, `VERSION is ${version}, .release-please-manifest.json says ${manifest}`);
});

// Local runs only: a Herdr newer than the snapshot may offer more.
if (!env.CI) {
  const r = spawnSync("herdr-app", ["--version"], { encoding: "utf8" });
  const installed = r.status === 0 ? r.stdout.trim().split(/\s+/)[1] : null;
  if (installed && installed !== api["herdr-app"]) console.log(`note: ${API_FILE} is from Herdr ${api["herdr-app"]}, this machine has ${installed}; \`just api\` refreshes it`);
}

for (const p of problems) {
  console.log(`${p.file}:${p.line}: ${p.message}`);
  if (env.GITHUB_ACTIONS) console.log(`::error file=${p.file},line=${p.line}::${p.message.replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
}
for (const c of checks) console.log(`${c.failed ? "FAIL" : "ok  "} ${c.name}${c.failed ? ` (${c.failed})` : ""}`);
if (env.GITHUB_STEP_SUMMARY) {
  const rows = checks.map((c) => `| ${c.failed ? "❌" : "✅"} | ${c.name} | ${c.failed || ""} |`).join("\n");
  const list = problems.map((p) => `- \`${p.file}:${p.line}\` ${p.message}`).join("\n");
  appendFileSync(env.GITHUB_STEP_SUMMARY, `### Mod checks\n\nAgainst Herdr ${api["herdr-app"]}'s API (\`${API_FILE}\`).\n\n| | Check | Problems |\n|---|---|---|\n${rows}\n${list ? `\n${list}\n` : ""}`);
}
globalThis.process.exit(problems.length ? 1 : 0);
