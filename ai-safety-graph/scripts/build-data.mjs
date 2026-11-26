#!/usr/bin/env node
// Parses data/ai-safety-research.md into data/graph.json and validates it.
// Usage: node ai-safety-graph/scripts/build-data.mjs   (zero dependencies)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..", "data", "ai-safety-research.md");
const OUT = join(here, "..", "data", "graph.json");

const TYPES = ["paper", "blog", "post"];
const DASH = /^[—–-]$/; // a lone dash means "not stated / not confirmed"
const errors = [];
const warnings = [];

// Split a table row on unescaped pipes, unescape "\|" and trim cells.
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const nullable = (v) => (v == null || v === "" || DASH.test(v.trim()) ? null : v.trim());

function nameFromUrl(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    if (u.hostname === "github.com" && parts.length >= 2) return `${parts[0]}/${parts[1]}`;
    if (u.hostname.endsWith("github.io") && parts.length) return parts[parts.length - 1];
    return u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function parseCode(raw) {
  const v = nullable(raw);
  if (!v) return null;
  if (/^https?:\/\/\S+$/.test(v)) return { name: nameFromUrl(v), url: v };
  const m = v.match(/^(.+?):\s*(https?:\/\/\S+)$/);
  if (m) return { name: m[1].trim(), url: m[2] };
  return { name: v, url: null };
}

const md = readFileSync(SRC, "utf8").split(/\r?\n/);

const nodes = [{ id: "root", level: 0, name: "AI Safety" }];
const links = [];
const subfields = new Map();
const topics = new Map();
const leaves = [];

const SUB_RE = /^###\s+([A-Z])\s*[—–-]\s*(.+?)\s*$/;
const TOPIC_RE = /^\s*[-*]\s+\*\*([A-Z]\d+)\s+(.+?):\*\*\s*(.*)$/;
const LEAF_RE = /^\|\s*([A-Z])(\d+)\.(\d+)\s*\|/;

let current = null; // current sub-field letter
let wantDesc = false;
let inTopics = false;

for (let ln = 0; ln < md.length; ln++) {
  const line = md[ln];
  const trimmed = line.trim();

  const sub = line.match(SUB_RE);
  if (sub) {
    const id = sub[1];
    const name = sub[2].replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (subfields.has(id)) errors.push(`Duplicate sub-field ${id} (line ${ln + 1})`);
    const node = { id, level: 1, name, description: "", parent: "root" };
    subfields.set(id, node);
    current = id;
    wantDesc = true;
    inTopics = false;
    continue;
  }
  // Any other heading closes the current sub-field.
  if (/^#{1,3}\s/.test(line)) { current = null; wantDesc = false; inTopics = false; continue; }
  if (!current) continue;

  if (wantDesc && trimmed) {
    wantDesc = false;
    if (!/^Topics:/i.test(trimmed) && !trimmed.startsWith("|")) {
      subfields.get(current).description = trimmed;
      continue;
    }
  }
  if (/^Topics:\s*$/i.test(trimmed)) { inTopics = true; continue; }

  if (inTopics) {
    const t = line.match(TOPIC_RE);
    if (t) {
      const [, id, name, desc] = t;
      if (topics.has(id)) errors.push(`Duplicate topic ${id} (line ${ln + 1})`);
      if (id[0] !== current) errors.push(`Topic ${id} listed under sub-field ${current} (line ${ln + 1})`);
      topics.set(id, { id, level: 2, name: name.trim(), description: desc.trim(), parent: id[0], subfield: id[0] });
      continue;
    }
    if (trimmed && !trimmed.startsWith("-")) inTopics = false;
  }

  const lf = line.match(LEAF_RE);
  if (lf) {
    const cells = splitRow(line);
    if (cells.length !== 10) {
      errors.push(`Line ${ln + 1}: expected 10 cells, got ${cells.length}`);
      continue;
    }
    const [id, title, authors, org, yr, type, summary, limits, code, url] = cells;
    const sf = lf[1];
    const topic = `${lf[1]}${lf[2]}`;
    leaves.push({
      _line: ln + 1,
      id, level: 3, parent: topic, subfield: sf, topic,
      title, authors,
      orgs: org.split("/").map((o) => o.trim()).filter(Boolean),
      year: /^\d{4}$/.test(yr) ? Number(yr) : yr,
      type: type.toLowerCase(),
      summary,
      limits: nullable(limits),
      code: parseCode(code),
      url,
    });
  }
}

// ---------- validation ----------
for (const t of topics.values()) {
  if (!subfields.has(t.subfield)) errors.push(`Topic ${t.id}: sub-field ${t.subfield} does not exist`);
}
const seenIds = new Set(["root", ...subfields.keys(), ...topics.keys()]);
const urlMap = new Map();
for (const l of leaves) {
  const where = `${l.id} (line ${l._line})`;
  if (seenIds.has(l.id)) errors.push(`Duplicate id ${where}`);
  seenIds.add(l.id);
  if (!topics.has(l.topic)) errors.push(`${where}: topic ${l.topic} does not exist`);
  if (!subfields.has(l.subfield)) errors.push(`${where}: sub-field ${l.subfield} does not exist`);
  if (!TYPES.includes(l.type)) errors.push(`${where}: invalid type "${l.type}"`);
  if (!Number.isInteger(l.year)) errors.push(`${where}: year "${l.year}" is not a 4-digit integer`);
  if (!/^https?:\/\//.test(l.url)) errors.push(`${where}: url "${l.url}" does not start with http`);
  if (!l.title) errors.push(`${where}: missing title`);
  if (!urlMap.has(l.url)) urlMap.set(l.url, []);
  urlMap.get(l.url).push(l.id);
}
for (const [url, ids] of urlMap) {
  if (ids.length > 1) warnings.push(`Duplicate URL ${url}: ${ids.join(", ")}`);
}
for (const s of subfields.values()) if (!s.description) warnings.push(`Sub-field ${s.id} has no description`);
for (const t of topics.values()) {
  if (!leaves.some((l) => l.topic === t.id)) warnings.push(`Topic ${t.id} has no leaves`);
}

// ---------- output ----------
const byNum = (a, b) => a.id.localeCompare(b.id, "en", { numeric: true });
for (const s of subfields.values()) { nodes.push(s); links.push({ source: "root", target: s.id }); }
for (const t of [...topics.values()].sort(byNum)) { nodes.push(t); links.push({ source: t.parent, target: t.id }); }
for (const l of leaves) {
  delete l._line;
  nodes.push(l);
  links.push({ source: l.parent, target: l.id });
}

// summary table
const pad = (s, n) => String(s).padEnd(n);
console.log(`\n${pad("Sub-field", 34)}${pad("Leaves", 8)}${pad("paper", 7)}${pad("blog", 6)}post`);
const tot = { all: 0, paper: 0, blog: 0, post: 0 };
for (const s of subfields.values()) {
  const ls = leaves.filter((l) => l.subfield === s.id);
  const c = (t) => ls.filter((l) => l.type === t).length;
  tot.all += ls.length; TYPES.forEach((t) => (tot[t] += c(t)));
  console.log(`${pad(`${s.id} ${s.name}`, 34)}${pad(ls.length, 8)}${pad(c("paper"), 7)}${pad(c("blog"), 6)}${c("post")}`);
}
console.log(`${pad("TOTAL", 34)}${pad(tot.all, 8)}${pad(tot.paper, 7)}${pad(tot.blog, 6)}${tot.post}`);
console.log(`\n${subfields.size} sub-fields, ${topics.size} topics, ${leaves.length} leaves ` +
  `(${tot.paper} paper / ${tot.blog} blog / ${tot.post} post), ${leaves.filter((l) => l.code).length} with code\n`);

warnings.forEach((w) => console.warn(`WARN  ${w}`));
if (errors.length) {
  errors.forEach((e) => console.error(`ERROR ${e}`));
  console.error(`\n${errors.length} error(s); graph.json NOT written.`);
  process.exit(1);
}

writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), nodes, links }, null, 2) + "\n");
console.log(`Wrote ${OUT}`);
