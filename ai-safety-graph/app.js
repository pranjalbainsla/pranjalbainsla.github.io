// AI Safety Research Graph — radial force-directed hierarchy built from data/graph.json.
import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm";

const RADIUS = [0, 150, 400, 520]; // ring radius per level
const NODE_R = [36, 20, 11, 5]; // node radius per level
const LEAF_LABEL_K = 1.8; // zoom level past which leaf labels show
const TYPES = ["paper", "blog", "post"];
const HIDE_DELAY = 220;

// paper = circle, blog = rounded square, post = diamond
const roundedSquare = {
  draw(ctx, size) {
    const s = Math.sqrt(size), h = s / 2, r = s * 0.28;
    ctx.moveTo(-h + r, -h);
    ctx.lineTo(h - r, -h); ctx.arcTo(h, -h, h, -h + r, r);
    ctx.lineTo(h, h - r); ctx.arcTo(h, h, h - r, h, r);
    ctx.lineTo(-h + r, h); ctx.arcTo(-h, h, -h, h - r, r);
    ctx.lineTo(-h, -h + r); ctx.arcTo(-h, -h, -h + r, -h, r);
    ctx.closePath();
  },
};
const SHAPE = { paper: d3.symbolCircle, blog: roundedSquare, post: d3.symbolDiamond };
const SIZE = { paper: 85, blog: 72, post: 100 };
const symbolPath = (type, scale = 1) => d3.symbol(SHAPE[type], SIZE[type] * scale)();

// ---------- tiny DOM helper (textContent only, never innerHTML with data) ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const $ = (id) => document.getElementById(id);
const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

// ---------- data ----------
let data;
try {
  const res = await fetch("data/graph.json");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  data = await res.json();
} catch (err) {
  document.body.append(h("p", { class: "error" }, `Could not load data/graph.json (${err.message}). Serve this folder over http, e.g. python3 -m http.server.`));
  throw err;
}

const nodes = data.nodes;
const byId = new Map(nodes.map((n) => [n.id, n]));
const root = byId.get("root");
const byNum = (a, b) => a.id.localeCompare(b.id, "en", { numeric: true });
nodes.forEach((n) => (n.children = []));
nodes.forEach((n) => n.parent && byId.get(n.parent).children.push(n));
nodes.forEach((n) => n.level === 2 && n.children.sort(byNum));
nodes.forEach((n) => n.level === 1 && n.children.sort(byNum));

const order = []; // depth-first: root, I, I1, I1.1, …
(function walk(n) { order.push(n); n.children.forEach(walk); })(root);
const leaves = order.filter((n) => n.level === 3);
const subfields = order.filter((n) => n.level === 1);
const topics = order.filter((n) => n.level === 2);

function countLeaves(n) { return (n.leafCount = n.level === 3 ? 1 : n.children.reduce((s, c) => s + countLeaves(c), 0)); }
countLeaves(root);
const ancestors = (n) => { const out = []; while (n.parent) { n = byId.get(n.parent); out.push(n); } return out; };
const descendants = (n) => { const out = []; (function w(m) { m.children.forEach((c) => { out.push(c); w(c); }); })(n); return out; };
const sfOf = (n) => (n.level === 1 ? n.id : n.subfield);
const sfClass = (n) => (sfOf(n) ? `sf-${sfOf(n)}` : "");

for (const l of leaves) {
  l._title = l.title.toLowerCase();
  l._hay = [l.title, l.authors, l.orgs.join(" ")].join(" | ").toLowerCase();
}

// Seed positions on the rings, in depth-first angular order, so the layout starts untangled.
leaves.forEach((l, i) => {
  const a = ((i + 0.5) / leaves.length) * 2 * Math.PI - Math.PI / 2;
  l.x = RADIUS[3] * Math.cos(a);
  l.y = RADIUS[3] * Math.sin(a);
});
for (const n of [...topics, ...subfields]) {
  const ls = descendants(n).filter((d) => d.level === 3);
  const a = Math.atan2(d3.mean(ls, (d) => d.y), d3.mean(ls, (d) => d.x));
  n.x = RADIUS[n.level] * Math.cos(a);
  n.y = RADIUS[n.level] * Math.sin(a);
}
root.x = root.y = root.fx = root.fy = 0;

const allLinks = order.filter((n) => n.parent).map((n) => ({ source: byId.get(n.parent), target: n }));

// ---------- state ----------
const years = d3.extent(leaves, (d) => d.year);
const orgCounts = d3.rollup(leaves.flatMap((l) => l.orgs), (v) => v.length, (o) => o);
const allOrgs = [...orgCounts.keys()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
const filters = {
  subfields: new Set(subfields.map((s) => s.id)),
  types: new Set(TYPES),
  yearMin: years[0],
  yearMax: years[1],
  orgs: new Set(), // empty = all
  hasCode: false,
};
const collapsed = new Set();
let matches = new Set();
let cardNode = null;
let hideTimer = null;
let lastPointer = "mouse";
let pointerFocus = false;

const passes = (l) =>
  filters.subfields.has(l.subfield) &&
  filters.types.has(l.type) &&
  l.year >= filters.yearMin && l.year <= filters.yearMax &&
  (filters.orgs.size === 0 || l.orgs.some((o) => filters.orgs.has(o))) &&
  (!filters.hasCode || l.code != null);

// ---------- svg ----------
const svg = d3.select("#graph");
const viewport = svg.append("g");
const linkLayer = viewport.append("g").attr("class", "links");
const nodeLayer = viewport.append("g").attr("class", "nodes");
const labelLayer = viewport.append("g").attr("class", "labels");
let linkSel = linkLayer.selectAll("line");
let nodeSel = nodeLayer.selectAll("g.node");
let labelSel = labelLayer.selectAll("text");
let leafLabelSel = nodeSel.select("text");

const zoom = d3.zoom()
  .scaleExtent([0.2, 8])
  .on("zoom", (e) => {
    viewport.attr("transform", e.transform);
    svg.classed("show-leaf-labels", e.transform.k >= LEAF_LABEL_K);
    if (e.sourceEvent && cardNode && e.sourceEvent.type !== "wheel") hideCard();
  });
svg.call(zoom).on("dblclick.zoom", null);
svg.on("click", (e) => {
  if (!e.target.closest(".node")) { hideCard(); closeResults(); }
});

const sim = d3.forceSimulation()
  .force("link", d3.forceLink().distance((l) => [0, 150, 245, 70][l.target.level]).strength((l) => (l.target.level === 3 ? 0.9 : 0.6)))
  .force("charge", d3.forceManyBody().strength((d) => [-700, -380, -170, -26][d.level]).distanceMax(420))
  .force("radial", d3.forceRadial((d) => RADIUS[d.level], 0, 0).strength((d) => [1, 0.9, 0.8, 0.35][d.level]))
  .force("collide", d3.forceCollide((d) => NODE_R[d.level] + (d.level === 3 ? 2.6 : 7)).iterations(2))
  .on("tick", ticked)
  .stop();

function visibleNodes() {
  const out = [];
  (function walk(n) { out.push(n); if (!collapsed.has(n.id)) n.children.forEach(walk); })(root);
  return out;
}

function updateGraph() {
  const vis = visibleNodes();
  const visIds = new Set(vis.map((n) => n.id));
  const visLinks = allLinks.filter((l) => visIds.has(l.target.id));

  linkSel = linkLayer.selectAll("line").data(visLinks, (l) => l.target.id)
    .join((enter) => enter.append("line").attr("class", (l) => `link to-l${l.target.level} ${sfClass(l.target)}`));

  nodeSel = nodeLayer.selectAll("g.node").data(vis, (d) => d.id).join(enterNode).order();
  nodeSel.classed("collapsed", (d) => collapsed.has(d.id))
    .attr("aria-expanded", (d) => (d.level === 1 || d.level === 2 ? String(!collapsed.has(d.id)) : null));
  leafLabelSel = nodeSel.filter((d) => d.level === 3).select("text.leaf-label");

  labelSel = labelLayer.selectAll("text").data(vis.filter((d) => d.level === 1 || d.level === 2), (d) => d.id)
    .join((enter) => enter.append("text").attr("class", (d) => `label l${d.level} ${sfClass(d)}`));
  labelSel.classed("collapsed", (d) => collapsed.has(d.id)).each(function (d) {
    const extra = collapsed.has(d.id) ? ` (+${d.leafCount})` : "";
    if (d.level === 2) { this.textContent = truncate(d.name, 30) + extra; return; }
    // sub-field names wrap onto two lines so they stay compact near the centre
    this.textContent = "";
    wrapName(d.name + extra).forEach((line, i) => {
      const t = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      t.setAttribute("x", 0);
      t.setAttribute("dy", i ? "1.15em" : 0);
      t.textContent = line;
      this.append(t);
    });
  });

  sim.nodes(vis);
  sim.force("link").links(visLinks);
  applyFilters();
  applySearchClasses();
}

function enterNode(enter) {
  const g = enter.append("g")
    .attr("class", (d) => `node ${["root", "subfield", "topic", "leaf"][d.level]} ${sfClass(d)}`)
    .attr("tabindex", 0)
    .attr("role", (d) => (d.level === 3 ? "link" : "button"))
    .attr("aria-label", (d) => (d.level === 3 ? d.title : `${d.name}, ${d.leafCount} resources`));

  g.filter((d) => d.level === 3 && d.code).append("circle").attr("class", "code-ring").attr("r", 8.6);
  g.filter((d) => d.level === 3).append("path").attr("class", "shape").attr("d", (d) => symbolPath(d.type));
  g.filter((d) => d.level < 3).append("circle").attr("class", "shape").attr("r", (d) => NODE_R[d.level]);
  g.filter((d) => d.level === 0).append("text").attr("class", "root-label").text((d) => d.name);
  g.filter((d) => d.level === 3).append("text").attr("class", "leaf-label").text((d) => truncate(d.title, 46));

  g.on("pointerdown", (e) => { lastPointer = e.pointerType || "mouse"; pointerFocus = true; setTimeout(() => (pointerFocus = false), 0); })
    .on("pointerenter", (e, d) => {
      if (e.pointerType === "touch") return;
      cancelHide();
      highlight(d);
      showCard(d, { x: e.clientX, y: e.clientY });
    })
    .on("pointerleave", (e) => { if (e.pointerType !== "touch") scheduleHide(); })
    .on("click", (e, d) => {
      e.stopPropagation();
      if (lastPointer === "touch" && cardNode !== d) {
        highlight(d);
        showCard(d, { x: e.clientX, y: e.clientY });
        return;
      }
      lastPointer = "mouse";
      activate(d);
    })
    .on("focus", (e, d) => {
      if (pointerFocus) return;
      cancelHide();
      highlight(d);
      showCard(d, nodeScreenPos(d));
    })
    .on("blur", () => scheduleHide())
    .on("keydown", (e, d) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(d); }
    });
  return g;
}

function wrapName(name, max = 18) {
  if (name.length <= max) return [name];
  const mid = name.length / 2;
  let best = -1;
  for (let i = 0; i < name.length; i++) if (name[i] === " " && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? [name] : [name.slice(0, best), name.slice(best + 1)];
}

function ticked() {
  linkSel.attr("x1", (l) => l.source.x).attr("y1", (l) => l.source.y).attr("x2", (l) => l.target.x).attr("y2", (l) => l.target.y);
  nodeSel.attr("transform", (d) => `translate(${d.x},${d.y})`);
  labelSel.attr("transform", labelTransform).attr("text-anchor", labelAnchor).attr("x", labelX).attr("y", (d) => (d.level === 1 ? NODE_R[1] + 15 : 0));
  leafLabelSel.each(function (d) {
    const a = Math.atan2(d.y, d.x), right = Math.cos(a) >= 0, deg = (a * 180) / Math.PI;
    this.setAttribute("transform", `rotate(${right ? deg : deg + 180})`);
    this.setAttribute("text-anchor", right ? "start" : "end");
    this.setAttribute("x", right ? 9 : -9);
  });
}
// Sub-field labels sit under the node; topic labels run radially inward so they never collide with leaves.
function labelTransform(d) {
  if (d.level === 1) return `translate(${d.x},${d.y})`;
  const a = Math.atan2(d.y, d.x), deg = (a * 180) / Math.PI;
  return `translate(${d.x},${d.y}) rotate(${Math.cos(a) >= 0 ? deg : deg + 180})`;
}
function labelAnchor(d) {
  if (d.level === 1) return "middle";
  return Math.cos(Math.atan2(d.y, d.x)) >= 0 ? "end" : "start";
}
function labelX(d) {
  if (d.level === 1) return 0;
  const off = NODE_R[2] + 5;
  return Math.cos(Math.atan2(d.y, d.x)) >= 0 ? -off : off;
}

// ---------- view helpers ----------
const size = () => [svg.node().clientWidth, svg.node().clientHeight];

function fit(list, { duration = 750, maxK = 3.2, pad = 70 } = {}) {
  const pts = list.filter((n) => n.x != null);
  if (!pts.length) return Promise.resolve();
  const [w, hgt] = size();
  const x0 = d3.min(pts, (n) => n.x) - pad, x1 = d3.max(pts, (n) => n.x) + pad;
  const y0 = d3.min(pts, (n) => n.y) - pad, y1 = d3.max(pts, (n) => n.y) + pad;
  const k = Math.min(maxK, 0.95 * Math.min(w / (x1 - x0), hgt / (y1 - y0)));
  const t = d3.zoomIdentity.translate(w / 2, hgt / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  if (!duration) { svg.call(zoom.transform, t); return Promise.resolve(); }
  return svg.transition().duration(duration).call(zoom.transform, t).end().catch(() => {});
}

function zoomToNode(d, k = 2.6) {
  const [w, hgt] = size();
  const t = d3.zoomIdentity.translate(w / 2, hgt / 2).scale(k).translate(-d.x, -d.y);
  return svg.transition().duration(750).call(zoom.transform, t).end().catch(() => {});
}

function nodeScreenPos(d) {
  const t = d3.zoomTransform(svg.node()), box = svg.node().getBoundingClientRect();
  return { x: box.left + t.applyX(d.x) + NODE_R[d.level] * t.k, y: box.top + t.applyY(d.y) };
}

function resetView() {
  hideCard();
  fit(visibleNodes(), { maxK: 1.6 });
}

function activate(d) {
  if (d.level === 3) window.open(d.url, "_blank", "noopener");
  else if (d.level === 0) resetView();
  else toggle(d);
}

function toggle(d) {
  const wasCollapsed = collapsed.has(d.id);
  if (wasCollapsed) collapsed.delete(d.id); else collapsed.add(d.id);
  hideCard();
  updateGraph();
  sim.alpha(0.3).restart();
  const vis = new Set(visibleNodes().map((n) => n.id));
  if (wasCollapsed) fit([d, ...descendants(d).filter((n) => vis.has(n.id))]);
  else {
    const p = byId.get(d.parent);
    fit([p, ...descendants(p).filter((n) => vis.has(n.id))], { maxK: 2.4 });
  }
}

function expandTo(d) {
  let changed = false;
  for (const a of ancestors(d)) if (collapsed.delete(a.id)) changed = true;
  if (changed) { updateGraph(); sim.alpha(0.2).restart(); }
}

async function focusNode(d, { setHash = true } = {}) {
  expandTo(d);
  closeResults();
  if (narrow.matches) setSidebar(false);
  if (setHash) history.replaceState(null, "", `#${d.id}`);
  await zoomToNode(d, d.level === 3 ? 2 : d.level === 2 ? 1.6 : 1.2);
  highlight(d);
  showCard(d, nodeScreenPos(d));
}

// ---------- sidebar ----------
const narrow = window.matchMedia("(max-width: 640px)");
const sidebarBtn = $("sidebar-toggle");
const sidebarOpen = () => !document.body.classList.contains("sidebar-closed");
function setSidebar(open) {
  document.body.classList.toggle("sidebar-closed", !open);
  sidebarBtn.setAttribute("aria-expanded", String(open));
}
setSidebar(sidebarOpen());
sidebarBtn.addEventListener("click", () => { hideCard(); setSidebar(!sidebarOpen()); });

// When the graph area changes size (sidebar or window), keep the same point centred.
let lastSize = null;
new ResizeObserver(() => {
  const [w, hgt] = size();
  if (lastSize && (w !== lastSize[0] || hgt !== lastSize[1])) {
    const t = d3.zoomTransform(svg.node());
    const moved = d3.zoomIdentity.translate(t.x + (w - lastSize[0]) / 2, t.y + (hgt - lastSize[1]) / 2).scale(t.k);
    svg.interrupt().call(zoom.transform, moved);
  }
  lastSize = [w, hgt];
}).observe(svg.node());

// ---------- highlight ----------
function highlight(d) {
  const lit = new Set([d, ...ancestors(d), ...descendants(d)].map((n) => n.id));
  svg.classed("hovering", true);
  nodeSel.classed("lit", (n) => lit.has(n.id)).classed("hover", (n) => n === d);
  linkSel.classed("lit", (l) => lit.has(l.source.id) && lit.has(l.target.id));
  labelSel.classed("lit", (n) => lit.has(n.id));
}
function clearHighlight() {
  svg.classed("hovering", false);
  nodeSel.classed("lit", false).classed("hover", false);
  linkSel.classed("lit", false);
  labelSel.classed("lit", false);
}

// ---------- hover card ----------
const card = $("card");
card.addEventListener("pointerenter", cancelHide);
card.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") scheduleHide(); });
card.addEventListener("focusin", cancelHide);
card.addEventListener("focusout", scheduleHide);

function scheduleHide() { cancelHide(); hideTimer = setTimeout(hideCard, HIDE_DELAY); }
function cancelHide() { clearTimeout(hideTimer); hideTimer = null; }
function hideCard() {
  cancelHide();
  if (card.hidden && !cardNode) return;
  card.hidden = true;
  cardNode = null;
  clearHighlight();
}

const pill = (text, cls = "", title) => h("span", { class: `pill ${cls}`, title: title || text }, text);

function cardContent(d) {
  const sf = sfOf(d) && byId.get(sfOf(d));
  const closeBtn = h("button", { class: "close", type: "button", "aria-label": "Close card", onclick: (e) => { e.stopPropagation(); hideCard(); } }, "✕");

  if (d.level === 3) {
    const tp = byId.get(d.topic);
    const tapHint = lastPointer === "touch" ? "Tap the node again to open ↗" : "Click to open ↗";
    return [
      closeBtn,
      h("h3", {}, h("a", { href: d.url, target: "_blank", rel: "noopener noreferrer" }, d.title)),
      h("p", { class: "meta" }, [d.authors, d.orgs.join(", "), d.year].join(" · ")),
      h("div", { class: "pills" },
        pill(sf.name, `sf ${sfClass(d)}`),
        pill(`${tp.id} ${truncate(tp.name, 30)}`, "", `${tp.id} ${tp.name}`),
        pill(d.type, "type"),
        d.orgs.map((o) => pill(o)),
        pill(String(d.year))),
      h("p", {}, d.summary),
      h("p", { class: "sect" }, "Limitations & future work"),
      d.limits ? h("p", {}, d.limits) : h("p", { class: "na" }, "Not stated by authors (or not verified)"),
      d.code && h("p", { class: "sect" }, "Code / artifacts"),
      d.code && h("p", {},
        d.code.url
          ? h("a", { class: "code", href: d.code.url, target: "_blank", rel: "noopener noreferrer" }, h("span", { class: "ico", "aria-hidden": "true" }, "</>"), d.code.name)
          : h("span", { class: "code" }, h("span", { class: "ico", "aria-hidden": "true" }, "</>"), d.code.name)),
      h("div", { class: "foot" }, h("span", {}, tapHint), h("a", { href: `#${d.id}`, title: "Permalink to this resource" }, `#${d.id}`)),
    ];
  }

  const isCollapsed = collapsed.has(d.id);
  const kids = d.level === 0 ? `${subfields.length} sub-fields · ${topics.length} topics` : d.level === 1 ? `${d.children.length} topics` : null;
  const pass = (d.level === 3 ? [d] : descendants(d).filter((n) => n.level === 3)).filter(passes).length;
  const action = d.level === 0 ? "Click to reset the view" : `Click to ${isCollapsed ? "expand" : "collapse"}`;
  return [
    closeBtn,
    h("h3", {}, d.level === 2 ? `${d.id} · ${d.name}` : d.name),
    sf && d.level === 2 && h("div", { class: "pills" }, pill(sf.name, `sf ${sfClass(d)}`)),
    h("p", {}, d.description || "A hierarchical map of AI safety research: papers, lab blogs and forum posts, grouped by sub-field and topic."),
    h("p", { class: "meta" },
      h("span", { class: "count" }, `${d.leafCount} resources`),
      kids ? ` · ${kids}` : "",
      pass !== d.leafCount ? ` · ${pass} match filters` : ""),
    h("div", { class: "foot" }, h("span", {}, action), d.level > 0 ? h("a", { href: `#${d.id}` }, `#${d.id}`) : ""),
  ];
}

function showCard(d, at) {
  cancelHide();
  cardNode = d;
  card.className = `card ${sfClass(d)}`;
  card.replaceChildren(...cardContent(d).flat().filter(Boolean));
  card.hidden = false;
  card.scrollTop = 0;
  if (window.matchMedia("(max-width: 640px)").matches) { card.style.left = card.style.top = ""; return; }
  const gap = 16, m = 8;
  const { width: w, height: hgt } = card.getBoundingClientRect();
  let x = at.x + gap, y = at.y + gap;
  if (x + w > innerWidth - m) x = at.x - gap - w;
  if (y + hgt > innerHeight - m) y = innerHeight - m - hgt;
  card.style.left = `${Math.max(m, Math.min(x, innerWidth - m - w))}px`;
  card.style.top = `${Math.max(m, y)}px`;
}

// ---------- filters ----------
function applyFilters() {
  const ok = new Set(leaves.filter(passes).map((l) => l.id));
  nodeSel.classed("filtered", (d) => d.level === 3 && !ok.has(d.id))
    .classed("empty", (d) => (d.level === 1 || d.level === 2) && !descendants(d).some((n) => ok.has(n.id)));
  linkSel.classed("filtered", (l) => (l.target.level === 3 ? !ok.has(l.target.id) : l.target.level > 0 && !descendants(l.target).some((n) => ok.has(n.id))));
  labelSel.classed("empty", (d) => !descendants(d).some((n) => ok.has(n.id)));
  $("stats").textContent = `${leaves.length} resources · ${topics.length} topics · ${subfields.length} sub-fields` +
    (ok.size === leaves.length ? "" : ` · ${ok.size} shown`);
}

function renderChecks() {
  const countBy = (key) => d3.rollup(leaves, (v) => v.length, key);
  const sfCounts = countBy((l) => l.subfield), typeCounts = countBy((l) => l.type);

  const check = (label, checked, onchange, extra = {}) =>
    h("label", {}, h("input", { type: "checkbox", checked, onchange: (e) => onchange(e.target.checked), ...extra }), ...label);

  const setToggle = (set, key) => (on) => { if (on) set.add(key); else set.delete(key); applyFilters(); };

  $("f-subfields").replaceChildren(...subfields.map((s) =>
    check([h("span", { class: `sw ${sfClass(s)}` }), s.name, h("span", { class: "n" }, sfCounts.get(s.id))], true, setToggle(filters.subfields, s.id))));
  $("f-types").replaceChildren(...TYPES.map((t) =>
    check([t, h("span", { class: "n" }, typeCounts.get(t) || 0)], true, setToggle(filters.types, t))));
  $("f-orgs").replaceChildren(...allOrgs.map((o) =>
    check([o, h("span", { class: "n" }, orgCounts.get(o))], false, setToggle(filters.orgs, o))));
}

function buildFilters() {
  renderChecks();

  const yMin = $("f-year-min"), yMax = $("f-year-max"), out = $("f-year-out");
  for (const el of [yMin, yMax]) { el.min = years[0]; el.max = years[1]; el.step = 1; }
  yMin.value = years[0]; yMax.value = years[1];
  const syncYears = (e) => {
    let a = +yMin.value, b = +yMax.value;
    if (a > b) { if (e?.target === yMin) b = a; else a = b; yMin.value = a; yMax.value = b; }
    filters.yearMin = a; filters.yearMax = b;
    out.textContent = `${a} – ${b}`;
    yMin.setAttribute("aria-valuetext", `from ${a}`);
    yMax.setAttribute("aria-valuetext", `to ${b}`);
    applyFilters();
  };
  yMin.addEventListener("input", syncYears);
  yMax.addEventListener("input", syncYears);
  out.textContent = `${years[0]} – ${years[1]}`;

  $("f-code").addEventListener("change", (e) => { filters.hasCode = e.target.checked; applyFilters(); });

  $("filters-clear").addEventListener("click", () => {
    filters.subfields = new Set(subfields.map((s) => s.id));
    filters.types = new Set(TYPES);
    filters.orgs = new Set();
    filters.hasCode = false;
    $("f-code").checked = false;
    yMin.value = years[0]; yMax.value = years[1];
    renderChecks();
    syncYears();
  });

}

// ---------- legend ----------
function buildLegend() {
  const ns = "http://www.w3.org/2000/svg";
  const icon = (type, ring) => {
    const s = document.createElementNS(ns, "svg");
    s.setAttribute("width", "14"); s.setAttribute("height", "14"); s.setAttribute("viewBox", "-7 -7 14 14");
    s.setAttribute("aria-hidden", "true");
    if (ring) {
      const c = document.createElementNS(ns, "circle"); c.setAttribute("class", "ring"); c.setAttribute("r", "6"); s.append(c);
      const p = document.createElementNS(ns, "circle"); p.setAttribute("class", "s"); p.setAttribute("r", "3"); s.append(p);
    } else {
      const p = document.createElementNS(ns, "path"); p.setAttribute("d", symbolPath(type, 1.2)); s.append(p);
    }
    return s;
  };
  $("legend").replaceChildren(
    h("h2", {}, "Sub-fields"),
    ...subfields.map((s) => h("span", { class: `item ${sfClass(s)}` }, h("span", { class: "sw" }), s.name)),
    h("div", { class: "types" },
      ...TYPES.map((t) => h("span", { class: "item" }, icon(t), t)),
      h("span", { class: "item" }, icon(null, true), "has code")),
    h("p", { class: "hint" }, "Click a topic to collapse · scroll to zoom"),
  );
}

// ---------- search ----------
const input = $("search"), results = $("results");
let resultList = [], selected = 0;

function subseqScore(hay, t) {
  if (t.length < 3) return -1;
  let best = -1;
  for (let s = hay.indexOf(t[0]); s >= 0; s = hay.indexOf(t[0], s + 1)) {
    let j = s, k = 0;
    for (; j < hay.length && k < t.length; j++) if (hay[j] === t[k]) k++;
    if (k === t.length) {
      const span = j - s;
      if (span <= t.length * 2) best = Math.max(best, (4 * t.length) / span);
    }
  }
  return best;
}
function score(l, tokens) {
  let s = 0;
  for (const t of tokens) {
    const i = l._hay.indexOf(t);
    if (i >= 0) s += 10 + (l._title.includes(t) ? 5 : 0) + (i === 0 || /[^a-z0-9]/.test(l._hay[i - 1]) ? 3 : 0);
    else {
      const f = subseqScore(l._hay, t);
      if (f < 0) return 0;
      s += f;
    }
  }
  return s;
}

function runSearch() {
  const q = input.value.trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    matches = new Set(); resultList = [];
    applySearchClasses(); closeResults();
    return;
  }
  resultList = leaves.map((l) => [l, score(l, tokens)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([l]) => l);
  matches = new Set(resultList.map((l) => l.id));
  selected = 0;
  applySearchClasses();
  renderResults();
}

function applySearchClasses() {
  svg.classed("searching", input.value.trim().length > 0);
  nodeSel.classed("match", (d) => matches.has(d.id));
}

function renderResults() {
  const shown = resultList.slice(0, 8);
  results.replaceChildren(
    ...(shown.length
      ? shown.map((l, i) => h("li", {
          role: "option", id: `r-${i}`, class: sfClass(l), "aria-selected": String(i === selected),
          onpointerdown: (e) => e.preventDefault(),
          onclick: () => pick(l),
        }, h("span", { class: "dot" }), h("span", { class: "t" }, l.title), h("span", { class: "m" }, `${l.id} · ${l.authors} · ${l.orgs.join(", ")} · ${l.year}`)))
      : [h("li", { class: "empty-msg" }, "No matches")]),
    resultList.length > 8 ? h("li", { class: "empty-msg" }, `+${resultList.length - 8} more highlighted in the graph`) : "",
  );
  results.hidden = false;
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-activedescendant", shown.length ? `r-${selected}` : "");
}
function closeResults() {
  results.hidden = true;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}
function pick(l) { focusNode(l); }

input.addEventListener("input", runSearch);
input.addEventListener("focus", () => resultList.length && renderResults());
input.addEventListener("blur", () => setTimeout(closeResults, 120));
input.addEventListener("keydown", (e) => {
  const n = Math.min(resultList.length, 8);
  if (e.key === "ArrowDown" && n) { e.preventDefault(); selected = (selected + 1) % n; renderResults(); }
  else if (e.key === "ArrowUp" && n) { e.preventDefault(); selected = (selected + n - 1) % n; renderResults(); }
  else if (e.key === "Enter" && n) { e.preventDefault(); pick(resultList[selected]); input.blur(); }
  else if (e.key === "Escape") {
    if (!results.hidden) closeResults();
    else { input.value = ""; runSearch(); }
    e.stopPropagation();
  }
});

// ---------- global keys, deep links ----------
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideCard();
    if (narrow.matches && sidebarOpen()) { setSidebar(false); sidebarBtn.focus(); }
  }
  if (e.key === "[" && document.activeElement !== input && !e.metaKey && !e.ctrlKey) sidebarBtn.click();
  if (e.key === "/" && document.activeElement !== input && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setSidebar(true); input.focus(); }
});
$("reset").addEventListener("click", resetView);

function openHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  const d = id && byId.get(id);
  if (d && d !== root) focusNode(d, { setHash: false });
}
window.addEventListener("hashchange", openHash);

// ---------- boot ----------
buildFilters();
buildLegend();
updateGraph();
sim.alpha(1);
for (let i = 0; i < 320; i++) sim.tick(); // settle before first paint, then let it cool
ticked();
sim.alpha(0.05).restart();
fit(visibleNodes(), { duration: 0, maxK: 1.6 });
openHash();
