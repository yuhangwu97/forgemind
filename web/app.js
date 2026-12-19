"use strict";
document.getElementById("startup")?.remove();
const icons = {
  spark:
    '<path fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.8" d="m10 3 1.6 5.2a4 4 0 0 0 2.4 2.5l5 1.8-5 1.8a4 4 0 0 0-2.4 2.5L10 22l-1.6-5.2A4 4 0 0 0 6 14.3l-5-1.8 5-1.8a4 4 0 0 0 2.4-2.5ZM19 2v6m-3-3h6"/>',
  bot: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2m16 0h2m-7-1v2m-6-2v2"/></g>',
  workflow:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/></g>',
  "book-open":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 7v14m-9-3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4a4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3a3 3 0 0 0-3-3z"/>',
  blocks:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2"/><rect width="8" height="8" x="14" y="2" rx="1"/></g>',
  box: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7l8.7 5l8.7-5M12 22V12"/></g>',
  activity:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  play: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
  wrench:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>',
  flag: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/>',
  x: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18 6L6 18M6 6l12 12"/>',
  layers:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></g>',
  "chevrons-up-down":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m7 15l5 5l5-5M7 9l5-5l5 5"/>',
  "circle-help":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3m.08 4h.01"/></g>',
  sun: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></g>',
  moon: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  "settings-2":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 17H5M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></g>',
  space:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1"/>',
  menu: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 5h16M4 12h16M4 19h16"/>',
  "chevron-right":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m9 18l6-6l-6-6"/>',
  "cloud-check":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m17 15l-5.5 5.5L9 18"/><path d="M5 17.743A7 7 0 1 1 15.71 10h1.79a4.5 4.5 0 0 1 1.5 8.742"/></g>',
  upload:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v12m5-7l-5-5l-5 5m14 7v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  search:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m21 21l-4.34-4.34"/><circle cx="11" cy="11" r="8"/></g>',
  plus: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14m-7-7v14"/>',
  import:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 3v12m-4-4l4 4l4-4"/><path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"/></g>',
  "code-xml":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m18 16l4-4l-4-4M6 8l-4 4l4 4m8.5-12l-5 16"/>',
  "undo-2":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></g>',
  undo: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9a9 9 0 0 0-6 2.3L3 13"/></g>',
  "redo-2":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m15 14l5-5l-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/></g>',
  redo: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9a9 9 0 0 1 6 2.3l3 2.7"/></g>',
  "list-tree":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M8 5h13m-8 7h8m-8 7h8M3 10a2 2 0 0 0 2 2h3"/><path d="M3 5v12a2 2 0 0 0 2 2h3"/></g>',
  minus:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14"/>',
  maximize:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3"/>',
  "layout-dashboard":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></g>',
  check:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 6L9 17l-5-5"/>',
  "text-cursor-input":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 20h-1a2 2 0 0 1-2-2a2 2 0 0 1-2 2H6m7-12h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7m-8 0H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1m1-4h1a2 2 0 0 1 2 2a2 2 0 0 1 2-2h1M9 6v12"/>',
  plug: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 22v-5m3-9V2m2 6a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1zM9 8V2"/>',
  braces:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2a2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1m8 0h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
  focus:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2m10 0h2a2 2 0 0 1 2 2v2m0 10v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/></g>',
  "circle-check":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="m9 12l2 2l4-4"/></g>',
  "file-text":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5M10 9H8m8 4H8m8 4H8"/></g>',
  "arrow-up-right":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 7h10v10M7 17L17 7"/>',
  timer:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M10 2h4m-2 12l3-3"/><circle cx="12" cy="14" r="8"/></g>',
  copy: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></g>',
  "refresh-cw":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M3 12a9 9 0 0 1 9-9a9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5m5 4a9 9 0 0 1-9 9a9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></g>',
  "arrow-up":
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m5 12l7-7l7 7m-7 7V5"/>',
  send: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11zm7.318-19.539l-10.94 10.939"/>',
  "rotate-ccw":
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></g>',
  code: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m16 18l6-6l-6-6M8 6l-6 6l6 6"/>',
  save: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7M7 3v4a1 1 0 0 0 1 1h7"/></g>',
  files:
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"/><path d="M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706zM5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1"/></g>',
  filter:
    '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
};

const $ = (s) => document.getElementById(s),
  q = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)];
const escapeHTML = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const I = (name, c = "") =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" class="i ${c}">${icons[name] || ""}</svg>`;
const btn = (label, ico, action, c = "", title = "") =>
  `<button class="${c}" data-do="${action}" ${title ? `title="${title}" aria-label="${title}"` : ""}>${ico ? I(ico) : ""}${label}</button>`;
const ib = (name, a, title) => btn("", name, a, "ib", title);
const glyph = (i, c) => `<span class="glyph" style="--t:${c}">${I(i)}</span>`;
const tag = (a, good = false) =>
  `<span class="pill ${good ? "good" : ""}">${a}</span>`;
const logo = `<svg viewBox="0 0 34 34" class="logo" aria-hidden="true"><path fill="#2042d3" d="M3 10 16 3v22L3 32z"/><path fill="#4564fa" d="M3 10 16 3h16l-8 8H3z"/><path fill="#7797ff" d="M3 19 16 12h12l-8 8H3z"/><path fill="#3659ee" d="m3 10 13 1-13 8z"/></svg>`;
function notify(s) {
  clearTimeout(timer);
  $("toast").textContent = fmText(s);
  $("toast").hidden = false;
  timer = setTimeout(() => ($("toast").hidden = true), 4500);
}
$("dialog").addEventListener("close", () => {
  if (!$("dialog").open) $("dialog").replaceChildren();
});
function showDialog(t, body, footer = "") {
  $("dialog").innerHTML =
    `<div class="spread panelhead"><h2>${t}</h2>${ib("x", "close", "关闭")}</div><div class="scroll">${body}</div>${footer ? `<div class="flex panelfoot" style="justify-content:flex-end">${footer}</div>` : ""}`;
  $("dialog").showModal();
}
function field(t, body, h = "") {
  return `<label class="field"><span>${t}</span>${body}${h ? `<small>${h}</small>` : ""}</label>`;
}
function item(title, sub, icon, action, c = "blue") {
  return `<button class="row" data-do="${action}">${I(icon, c)}<div class="grow">${title}<small>${sub}</small></div>${I("chevron-right", "muted")}</button>`;
}
function panelHead(t) {
  return `<div class="panelhead spread"><h2>${t}</h2>${ib("x", "dismiss", "关闭侧栏")}</div>`;
}
function page(title, sub, body, cta = "") {
  return `<div class="page"><div class="spread"><div><h2>${title}</h2><p class="desc">${sub}</p></div>${cta}</div>${body}</div>`;
}
function table(header, rows) {
  return `<div class="table"><table><thead><tr>${header.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${rows.map((a) => `<tr>${a.map((t) => `<td>${t}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function fit() {
  if (!$("canvas")) return;
  let w = $("canvas").clientWidth,
    h = $("canvas").clientHeight;
  let xs = pos.map((p) => p[0]),
    ys = pos.map((p) => p[1]),
    x1 = Math.min(...xs),
    x2 = Math.max(...xs) + 258,
    y1 = Math.min(...ys),
    y2 = Math.max(...ys) + 105;
  scale =
    Math.max(
      0.08,
      Math.min(1.11, (w - 42) / (x2 - x1), (h - 147) / (y2 - y1)),
    ) * z;
  $("graph").style.transform =
    `translate(${(w - (x1 + x2) * scale) / 2 + dx}px,${(h - (y1 + y2) * scale) / 2 + dy}px) scale(${scale})`;
  $("zoom").textContent = Math.round(scale * 100) + "%";
}
function focusStart() {
  const canvas = $("canvas");
  if (!canvas || scale >= 0.7 || !pos.length) return;
  z = 0.92 / scale;
  fit();
  const box = q("#graph .node").getBoundingClientRect(),
    area = canvas.getBoundingClientRect();
  dx += area.left + (area.width - box.width) / 2 - box.left;
  dy += area.top + 84 - box.top;
  fit();
}
document.addEventListener(
  "wheel",
  (e) => {
    if (!e.target.closest("#canvas") || e.ctrlKey || e.metaKey || drag) return;
    e.preventDefault();
    const distance = e.deltaMode === 1 ? 16 : 1;
    dx -= distance * e.deltaX;
    dy -= distance * e.deltaY;
    fit();
  },
  { passive: false },
);
function zoomGraph(direction) {
  const next = Math.min(2.8, Math.max(0.08, scale + direction * 0.12));
  const ratio = next / scale;
  dx *= ratio;
  dy *= ratio;
  z *= ratio;
  fit();
}
let undoStack = [],
  redoStack = [],
  drag = null,
  suppress = false;
function remember(old) {
  undoStack.push(old);
  redoStack = [];
}
function reset() {
  dx = dy = 0;
  z = 1;
  fit();
}
document.addEventListener("pointerdown", (e) => {
  suppress = false;
  if (!e.target.closest("#canvas") || e.button !== 0) return;
  if (e.target.closest('[data-do^="link:"],[data-do^="altlink:"]')) return;
  let b = e.target.closest(".node");
  drag = {
    x: e.clientX,
    y: e.clientY,
    dx,
    dy,
    idx: b ? +b.dataset.idx : -1,
    old: pos.map((v) => v.slice()),
    el: b,
  };
  (b || $("canvas")).setPointerCapture(e.pointerId);
});
document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  let a = e.clientX - drag.x,
    b = e.clientY - drag.y,
    i = drag.idx;
  if (Math.hypot(a, b) < 4 && !suppress) return;
  suppress = true;
  if (i < 0) {
    dx = drag.dx + a;
    dy = drag.dy + b;
    fit();
    return;
  }
  let [x, y] = drag.old[i];
  pos[i] = [x + a / scale, y + b / scale];
  Object.assign(drag.el.style, {
    left: pos[i][0] + "px",
    top: pos[i][1] + "px",
  });
  q(".wire").innerHTML = wires();
});
function endDrag() {
  if (!drag) return;
  if (suppress && drag.idx >= 0) {
    remember(drag.old);
    dx +=
      ((Math.min(...pos.map((p) => p[0])) +
        Math.max(...pos.map((p) => p[0])) -
        (Math.min(...drag.old.map((p) => p[0])) +
          Math.max(...drag.old.map((p) => p[0])))) *
        scale) /
      2;
    dy +=
      ((Math.min(...pos.map((p) => p[1])) +
        Math.max(...pos.map((p) => p[1])) -
        (Math.min(...drag.old.map((p) => p[1])) +
          Math.max(...drag.old.map((p) => p[1])))) *
        scale) /
      2;
    storePos();
    drawGraph();
    if (q("[data-do=undo]")) q("[data-do=undo]").disabled = false;
    if (q("[data-do=redo]")) q("[data-do=redo]").disabled = true;
  }
  drag = null;
}
document.addEventListener("pointerup", endDrag);
document.addEventListener("pointercancel", endDrag);
window.addEventListener("resize", fit);
/* Lucide icons
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
*/

const esc = escapeHTML;
const fmConfirm = (s) => window.confirm(fmText(s));
const navs = [
  ["智能体", "bot"],
  ["工作流", "workflow"],
  ["知识库", "book-open"],
  ["API 与 MCP", "blocks"],
  ["模型服务", "box"],
  ["运行记录", "activity"],
  ["业务工具", "plug"],
  ["人工审批", "circle-check"],
  ["自动化", "timer"],
  ["团队成员", "layers"],
  ["运行看板", "layout-dashboard"],
  [ui("快速开始", "Quick start"), "play"],
];
const nodes = {
  agent: ["多工具 Agent", "bot", "#7555d6", "wrench"],
  map: ["变量映射", "braces", "#157ab2", "list-tree"],
  json: ["结构化输出", "code-xml", "#12836e", "braces"],
  tool: ["调用工具", "plug", "#16819a", "code-xml"],
  agent_tool: ["Agent 查询", "bot", "#754bc7", "wrench"],
  approval: ["人工审批", "circle-check", "#c06b0b", "flag"],
  branch: ["条件分支", "list-tree", "#d37a18", "filter"],
  template: ["文本模板", "braces", "#2874c4", "text-cursor-input"],
  input: ["用户输入", "play", "#4074fa", "text-cursor-input"],
  plan: ["检索决策", "wrench", "#ed8a31", "workflow"],
  retrieve: ["知识库检索", "book-open", "#0ca881", "file-text"],
  generate: ["生成回答", "bot", "#8656eb", "box"],
  output: ["输出结果", "flag", "#ed5e88", "braces"],
};
const kinds = [
  ["知识库问答", "retrieve generate", "先查资料，未命中时不调用模型"],
  [
    "自主检索 Agent",
    "plan retrieve generate",
    "模型调用工具决定是否检索，并生成检索词",
  ],
  ["原文检索", "retrieve", "直接返回命中原文，无需对话模型"],
  ["直接生成", "generate", "仅调用模型，不读文档"],
];
let state,
  entry,
  f,
  keys,
  pos,
  tools = [],
  approvals = [],
  last = null,
  tab = 1,
  side = "",
  mode = "graph",
  busy = false,
  buffer = "",
  hits = [],
  keyword = "",
  timer,
  z = 1,
  dx = 0,
  dy = 0,
  scale = 1,
  dirty = false;
const retrievalNames = { keyword: "关键词", semantic: "语义", hybrid: "混合" };
let testSettings,
  indexTimer,
  indexing = false;
const flowPath = () => "/flows/" + entry.id;
const time = (ms) => (ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s");
const date = (t) =>
  new Date(t * 1000).toLocaleString(fmLang === "en" ? "en-GB" : "zh-CN", {
    hour12: false,
  });
const select = (id, values, selected) =>
  `<select id="${id}">${values.map(([value, name]) => `<option value="${esc(value)}" ${value == selected ? "selected" : ""}>${esc(name)}</option>`).join("")}</select>`;
const stepsMode = () => kinds.findIndex((k) => k[1] === f.steps.join(" "));
const linkTitle = (s, ic, cmd) =>
  btn(`<span class="trunc" translate="no">${esc(s)}</span>`, ic, cmd);
async function api(path, method = "GET", body, signal) {
  const multipart = body instanceof FormData;
  const headers = { "x-forgemind": "1" };
  if (!multipart && body) headers["content-type"] = "application/json";
  const res = await fetch("/api" + path, {
    method,
    signal,
    headers,
    body: multipart ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Error(text.slice(0, 200) || "请求失败");
  }
  if (res.status === 401) location.reload();
  if (!res.ok) throw Error(data.error || "请求失败");
  return data;
}
function failure(e) {
  let message =
    e.message === "Failed to fetch"
      ? "无法连接本机运行时，请检查 ForgeMind 服务。"
      : e.message;
  if ($("dialog").open) {
    if (!q(".dialogError"))
      q("#dialog .panelhead").insertAdjacentHTML(
        "afterend",
        '<p class="dialogError" role="alert"></p>',
      );
    q(".dialogError").textContent = message;
  } else notify(message);
}
function layout() {
  if (f.graph) return GraphCanvas.layout(f);
  return keys.map((_, i) => [186, i * (keys.length === 5 ? 140 : 161)]);
}
function posKey() {
  if (f.graph)
    return (
      "forge:" +
      entry.id +
      ":graph:" +
      f.graph.nodes.map((node) => node.id).join(",")
    );
  return "forge:" + entry.id + ":" + keys.join("-");
}
function storePos() {
  localStorage.setItem(posKey(), JSON.stringify(pos));
}
async function refresh(
  id = entry?.id || Number(localStorage.getItem("selected")),
) {
  [state, tools] = await Promise.all([api("/state"), api("/tools")]);
  const next = state.flows.find((w) => w.id === id) || state.flows[0];
  if (next.id !== entry?.id || entry.version !== next.version) {
    activeChat = null;
    testSettings = null;
    hits = [];
    last = null;
    undoStack = [];
    redoStack = [];
    dx = dy = 0;
    z = 1;
  }
  entry = next;
  f = structuredClone(entry.flow);
  syncGraph();
  localStorage.setItem("selected", String(entry.id));
  dirty = false;
  scheduleIndexRefresh();
}
function nav() {
  document.body.dataset.role = state.me.role;
  $("nav").innerHTML =
    `<div class="brand">${logo}ForgeMind</div><button class="space flex border" data-do="switch">${I("layers", "blue")}<span class="trunc">${esc(f.name)}</span>${I("chevrons-up-down")}</button>
 ${(state.me.role === "editor"
   ? [11, 0, 1, 2, 6, 3, 10, 5]
   : [11, 0, 1, 2, 6, 3, 8, 4, 7, 10, 5, ...(state.me.team ? [9] : [])]
 )
   .map((k) => {
     const [v, i] = navs[k];
     return `${k === 0 ? '<div class="label">构建</div>' : k === 3 ? '<div class="label">服务与监测</div>' : ""}${btn(v + (k === 7 && state.waiting ? " · " + state.waiting : ""), i, "nav:" + k, "nav " + (tab === k ? "active" : ""))}`;
   })
   .join("")}
 <div class="navfoot"><div class="foot-actions"><button type="button" data-language>${fmLang === "en" ? "中文" : "English"}</button>${state.me.team ? btn("退出", "", "logout", "", esc(state.me.name)) : ""}</div>${btn("使用指南", "circle-help", "help", "nav")}${btn(document.body.classList.contains("dark") ? "浅色模式" : "深色模式", document.body.classList.contains("dark") ? "sun" : "moon", "theme", "nav")}
 <div class="runtime flex"><span class="dot"></span><div class="grow"><b>${state.me.team ? esc(state.me.name) : "本地运行时"}</b><small>Rust · v${esc(state.version)}</small></div>${ib("settings-2", "nav:4", "模型服务")}</div></div>`;
}
function head() {
  $("top").innerHTML =
    `<button class="ib" id="menu" data-do="menu" aria-label="导航">${I("menu")}</button>
 ${tab < 2 ? `<span class="crumb">${navs[tab][0]}${I("chevron-right")}</span><button class="flowbtn" data-do="switch"><span class="trunc">${esc(f.name)}</span>${I("chevrons-up-down")}</button>${tag("v" + entry.version + (entry.version === entry.published ? " · 已发布" : " · 草稿"), entry.version === entry.published)}` : `<h1>${navs[tab][0]}</h1>`}
 <div class="actions">${tab < 2 ? `<span class="sm flex" id="saved">${dirty ? "未保存" : ""}</span>${btn(ui("版本", "Versions"), "layers", "versions", "border", ui("版本管理", "Version history"))}${btn(busy ? "运行中" : "试运行", "play", "run", "primary")}${btn("发布", "upload", "publish", "border")}` : tab === 11 ? btn(ui("进入画布", "Open canvas"), "workflow", "nav:1", "border") : tab === 2 ? btn("检索测试", "search", "search", "border") + btn("导入文档", "plus", "import", "primary") : btn("刷新", "refresh-cw", "refresh", "border")}</div>`;
}
function wires() {
  if (f.graph) return GraphCanvas.wires(f, pos, last);
  return pos
    .slice(1)
    .map(([u, v], i) => {
      let [x, y] = pos[i];
      x += 129;
      y += 105;
      u += 129;
      let d = Math.max(18, Math.abs(v - y) * 0.54);
      return `<path d="M${x} ${y} C${x} ${y + d},${u} ${v - d},${u} ${v}" fill="none" stroke="var(--edge)" stroke-width="1.9"/>`;
    })
    .join("");
}
function drawGraph() {
  if (!$("graph")) return;
  if (f.graph) return GraphCanvas.draw(f, pos, last, side, busy);
  const names = {
    input: ["用户问题", "String"],
    plan: ["模型选择工具", "Agent"],
    retrieve: [retrievalLabel(f), "Top " + f.top_k],
    generate: [state.provider.model, "LLM"],
    output: [flowUses(f, "generate") ? "回答与来源" : "命中片段", "Text"],
  };
  $("graph").classList.toggle("running", busy);
  $("graph").innerHTML =
    `<svg class="wire" width="630" height="574">${wires()}</svg>` +
    keys
      .map((key, i) => {
        const [title, ic, color, mi] = nodes[key],
          ev = last?.events.find((e) => e.step === key);
        const timing = ev
          ? `${time(ev.ms)}${last.error && last.events.at(-1) === ev ? I("x", "error") : I("circle-check")}`
          : I("chevron-right");
        return `<button data-do="node:${i}" data-idx="${i}" class="node ${i === 0 ? "n0" : i === keys.length - 1 ? "n4" : ""} ${side === "node" + i ? "focus" : ""}" style="left:${pos[i][0]}px;top:${pos[i][1]}px">
 <span class="flex">${glyph(ic, color)}<b>${title}</b><span class="timing flex">${timing}</span></span>
 <span class="meta flex">${I(mi)}<span class="trunc">${esc(names[key][0])}</span><small>${names[key][1]}</small></span></button>`;
      })
      .join("");
  $("mini").innerHTML =
    `<svg viewBox="0 -15 630 ${layout().at(-1)[1] + 135}">${wires()}${pos.map(([x, y], i) => `<rect x="${x}" y="${y}" width="258" height="105" rx="16" fill="${nodes[keys[i]][2]}" opacity=".6"/>`).join("")}</svg>`;
}
function board() {
  $("surface").innerHTML =
    `<div class="toolbar"><div class="tool">${btn("画布", "workflow", "graph", mode === "graph" ? "chosen" : "")}${btn("YAML", "code-xml", "yaml", mode === "yaml" ? "chosen" : "")}</div>
 ${mode === "graph" ? `<div class="tool desktop">${ib("undo-2", "undo", "撤销移动")}${ib("redo-2", "redo", "重做移动")}</div>` : ""}<span class="grow"></span><div class="tool">${btn(ui("AI 修改", "AI edit"), "spark", "edit-flow", "design-cta")}${btn(ui("AI 生成", "AI design"), "", "designer", "blue")}${btn("模板", "layers", "templates")}${btn("编排", "settings-2", "config")}${f.graph && mode === "graph" ? `<button id="saveGraph" data-do="save" class="primary" ${dirty ? "" : "hidden"}>保存</button>` : ""}</div></div>` +
    (mode === "graph"
      ? `<div class="canvas" id="canvas"><div id="graph"></div></div><div class="toolbar low"><div class="tool">${ib("minus", "minus", "缩小")}<button id="zoom" data-do="reset" title="恢复缩放">100%</button>${ib("plus", "plus", "放大")}<div class="sep"></div>${ib("maximize", "fit", "居中显示")}${ib("layout-dashboard", "align", "自动布局")}</div><span class="grow"></span><button class="tool" id="mini" data-do="fit" aria-label="居中显示画布"></button></div>`
      : `<div class="yaml"><small>retrieval 可选 keyword、semantic、hybrid。document_ids 填写本机文档 ID 列表，[] 表示全部文档。保留这两个字段可避免误改范围。</small><textarea aria-label="工作流配置" id="code" spellcheck="false">${esc(entry.yaml)}</textarea><div class="spread">${btn("下载 YAML", "code-xml", "download", "border")}${btn("保存版本", "check", "saveYaml", "primary")}</div></div>`);
  if (mode === "graph") {
    drawGraph();
    fit();
    q("[data-do=undo]").disabled = !undoStack.length;
    q("[data-do=redo]").disabled = !redoStack.length;
  }
}
function missingIds(ids) {
  const known = new Set(state.docs.map((d) => d.id));
  return ids.filter((id) => !known.has(id));
}
function retrievalLabel(flow, snapshot = false) {
  const ids = flow.document_ids || [];
  const missing = snapshot ? [] : missingIds(ids);
  const scope = missing.length
    ? `缺失 ${missing.length} 份`
    : ids.length
      ? `指定 ${ids.length} 份`
      : "全部文档";
  return `${retrievalNames[flow.retrieval || "keyword"]} · ${scope}`;
}
function docChoices(ids) {
  const selected = new Set(ids);
  const missing = missingIds(ids).map((id) => ({
    id,
    name: "文档已删除或不存在",
    missing: true,
  }));
  return (
    [...missing, ...state.docs]
      .map(
        (d) =>
          `<label class="doc-choice ${d.missing ? "error" : ""}"><input type="checkbox" value="${d.id}" ${selected.has(d.id) ? "checked" : ""}><span class="grow">${esc(d.name)}</span><small>#${d.id}</small></label>`,
      )
      .join("") || "<small>还没有可选文档，请先导入资料。</small>"
  );
}
function readRetrieval() {
  const limited = $("docscope").value === "selected";
  return {
    retrieval: $("retrieval").value,
    top_k: +$("topk").value,
    document_ids: limited
      ? all("#doclist input:checked").map((el) => +el.value)
      : [],
    limited,
  };
}
function scopeWarning({ limited, document_ids: ids }) {
  if (limited && !ids.length)
    return "请至少勾选一份文档。如需检索全库，请选择「全部文档」。";
  if (missingIds(ids).length)
    return "已选文档缺失，请取消勾选缺失项，重新指定范围。";
  return "";
}
function checkedRetrieval() {
  const form = readRetrieval();
  const warning = scopeWarning(form);
  if (warning) throw Error(warning);
  const { retrieval, document_ids, top_k } = form;
  return { retrieval, document_ids, top_k };
}
function vectorWarning(settings) {
  if ((settings.retrieval || "keyword") === "keyword") return "";
  const e = state.embedding;
  if (!e?.enabled) return "向量服务未启用，请切换到关键词检索。";
  if (!e.available) return "向量服务离线，请恢复服务或切换到关键词检索。";
  const ids = settings.document_ids || [];
  if (
    state.docs.some(
      (d) => (!ids.length || ids.includes(d.id)) && d.indexed < d.chunks,
    )
  )
    return e.running || indexing
      ? "所选范围的向量正在生成，请稍后再试或切换到关键词检索。"
      : "所选范围的向量不完整，请到知识库补齐向量或切换到关键词检索。";
  return "";
}
function updateRetrieval() {
  if (!$("retrieval")) return;
  if ($("retrieveFields") && $("kind"))
    $("retrieveFields").hidden =
      !kinds[+$("kind").value][1].includes("retrieve") &&
      !f.document_ids?.length;
  const settings = readRetrieval();
  const warning = scopeWarning(settings);
  $("doclist").hidden = !settings.limited;
  $("scopeHint").textContent =
    warning ||
    (settings.limited
      ? `已选 ${settings.document_ids.length} 份。只检索所选文档，不包含新增文档。`
      : "包括今后导入的文档。");
  $("scopeHint").classList.toggle("error", !!warning);
  const problem = vectorWarning(settings);
  $("retrievalHint").textContent =
    problem ||
    {
      keyword: "中英文全文匹配，按 BM25 排序，适合名称和编号。",
      semantic: "查找含义相近的片段，适合换一种说法提问。",
      hybrid: "结合关键词与语义检索，兼顾精确匹配与近义表达。",
    }[settings.retrieval];
  $("retrievalHint").classList.toggle("error", !!problem);
}
function retrievalFields(settings) {
  const ids = settings.document_ids || [];
  const limited = settings.limited ?? !!ids.length;
  return `<div class="retrieval">
  <div class="search-pair">${field("检索方式", select("retrieval", Object.entries(retrievalNames), settings.retrieval || "keyword"))}${field(
    "Top K",
    select(
      "topk",
      Array.from({ length: 8 }, (_, i) => [i + 1, i + 1]),
      settings.top_k,
    ),
  )}</div>
  <small id="retrievalHint" aria-live="polite"></small>
  ${field(
    "文档范围",
    select(
      "docscope",
      [
        ["all", "全部文档"],
        ["selected", "指定文档"],
      ],
      limited ? "selected" : "all",
    ),
  )}
  <div id="doclist" role="group" aria-label="指定文档" ${limited ? "" : "hidden"}>${docChoices(ids)}</div>
  <small id="scopeHint" aria-live="polite"></small>
  </div>`;
}
function rankInfo(h) {
  return [
    h.keyword_rank == null ? "" : `关键词第 ${h.keyword_rank} 名`,
    h.similarity == null ? "" : `余弦相似度 ${Number(h.similarity).toFixed(3)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
function flowFields() {
  return (
    field(
      "工作流名称",
      `<input maxlength="64" id="name" value="${esc(f.name)}">`,
    ) +
    (f.graph
      ? `<p class="muted story">${flowSummary(f)}。所有检索节点共用检索设置，生成节点共用系统提示词和温度。</p><div class="line"></div>`
      : field(
          "执行方式",
          select(
            "kind",
            kinds.map(([label], i) => [i, label]),
            stepsMode(),
          ),
          `<span id="kindhint">${kinds[stepsMode()][2]}</span>`,
        )) +
    `<div id="retrieveFields" ${flowUses(f, "retrieve") || f.document_ids?.length ? "" : "hidden"}>${retrievalFields(f)}</div>` +
    field(
      "系统提示词",
      `<textarea id="prompt" rows="5">${esc(f.prompt)}</textarea>`,
      "原文检索不调用对话模型。",
    ) +
    field(
      '温度　<output id="tempval">' + f.temperature + "</output>",
      `<input id="temp" type="range" min="0" max="2" step="0.1" value="${f.temperature}">`,
    )
  );
}
function readForm() {
  const value = { ...f };
  if ($("name")) value.name = $("name").value.trim();
  if ($("kind")) value.steps = kinds[+$("kind").value][1].split(" ");
  if ($("prompt")) value.prompt = $("prompt").value;
  if ($("temp")) value.temperature = +$("temp").value;
  if ($("retrieval") && !$("retrieveFields")?.hidden)
    Object.assign(value, checkedRetrieval());
  return value;
}
function nodePanel(i) {
  if (f.graph) return GraphCanvas.editor(f, i);
  const k = keys[i];
  const content = {
    input: field(
      "输入问题",
      `<textarea rows="5" id="sampleQ">${esc(buffer || last?.question || "")}</textarea>`,
      "每次运行独立处理一个问题。",
    ),
    plan: `<p class="story">模型通过工具调用，在搜索知识库与直接回答之间选择。该步骤会增加一次模型调用。</p><div class="line"></div>${item("模型服务", esc(state.provider.model), "box", "nav:4")}`,
    retrieve:
      retrievalFields(f) +
      item("知识库", `${state.docs.length} 份本地文档`, "book-open", "nav:2"),
    generate:
      field(
        "系统提示词",
        `<textarea id="prompt" rows="7">${esc(f.prompt)}</textarea>`,
      ) +
      field(
        '温度　<output id="tempval">' + f.temperature + "</output>",
        `<input id="temp" type="range" min="0" max="2" step="0.1" value="${f.temperature}">`,
      ) +
      item("模型服务", esc(state.provider.model), "box", "nav:4"),
    output:
      item("试运行", "查看回答和检索来源", "play", "chat") +
      item("本地 API", "查看发布与调用方式", "plug", "publish"),
  };
  return (
    panelHead(nodes[k][0]) +
    `<div class="scroll">${content[k]}</div><div class="panelfoot spread">${btn("调整流程", "settings-2", "config")}${["generate", "retrieve"].includes(k) ? btn("保存版本", "check", "save", "primary") : btn("试运行", "play", "run", "primary")}</div>`
  );
}
function branchSample(yes) {
  const root = f.graph?.nodes.find((n) => n.id === f.graph.start);
  if (root?.kind !== "branch" || !["contains", "equals"].includes(root.op))
    return "";
  if (yes) return root.value;
  return ["修改地址", "补开发票", "咨询售后"].find(
    (q) => !q.includes(root.value),
  );
}
function branchExamples() {
  if (!branchSample(true)) return "";
  return (
    item(esc(branchSample(true)), "试试条件成立时的路径", "play", "sampleYes") +
    item(esc(branchSample(false)), "试试没有匹配时的路径", "play", "sampleNo")
  );
}
function toolNotice(flow) {
  const bound = (flow.graph?.nodes || [])
    .filter(isToolNode)
    .flatMap((n) =>
      n.kind === "agent"
        ? n.tool_ids.map((tool_id) => ({ tool_id, method: "GET" }))
        : [n],
    );
  const review = flowUses(flow, "approval");
  const bot = flow.graph?.nodes.find((n) => n.kind === "approval")?.notify;
  const approvalNotice = bot
    ? `<p>${ui("审批通过后，已配置的机器人会发送真实群通知", "Approving sends a real group notice if the bot is configured")} · ${fmBotName(bot)}</p>`
    : "";
  if (!bound.length && !review) return "";
  if (
    bound.length &&
    bound.every((n) =>
      registeredTool(n.tool_id)?.url.startsWith(
        "https://practice.forgemind.invalid/",
      ),
    )
  ) {
    return `<div class="tool-notice"><b>${ui("本地练习", "Local practice")}</b><p>${ui("订单、库存和工单均为本地模拟数据。", "Orders, inventory and tickets are simulated locally.")}</p>${approvalNotice}</div>`;
  }
  return `<div class="tool-notice"><b>${bound.length ? "运行会调用实际业务接口" : "此流程含人工审批"}</b>${bound
    .map((n) => {
      const t = registeredTool(n.tool_id);
      return `<div>${esc(t ? toolMethod(t) : n.method)} · ${esc(t?.name || "未绑定")}</div><small>${esc(t?.url || "请检查工具配置")}</small>`;
    })
    .join(
      "",
    )}${approvalNotice}<p>${bound.some((n) => n.method === "GET") ? "查询可能直接发送当前文本，请检查数据范围。" : ""}${review ? "进入审批后暂停，通过后继续执行。" : ""}</p></div>`;
}
function emptyChat() {
  const useDocs = flowUses(f, "retrieve");
  const ids = f.document_ids || [];
  const intro = !state.docs.length && !ids.length && useDocs;
  const warning =
    useDocs && (scopeWarning({ document_ids: ids }) || vectorWarning(f));
  return (
    `<div class="identity">${glyph("bot", "#8656eb")}<b class="trunc" translate="no">${esc(f.name)}</b></div><p class="muted">${intro ? "先添加资料，再问一个需要查阅原文的问题。" : f.graph ? "按画布连线执行，运行轨迹会显示实际经过的节点。" : esc(kinds[stepsMode()][2]) + "。"}</p><div class="line"></div>` +
    toolNotice(f) +
    (useDocs
      ? `<p class="sm">${retrievalLabel(f)} · Top ${f.top_k}</p><p id="chatWarning" class="error">${esc(warning)}</p>`
      : "") +
    (intro
      ? practiceIntro() +
        item(
          "导入我的文档",
          "支持 Markdown、TXT 和含文字的 PDF",
          "upload",
          "import",
        ) +
        item("试用入门指南", "导入一份真实的本地说明文档", "book-open", "guide")
      : (useDocs &&
        state.docs.some(
          (d) =>
            d.name === "ForgeMind-入门指南.md" &&
            (!ids.length || ids.includes(d.id)),
        )
          ? item("单个文档上限为多少？", "填入示例问题", "file-text", "example")
          : "") +
        (useDocs
          ? item(
              "查看知识库",
              `${state.docs.length} 份文档`,
              "book-open",
              "nav:2",
            )
          : branchExamples())) +
    (flowUses(f, "generate") ||
    flowUses(f, "agent_tool") ||
    flowUses(f, "agent")
      ? item("模型服务", esc(state.provider.model), "box", "nav:4")
      : "")
  );
}
function runTag(r) {
  return tag(
    reviewLabels[r.status] || (r.error || r.failed ? "失败" : "执行成功"),
    r.status ? r.status === "succeeded" : !r.error && !r.failed,
  );
}
const inspectingRun = (i = tab) => i === 5 || i === 10;
function answer() {
  const r = last;
  const failedStep = r.events.at(-1)?.step;
  const help =
    failedStep === "retrieve"
      ? btn("知识库", "book-open", "nav:2", "border")
      : failedStep === "tool"
        ? btn("业务工具", "plug", "nav:6", "border")
        : ["plan", "generate", "agent_tool", "agent"].includes(failedStep)
          ? btn("模型服务", "box", "nav:4", "border")
          : btn("运行轨迹", "activity", "trace", "border");
  const engine = r.events.some(
    (e) =>
      e.step === "plan" ||
      e.step === "agent_tool" ||
      e.step === "agent" ||
      (e.step === "generate" && !e.detail.includes("已跳过生成")),
  )
    ? r.provider?.model
    : r.flow.graph
      ? "本地工作流"
      : "原文检索";
  const receipt = practiceReceipt(r);
  const review =
    r.status !== "waiting"
      ? "审批详情"
      : state.me.role === "editor"
        ? ui("查看审批进度", "View review status")
        : "审核请求";
  const content = r.structured_output
    ? `<pre>${esc(JSON.stringify(r.structured_output, null, 2))}</pre>`
    : esc(r.answer).replace(/\[(\d+)\]/g, (m, i) =>
        r.hits[+i - 1]
          ? btn(i, "", "src:" + (i - 1), "ref", "查看检索片段")
          : m,
      );
  return `<div class="question">${esc(r.question)}</div><div class="identity">${glyph("bot", "#8656eb")}<b class="trunc" translate="no">${esc(r.flow.name)}</b>${tag("v" + r.version)}</div><small>${esc(engine || "本地工作流")} · #${r.id}</small>
 ${r.approval ? `<div class="review-link">${runTag(r)}${btn(review, "circle-check", "review:" + r.id, r.status === "waiting" ? "primary" : "border")}</div>` : ""}
 ${r.error ? `<p class="error" style="margin-top:15px">${esc(r.error)}</p><div class="diagnostic-links">${diagnostics.button(r)}${help}</div>` : receipt || `<div class="answer" id="answerText">${r.status === "waiting" ? "已暂停，等待人工审批。" : r.status === "processing" ? "正在执行，请勿重复提交。" : content}</div>`}
 ${r.hits.length ? `<div class="sources"><small>检索来源 · ${r.hits.length}</small>${r.hits.map((h, i) => `<button class="doc" data-do="src:${i}">${I("file-text", "blue")}<span class="trunc">[${i + 1}] ${esc(h.name)} · 第 ${h.chunk} 段</span>${I("arrow-up-right")}</button>`).join("")}</div>` : ""}
 ${receipt && !inspectingRun() ? `<div class="practice-next">${btn(ui("查看运行记录", "Run history"), "activity", "nav:5", "blue")}${tab === 1 ? btn(ui("回到画布", "View canvas"), "workflow", "dismiss", "border") : ""}</div>` : ""}
 <div class="stats">${I("timer")}${time(r.ms)}${r.tokens == null ? "" : ` · ${r.tokens} tokens`}<span class="grow"></span>${r.answer ? ib("copy", "copy", "复制结果") : ""}${inspectingRun() || r.approval ? "" : ib("refresh-cw", "rerun", "再次运行")}</div>`;
}
function chat() {
  const memory = inspectingRun() ? null : activeChat;
  const blocked = chatBlock(memory);
  const disabled = busy || blocked ? "disabled" : "";
  const examples = inspectingRun() || disabled ? "" : practiceInputs();
  const send = btn("", "arrow-up", "send", "primary", "发送问题");
  return `${inspectingRun() ? "" : chatBar()}<div class="scroll" id="chatScroll">${memory ? chatHistory(memory) : ""}${busy ? `<div class="question">${esc(buffer)}</div><p role="status" class="flex">${glyph("bot", "#8656eb")}工作流执行中…</p>` : last ? answer() : memory?.messages.length ? "" : emptyChat()}</div>
 ${examples}
 ${inspectingRun() ? "" : `<div class="compose"><textarea rows="2" id="message" placeholder="${examples ? ui("输入订单号或选择上方示例…", "Choose a sample or enter an order ID…") : "输入问题…"}" maxlength="4000" aria-label="试运行问题" ${disabled}>${busy ? "" : esc(buffer)}</textarea><div class="spread"><small>${blocked || (memory ? "会话记忆 · Enter 发送" : "单次问答 · Enter 发送")}</small>${disabled ? send.replace("<button ", "<button disabled ") : send}</div></div>`}`;
}
function trace() {
  if (busy || !last)
    return `<div class="scroll muted">${busy ? "运行结束后可查看轨迹。" : "先发送一个问题，查看各步骤的实际执行情况。"}</div>`;
  const r = last;
  return `<div class="scroll"><div class="spread"><b>运行 #${r.id}</b>${runTag(r)}</div><p class="muted" style="margin:10px 0 20px">${time(r.ms)}${r.tokens == null ? "" : ` · ${r.tokens} tokens`} · v${r.version}</p>
 ${diagnostics.button(r)}
 ${flowUses(r.flow, "retrieve") ? `<div class="sm">检索设置 · ${retrievalLabel(r.flow, true)} · Top ${r.flow.top_k}</div>${r.hits.map((h, i) => item(esc(h.name) + " · 第 " + h.chunk + " 段", rankInfo(h), "file-text", "src:" + i)).join("")}` : ""}
 ${r.events.map((ev, i) => `<details ${i === 1 || (r.error && i === r.events.length - 1) ? "open" : ""}><summary><span class="flex">${I("chevron-right", "chev")}${nodes[ev.step][0]}${ev.node_id ? ` <small class="trunc">${esc(ev.node_id)}</small>` : ""}<span class="grow"></span>${time(ev.ms)}</span><div class="water"><i style="background:${nodes[ev.step][2]};width:${(100 * ev.ms) / Math.max(r.ms, 1)}%"></i></div></summary><pre>${esc(ev.detail)}</pre></details>`).join("")}
 <details><summary>运行配置快照</summary><pre>${esc(JSON.stringify(r.flow, null, 2))}</pre></details></div>`;
}
function testPanel() {
  testSettings ??= { ...f };
  return (
    panelHead("检索测试") +
    `<div class="scroll">${field("查询内容", `<textarea id="query" rows="2" placeholder="输入关键词或问题">${esc(keyword)}</textarea>`)}${retrievalFields(testSettings)}<div class="flex">${btn("测试检索", "search", "test", "primary")}<small>仅用于测试，不改工作流</small></div><div class="line"></div><div id="hits" aria-live="polite">${hits.length ? hitResults() : ""}</div></div>`
  );
}
function hitResults() {
  return `<small>命中 ${hits.length} 个片段</small>${hits
    .map((h, i) =>
      item(
        esc(h.name) + " · 第 " + h.chunk + " 段",
        (rankInfo(h) ? rankInfo(h) + "<br>" : "") + esc(h.text.slice(0, 175)),
        "file-text",
        "hit:" + i,
      ),
    )
    .join("")}`;
}
function showSide(v = side) {
  side = v;
  $("panel").hidden = !v;
  $("panel").innerHTML = !v
    ? ""
    : v === "chat" || v === "trace"
      ? `<div class="tabs">${btn(inspectingRun() ? "运行结果" : "试运行", "", "chat", v === "chat" ? "tabon" : "")}${btn("运行轨迹", "", "trace", v === "trace" ? "tabon" : "")}<span class="grow"></span>${!inspectingRun() ? ib("rotate-ccw", "clear", "清空当前显示") : ""}${ib("x", "dismiss", "关闭侧栏")}</div>` +
        (v === "chat" ? chat() : trace())
      : v === "search"
        ? testPanel()
        : v === "config"
          ? panelHead("工作流编排") +
            `<div class="scroll">${flowFields()}</div><div class="panelfoot spread">${btn("下载 YAML", "code-xml", "download")}${btn("保存版本", "check", "save", "primary")}</div>`
          : nodePanel(+v.slice(4));
  if (v === "chat" && !inspectingRun() && activeChat && $("chatScroll"))
    $("chatScroll").scrollTop = $("chatScroll").scrollHeight;
  updateRetrieval();
  drawGraph();
  fit();
}

function indexStatus() {
  const e = state.embedding;
  const running = indexing || e?.running;
  const ready = e?.available && e.total === e.indexed;
  const text = !e?.enabled
    ? "未启用"
    : running
      ? "正在生成向量"
      : !e.available
        ? "服务离线"
        : !e.total
          ? "等待导入"
          : ready
            ? "已就绪"
            : "待补齐";
  const note = !e?.enabled
    ? "设置 FORGEMIND_EMBED_PORT 后重启。Mac 启动器自动配置。关键词检索仍可使用。"
    : !e.available
      ? "请检查向量模型服务，恢复后刷新状态。关键词检索仍可使用。"
      : `${esc(e.model)} · ${e.indexed} / ${e.total} 个片段${!ready ? " · 可先用关键词检索" : ""}`;
  return `<div class="vector-status"><div class="grow"><div class="flex"><b>向量索引</b>${tag(text, ready && e.total && !running)}</div>
    <small>${note}</small>${e?.error ? `<small class="error">${esc(e.error)}</small>` : ""}</div>
    <div class="flex">${ib("refresh-cw", "indexRefresh", "刷新索引状态")}<button class="border" data-do="index" ${!e?.enabled || !e.available || running || ready ? "disabled" : ""}>${I("layers")}补齐向量</button></div></div>`;
}
function scheduleIndexRefresh(force = false) {
  clearTimeout(indexTimer);
  if (force || state.embedding?.running || indexing) {
    indexTimer = setTimeout(() => refreshIndex().catch(failure), 1500);
  }
}
async function refreshIndex() {
  // Do not re-render forms or replace the current workflow while editing.
  const current = state;
  const next = await api("/state?scope=index");
  if (current !== state) return;
  const docsChanged =
    next.docs.length !== state.docs.length ||
    next.docs.some(
      (d, i) =>
        d.id !== state.docs[i].id || d.created_at !== state.docs[i].created_at,
    );
  state.embedding = next.embedding;
  state.docs = next.docs;
  if (docsChanged) {
    if ($("doclist")) {
      const selected = all("#doclist input:checked").map((el) => +el.value);
      $("doclist").innerHTML = docChoices(selected);
    }
    hits = [];
    if ($("hits")) $("hits").replaceChildren();
    if (tab === 2) {
      const filter = $("filter")?.value;
      $("surface").innerHTML = knowledge();
      if (filter && $("filter")) {
        $("filter").value = filter;
        $("filter").dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else drawGraph();
  }
  if ($("indexStatus")) {
    $("indexStatus").innerHTML = indexStatus();
    for (const d of state.docs) {
      const el = $("count-" + d.id);
      if (el) el.textContent = vectorCount(d);
    }
  }
  if ($("chatWarning"))
    $("chatWarning").textContent =
      scopeWarning({ document_ids: f.document_ids || [] }) || vectorWarning(f);
  updateRetrieval();
  scheduleIndexRefresh();
}
function vectorCount(d) {
  return state.embedding?.enabled
    ? `${d.indexed ?? 0} / ${d.chunks}`
    : "未启用";
}
async function fillVectors() {
  if (indexing || state.embedding?.running) return;
  indexing = true;
  $("indexStatus").innerHTML = indexStatus();
  scheduleIndexRefresh();
  let result;
  try {
    result = await api("/index", "POST", {});
  } finally {
    indexing = false;
    await refreshIndex();
  }
  notify(`本次补齐 ${result.indexed} 个片段`);
}
function knowledge() {
  const docs = state.docs;
  return page(
    "本地知识库",
    `${docs.length} 份文档 · ${docs.reduce((a, d) => a + d.chunks, 0)} 个片段 · 当前工作区共享`,
    `<div id="indexStatus" aria-live="polite">${indexStatus()}</div>` +
      (docs.length
        ? `<label class="search">${I("search")}<input type="search" id="filter" placeholder="搜索文档名称" aria-label="搜索文档名称"></label>` +
          table(
            ["文档名称", "ID", "分段", "向量进度", "大小", "更新时间", "操作"],
            docs.map((d) => [
              linkTitle(d.name, "file-text", "doc:" + d.id),
              "#" + d.id,
              d.chunks,
              `<span id="count-${d.id}">${vectorCount(d)}</span>`,
              Math.ceil(d.size / 1024) + " KB",
              date(d.created_at),
              btn("删除", "", "removeDoc:" + d.id),
            ]),
          ) +
          '<p class="empty" id="empty" hidden>没有匹配的文档。</p>'
        : `<div class="empty">导入资料后可查看正文、检索片段，并在工作流中引用。</div>${btn("导入入门指南", "book-open", "guide", "border")}`),
  );
}
function providerPage() {
  const p = state.provider;
  return page(
    "模型服务",
    "所有工作流共用一个 OpenAI 兼容的 Chat Completions 服务。",
    `<div class="config">
 ${field("Base URL", `<input type="url" id="base" autocomplete="off" value="${esc(p.base)}">`, "填写到 /v1 等服务前缀，不带 /chat/completions。仅本机允许 HTTP。")}
 ${field("模型名称", `<input id="modelName" value="${esc(p.model)}">`)}
 ${field("API Key", `<input type="password" autocomplete="new-password" placeholder="${state.has_key ? "已设置，留空可保留" : "本机无需密钥时留空"}" id="key">`, "只保存在服务进程内存中。更换地址后不会沿用原密钥。")}
 ${state.has_key ? '<label class="flex"><input type="checkbox" id="forget">清除当前密钥</label><br>' : ""}
 <p class="muted">模型会收到问题、系统提示词和命中的文档片段。请仅连接你信任的服务。更改模型后，涉及生成的已发布流程需重新发布。</p><br>
 <div class="flex">${btn("保存配置", "check", "saveModel", "primary")}${btn("测试已保存的连接", "plug", "testModel", "border")}</div>
 <p id="connection" class="story" style="margin-top:20px"></p></div>`,
  );
}
function endpoint(id) {
  return `curl -X POST '${location.origin}/api/published/${id}/run' \\\n  -H 'X-ForgeMind: 1'${state.me.team ? ' -H "Authorization: Bearer $FORGEMIND_ACCESS_TOKEN"' : ""} \\\n  -H 'Content-Type: application/json' \\\n  -d '{"question":"单个文档上限为多少？"}'`;
}
function services() {
  let list = state.flows.filter((w) => w.published);
  return page(
    "本机发布",
    "只有已发布的工作流可通过下列入口调用。发布时固定检索方式与文档范围，检索使用范围内的最新内容。",
    `<h3>应用与 HTTP API</h3>` +
      (list.length
        ? list
            .map(
              (w) =>
                `<details ${w.id === entry.id || list.length === 1 ? "open" : ""}><summary>${I("chevron-right", "chev")} ${esc(w.published_name)}　${tag("已发布 v" + w.published, true)}　<code>flow_${w.id}</code></summary><div class="app-links"><a href="/app/${w.id}" target="_blank" rel="noopener">${I("arrow-up-right")} 打开应用</a>${btn("复制本机链接", "copy", "appUrl:" + w.id, "border")}</div><pre>${esc(endpoint(w.id))}</pre>${btn("复制请求", "copy", "curl:" + w.id, "border")} ${btn("撤回发布", "", "off:" + w.id)}</details>`,
            )
            .join("")
        : `<p class="empty">还没有已发布的工作流。</p>`) +
      `<br>${btn("发布当前工作流", "upload", "publish", "border")}<div class="line"></div>
 <h3>MCP · 标准输入输出</h3>${!["127.0.0.1", "localhost"].includes(location.hostname) ? ui("请在运行 Studio 的主机配置本地 stdio 客户端或使用上方 HTTPS API。", "Configure stdio on the Studio host or use the HTTPS API above.") : `<p>保持工作台运行，将以下配置中的服务器添加到本机 MCP 客户端。客户端可调用所有已发布的工具，回答可能包含资料原文。工作流暂停时会返回待审批的运行编号，请到人工审批查看。</p><pre id="mcp">${esc(JSON.stringify({ mcpServers: { forgemind: { command: state.me.team ? "forgemind" : state.executable, args: ["mcp"], env: { FORGEMIND_PORT: location.port, ...(state.me.team ? { FORGEMIND_ACCESS_TOKEN: "<personal-access-token>" } : {}) } } } }, null, 2))}</pre>${btn("复制配置", "copy", "copyMcp", "border")}`}`,
  );
}
function pages() {
  nav();
  head();
  if (tab === 11) return quickStart.render();
  if (tab === 1) return board();
  if (tab === 10) {
    $("surface").innerHTML = dashboard.render();
    dashboard.bind();
    return;
  }
  if (tab === 8 || tab === 9) {
    $("surface").innerHTML = tab === 8 ? automationPage() : membersPage();
    return;
  }
  $("surface").innerHTML =
    tab === 0
      ? page(
          "智能体配置",
          "配置当前工作流的模型行为和检索策略。切换工作流可以维护不同的助手。",
          `<div class="config">${flowFields()}${btn("保存版本", "check", "save", "primary")}<div class="line"></div>${item("模型服务", esc(state.provider.model), "box", "nav:4")}${item("本地知识库", state.docs.length + " 份文档", "book-open", "nav:2")}${item("业务工具", "从 OpenAPI、Swagger 或 MCP 接入工具", "plug", "nav:6")}</div>`,
        )
      : tab === 2
        ? knowledge()
        : tab === 3
          ? services()
          : tab === 4
            ? providerPage()
            : tab === 6
              ? toolsPage()
              : tab === 7
                ? approvalsPage()
                : runHistory.render();
  if (tab === 5) runHistory.bind();
}
async function navigate(i, historyScope) {
  $("app").classList.remove("show");
  if (state.me.role === "editor" && [4, 7, 8, 9].includes(i))
    throw Error("当前角色没有此权限");
  if (i === 8) await loadAutomations();
  if (i === 9) members = await api("/members");
  if (i === 6) tools = await api("/tools");
  if (i === 7) {
    approvals = await api("/runs?approvals=true");
    state.waiting = approvals.filter((r) => r.status === "waiting").length;
  }
  if (i === 5)
    await runHistory.load(tab === 5 ? "refresh" : "first", historyScope);
  if (i === 10) await dashboard.load();
  if (inspectingRun() || inspectingRun(i)) last = null;
  if (i < 2 && activeChat) {
    try {
      await readChat(activeChat.id);
    } catch (error) {
      activeChat.uncertain = true;
      notify(error.message);
    }
  }
  if (tab === 11 && i !== 11) quickStart.dismiss();
  tab = i;
  dirty = false;
  pages();
  showSide(innerWidth > 880 ? (i < 2 ? "chat" : i === 2 ? "search" : "") : "");
  $("surface").scrollTop = 0;
}
async function execute(s) {
  if (busy) return;
  const blocked = chatBlock(activeChat);
  if (blocked) {
    showSide("chat");
    notify(blocked);
    return;
  }
  if (!s.trim()) {
    showSide("chat");
    $("message")?.focus();
    return;
  }
  busy = true;
  buffer = s.trim();
  head();
  showSide("chat");
  try {
    if (activeChat) {
      const previous = activeChat;
      await readChat(previous.id);
      if (chatChanged(previous) || chatBlock(activeChat)) {
        notify(
          chatBlock(activeChat) ||
            ui(
              "会话已更新。请先核对最新结果，本次未发送。",
              "Chat updated. Check the latest result. Your message was not sent.",
            ),
        );
        return;
      }
    }
    const previous = activeChat;
    last = null;
    try {
      last = await api(flowPath() + "/run", "POST", {
        question: buffer,
        conversation_id: previous?.id,
        expected_provider: state.provider,
        version: entry.version,
      });
    } catch (error) {
      if (!previous) throw error;
      // The server may have committed a turn even if its HTTP reply was lost.
      // Only read receipts here. Never retry the workflow automatically.
      try {
        await readChat(previous.id);
      } catch {
        previous.uncertain = true;
        throw error;
      }
      if (chatChanged(previous)) {
        if (last?.question === buffer) setTestInput("");
        notify(
          ui(
            "已恢复会话，请核对最新结果，勿重复发送。",
            "Chat restored. Check the latest result before sending again.",
          ),
        );
        return;
      }
      if (activeChat.status === "running") activeChat.uncertain = true;
      throw error;
    }
    setTestInput("");
    if (activeChat) {
      activeChat.count++;
      activeChat.last_run_id = last.id;
      activeChat.messages.push({ id: last.id, question: last.question });
      syncChatRun(last);
    }
    if (last.status === "waiting") {
      state.waiting++;
      nav();
    }
  } finally {
    busy = false;
    head();
    showSide("chat");
  }
}
function publication() {
  showDialog(
    "发布到本机",
    `<h2>${esc(f.name)} · v${entry.version}</h2><p class="empty">本机应用页、API 和 MCP 客户端可调用此版本。以后修改草稿需重新发布。重新发布将使旧发布中的待审批申请失效。</p>${toolNotice(f)}${flowUses(f, "retrieve") ? `<p class="story">${retrievalLabel(f)} · Top ${f.top_k}。使用范围内文档的最新内容。</p>` : ""}${entry.published ? tag("将替换已发布的 v" + entry.published) : ""}<pre>${esc(endpoint(entry.id))}</pre>`,
    btn("取消", "", "close", "border") +
      btn("确认发布", "upload", "on", "primary"),
  );
}
function importDialog() {
  showDialog(
    "导入知识库",
    field(
      "选择文件",
      '<input type="file" id="files" multiple accept=".md,.markdown,.txt,.pdf">',
      "支持 UTF-8 文本、Markdown 和带文字的 PDF。每份 ≤10 MiB，正文 ≤8 MiB。成功后同名文档将被替换。" +
        (state.embedding?.enabled
          ? "导入后后台生成向量，关键词检索可立即使用。"
          : ""),
    ) + '<p id="progress"></p>',
    btn("取消", "", "close", "border") +
      btn("导入并索引", "upload", "add", "primary"),
  );
}
async function upload(files) {
  if (!files.length) throw Error("请选择文档");
  const failed = [];
  let ok = 0;
  for (const file of files) {
    if ($("progress")) $("progress").textContent = "正在处理 " + file.name;
    const data = new FormData();
    data.append("file", file);
    try {
      await api("/docs", "POST", data);
      ok++;
    } catch (e) {
      failed.push(file.name + " · " + e.message);
    }
  }
  $("dialog").close();
  hits = [];
  keyword = "";
  last = null;
  await refresh();
  await navigate(tab);
  if (ok && state.embedding?.enabled) scheduleIndexRefresh(true);
  if (failed.length)
    showDialog(
      `已导入 ${ok} 个文件`,
      `<p class="error">${esc(failed.join("\n"))}</p>`,
    );
  else notify(`已导入 ${ok} 个文件`);
}
function docExcerpt(hit) {
  showDialog(
    "检索片段",
    `<b>${esc(hit.name)} · 第 ${hit.chunk} 段</b><p class="sm">${rankInfo(hit)}</p><div class="line"></div><p translate="no" class="story">${esc(hit.text)}</p>`,
    (state.docs.some((d) => d.id === hit.id)
      ? btn("查看当前原文", "file-text", "doc:" + hit.id, "border")
      : "<small>原文已删除，当前为运行快照。</small>") +
      btn("关闭", "", "close", "primary"),
  );
}
async function copy(s) {
  try {
    await navigator.clipboard.writeText(s);
    notify("已复制");
  } catch {
    showDialog(
      "手动复制",
      `<textarea id="manual" rows="10" readonly>${esc(s)}</textarea>`,
    );
    $("manual").select();
  }
}
async function saveFlow(create = false, yaml = false) {
  // The server requires an explicit scope when changing a restricted workflow.
  if (
    yaml &&
    f.document_ids?.length &&
    !/^document_ids:\s*(?:-\s*\d|\[\s*\d)/m.test($("code").value) &&
    !confirm(
      "当前工作流已指定文档。请检查 document_ids，空数组会改为检索全部文档，省略字段会导致保存失败。继续保存？",
    )
  )
    return;
  let body = yaml
    ? { yaml: $("code").value }
    : {
        flow: create
          ? {
              ...f,
              graph: undefined,
              name: $("newName").value.trim(),
              steps: kinds[+$("newKind").value][1].split(" "),
            }
          : readForm(),
      };
  if (!create) body.version = entry.version;
  if (create && !canReplaceInput("")) return;
  // The refresh replaces the entire editor. Keep the submitted snapshot
  // stable until it finishes, including saves from the keyboard.
  const workspace = q(".workspace");
  workspace.inert = true;
  if ($("saved")) $("saved").textContent = ui("保存中…", "Saving…");
  try {
    const saved = await api(
      create ? "/flows" : flowPath(),
      create ? "POST" : "PUT",
      body,
    );
    if (create) {
      setTestInput("");
      mode = "graph";
    } else if (!yaml && f.graph) storePos();
    $("dialog").close();
    await refresh(saved.id);
    await navigate(create ? 1 : tab);
    notify(`已保存 v${entry.version}`);
  } finally {
    workspace.inert = false;
    if ($("saved")) $("saved").textContent = dirty ? fmText("未保存") : "";
  }
}
function guideOptions() {
  showDialog(
    "使用指南",
    `<h3>1　先导入一份文档</h3><p class="empty">打开知识库导入资料。导入后可先做一次检索测试，核对正文片段。</p>
 <h3>2　选择工作流</h3><p class="empty">通过左上角切换。固定检索适合根据资料作答。自主检索额外调用支持工具的模型。原文检索直接展示片段。在编排中设置关键词、语义或混合检索，并指定允许检索的文档。</p>
 <h3>3　试用条件分支</h3><p class="empty">在「工作流 → 模板」中创建「工单分流」，分别输入“补开发票”和“修改地址”。点击节点修改规则、插入步骤或重新连线。保存版本后试运行。</p>
 <h3>4　运行与核对</h3><p class="empty">发送问题，核对回答、引用和轨迹。默认单次运行。选择「新建会话」可让模型参考之前成功的问答。</p>
 <h3>5　接入业务 API</h3><p class="empty">在「业务工具」导入 OpenAPI、连接 MCP 或手动注册接口。在画布中插入「多工具 Agent」「变量映射」或「结构化输出」。写入前请在「人工审批」核对请求，试运行也可能操作外部系统。</p>
 <h3>6　自动运行</h3><p class="empty">发布工作流后，在「自动化」绑定发布版本，选择 Webhook、按间隔或每日定时，可选群机器人通知。重新发布后请创建新的触发器。</p>
 <h3>${ui("7　排查失败与恢复版本", "7　Diagnose failures and restore versions")}</h3><p class="empty">${ui("在「运行看板」点开失败记录，选择「调试助手」查看失败节点与修复建议。通过工作流顶部的「版本」对比、复制或恢复草稿。修复和恢复都不会自动发布。", "Open a failure in Dashboard and choose Debug assistant. Use Versions in the workflow toolbar to compare, copy or restore drafts. Fixes and restores never auto-publish.")}</p>
 <small>记录会保存问题、回答、命中的原文片段与流程快照。删除资料后，已有快照仍保留，需在运行记录中单独删除。</small>`,
    btn("打开知识库", "book-open", "nav:2", "primary"),
  );
}
async function action(a) {
  const [key, val] = a.split(":"),
    n = Number(val);
  if (busy && key !== "theme") {
    notify("请等待当前运行完成");
    return;
  }
  const editing = Boolean(f.graph && tab === 1 && mode === "graph");
  const keepDraft =
    editing && ["config", "node", "dismiss", "graph"].includes(key);
  if (
    editing &&
    (keepDraft ||
      ["link", "altlink", "save", "insert", "altinsert", "cut"].includes(key))
  )
    readGraphEditor();
  if (!["node", "link", "altlink"].includes(key) && graphLink) {
    graphLink = null;
    drawGraph();
  }
  if (dirty && ["run", "send", "rerun", "publish", "download"].includes(key))
    throw Error("请先保存当前配置");
  if (key === "pick") {
    if (n === entry.id && tab === 1) {
      $("dialog").close();
      $("app").classList.remove("show");
      return;
    }
    if (n !== entry.id && !canReplaceInput("")) return;
  }
  if (
    dirty &&
    !keepDraft &&
    [
      "templates",
      "nav",
      "new",
      "refresh",
      "config",
      "nodes",
      "node",
      "graph",
      "yaml",
      "dismiss",
      "chat",
      "trace",
      "clear",
      "pick",
      "guide",
      "import",
    ].includes(key)
  ) {
    if (!fmConfirm("当前修改尚未保存，确定放弃修改？")) return;
    dirty = false;
    if (f.graph) {
      f = structuredClone(entry.flow);
      undoStack = [];
      redoStack = [];
      syncGraph();
    }
    pages();
    showSide("");
  }
  if (await diagnostics.action(a)) return;
  if (await quickStart.action(a)) return;
  if (await workflowVersions.action(a)) return;
  if (await dashboard.action(a)) return;
  if (await workflowEdits.action(a)) return;
  if (await designerAction(a)) return;
  if (await workspaceAction(a)) return;
  if (await automationAction(a)) return;
  if (await toolAction(a)) {
    if (key === "approve" || key === "reject") {
      const fresh = await api("/approvals/waiting");
      state.waiting = fresh.count;
      nav();
    }
    return;
  }
  switch (key) {
    case "menu":
      $("app").classList.toggle("show");
      break;
    case "theme":
      document.body.classList.toggle("dark");
      localStorage.setItem("theme", document.body.className);
      nav();
      $("app").classList.remove("show");
      break;
    case "nav":
      $("dialog").close();
      await navigate(n);
      break;
    case "refresh":
      await refresh();
      await navigate(tab);
      break;
    case "help":
      guideOptions();
      break;
    case "switch":
      switcher();
      break;
    case "new":
      showDialog(
        "新建工作流",
        field(
          "名称",
          '<input id="newName" maxlength="64" placeholder="给工作流起个名字">',
        ) +
          field(
            "执行方式",
            select(
              "newKind",
              kinds.map(([s], i) => [i, s]),
              0,
            ),
            "继承当前工作流的提示词、温度、检索方式、检索上限与文档范围。",
          ),
        btn("从模板创建", "layers", "templates", "border") +
          btn("创建", "plus", "create", "primary"),
      );
      break;
    case "removeFlow":
      if (
        !confirm(
          "删除「" +
            f.name +
            "」？此操作不可撤销。运行快照和共享知识库会保留。",
        )
      )
        return;
      await api(flowPath(), "DELETE", { version: entry.version });
      $("dialog").close();
      setTestInput("");
      mode = "graph";
      await refresh();
      await navigate(1);
      break;
    case "create":
      await saveFlow(true);
      break;
    case "pick":
      $("dialog").close();
      $("app").classList.remove("show");
      if (n !== entry.id) {
        await refresh(n);
        setTestInput("");
      }
      mode = "graph";
      await navigate(1);
      break;
    case "save":
    case "saveYaml":
      await saveFlow(false, key === "saveYaml");
      break;
    case "download": {
      const url = URL.createObjectURL(
        new Blob([entry.yaml], { type: "text/yaml" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `flow-${entry.id}-v${entry.version}.yaml`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      break;
    }
    case "close":
      $("dialog").close();
      break;
    case "dismiss":
      showSide("");
      break;
    case "demoSpec": {
      const demo = await api("/examples/openapi");
      await toolAction("openApi");
      $("specText").value = demo.spec;
      break;
    }
    case "practicePreview":
      await designerAction("designer");
      await designerAction("design-practice");
      if ($("dialog").open && $("design-request"))
        await designerAction("design-preview");
      break;
    case "templates":
      await templatesDialog();
      break;
    case "template":
      confirmTemplate(
        catalog[n].flow,
        catalog[n].flow.graph?.nodes.some(isToolNode),
        catalog[n].sample,
      );
      break;
    case "blankFlow":
      confirmTemplate(
        inheritGraph(
          {
            start: "intro",
            nodes: [
              {
                id: "intro",
                kind: "template",
                text: "{{question}}",
                next: "output",
              },
            ],
          },
          "新工作流",
        ),
      );
      break;
    case "cloneFlow":
      confirmTemplate(graphCopy());
      break;
    case "loadTemplate":
      loadTemplateDialog();
      break;
    case "previewTemplate":
      await previewTemplate();
      break;
    case "createTemplate":
      await createTemplate();
      break;
    case "link":
    case "altlink":
      selectPort(n, key === "altlink");
      break;
    case "insert":
    case "altinsert":
      insertDialog(n, key === "altinsert");
      break;
    case "addNode":
      insertNode(n);
      break;
    case "cut":
      removeNode(n);
      break;
    case "revert":
      if (!dirty || confirm("放弃本次未保存的修改？")) {
        undoStack = [];
        redoStack = [];
        await refresh();
        await navigate(1);
      }
      break;
    case "node":
      if (graphLink) {
        connect(n);
        break;
      }
      showSide("node" + n);
      break;
    case "config":
      if (mode === "yaml") {
        mode = "graph";
        board();
      }
      showSide("config");
      break;
    case "chat":
    case "trace":
    case "search":
      showSide(key);
      break;
    case "graph":
    case "yaml":
      mode = key;
      board();
      if (side.startsWith("node") || side === "config") showSide("chat");
      break;
    case "plus":
    case "minus":
      zoomGraph(key === "plus" ? 1 : -1);
      break;
    case "fit":
    case "reset":
      reset();
      break;
    case "align":
      remember(pos);
      pos = layout();
      storePos();
      board();
      reset();
      break;
    case "undo":
    case "redo": {
      let [src, dest] =
        key === "undo" ? [undoStack, redoStack] : [redoStack, undoStack];
      if (src.length) {
        dest.push(pos);
        pos = src.pop();
        storePos();
        board();
        reset();
      }
      break;
    }
    case "run":
      if (side !== "chat" && !$("sampleQ")) {
        showSide("chat");
        $("message")?.focus();
        break;
      }
      await execute($("sampleQ")?.value ?? buffer);
      break;
    case "send":
      await execute(buffer);
      break;
    case "rerun":
      if (canReplaceInput(last.question)) await execute(last.question);
      break;
    case "sampleYes":
    case "sampleNo":
    case "sampleOrder":
    case "example": {
      const sample =
        key === "example"
          ? "单个文档上限为多少？"
          : key === "sampleOrder"
            ? val
            : branchSample(key === "sampleYes");
      if (!canReplaceInput(sample)) break;
      setTestInput(sample);
      $("message").value = buffer;
      $("message").focus();
      break;
    }
    case "clear":
      if (!canReplaceInput("")) break;
      activeChat = null;
      last = null;
      setTestInput("");
      showSide("chat");
      break;
    case "copy":
      await copy(last.answer);
      break;
    case "publish":
      publication();
      break;
    case "on":
    case "off": {
      const w = key === "on" ? entry : state.flows.find((x) => x.id === n);
      if (
        key === "off" &&
        !confirm("撤回发布后，该版本不再接受 API 和 MCP 调用。继续？")
      )
        return;
      await api("/flows/" + w.id + "/publish", "PUT", {
        enabled: key === "on",
        expected_provider: state.provider,
        expected_published: w.published ?? 0,
        expected_revision: w.published_revision || "",
        version: w.version,
      });
      $("dialog").close();
      await refresh();
      await navigate(3);
      notify(key === "on" ? "已发布至本机" : "已撤回");
      break;
    }
    case "appUrl":
      await copy(location.origin + "/app/" + n);
      break;
    case "curl":
      await copy(endpoint(n));
      break;
    case "copyMcp":
      await copy($("mcp").textContent);
      break;
    case "import":
      importDialog();
      break;
    case "index":
      fillVectors().catch(failure);
      break;
    case "indexRefresh":
      await refreshIndex();
      notify("已刷新索引状态");
      break;
    case "add":
      {
        const files = [...$("files").files];
        const duplicates = files
          .map((d) => d.name.trim())
          .filter(
            (name, i, all) =>
              state.docs.some((d) => d.name === name) ||
              all.indexOf(name) !== i,
          );
        if (
          duplicates.length &&
          !confirm("确认替换以下同名文档？\n" + duplicates.join("\n"))
        )
          break;
        await upload(files);
      }
      break;
    case "guide": {
      const name = "ForgeMind-入门指南.md";
      if (
        state.docs.some((d) => d.name === name) &&
        !confirm("将替换同名文档，继续？")
      )
        return;
      const response = await fetch("/guide.md");
      if (!response.ok) throw Error("入门指南读取失败");
      await upload([new File([await response.text()], name)]);
      break;
    }
    case "doc": {
      const d = await api("/docs/" + n);
      showDialog(
        esc(d.doc.name),
        `<p class="sm">${d.doc.chunks} 个片段 · ${date(d.doc.created_at)}</p><div class="line"></div><p translate="no" class="story">${esc(d.body)}</p>`,
      );
      break;
    }
    case "src":
      docExcerpt(last.hits[n]);
      break;
    case "hit":
      docExcerpt(hits[n]);
      break;
    case "test": {
      const testButton = q('[data-do="test"]');
      testButton.disabled = true;
      const settings = testSettings;
      const query = (keyword = $("query").value);
      hits = [];
      $("hits").textContent = "正在检索…";
      try {
        if (!query.trim()) throw Error("请输入查询内容。");
        const { retrieval, document_ids, top_k } = checkedRetrieval();
        const result = await api("/search", "POST", {
          query,
          k: top_k,
          retrieval,
          document_ids,
        });
        if (settings !== testSettings || keyword !== query || !$("hits")) break;
        hits = result;
        $("hits").innerHTML = hits.length
          ? hitResults()
          : "<p class='muted'>所选范围没有匹配片段，请调整查询内容或文档范围。</p>";
      } catch (e) {
        if (settings === testSettings && keyword === query && $("hits"))
          $("hits").innerHTML = `<p class="error">${esc(e.message)}</p>`;
      } finally {
        testButton.disabled = false;
        if (state.embedding?.running) refreshIndex().catch(failure);
      }
      break;
    }
    case "removeDoc":
      if (
        confirm(
          "删除此文档和检索索引？指定此文档的工作流需要重新配置范围。已有运行记录中的快照会保留。",
        )
      ) {
        await api("/docs/" + n, "DELETE");
        hits = [];
        last = null;
        await refresh();
        await navigate(2);
      }
      break;
    case "saveModel": {
      const provider = {
        base: $("base").value.trim(),
        model: $("modelName").value.trim(),
      };
      if (
        !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(provider.base) &&
        !confirm("问题和命中的资料会交给所填写的服务。确认信任此地址并保存？")
      )
        return;
      await api("/provider", "PUT", {
        provider,
        key: $("forget")?.checked ? "" : $("key").value.trim() || null,
      });
      last = null;
      await refresh();
      await navigate(4);
      notify("服务配置已保存");
      break;
    }
    case "testModel": {
      if (dirty) throw Error("请先保存配置");
      $("connection").textContent = "正在请求已保存的模型…";
      try {
        const d = await api("/provider/test", "POST", {});
        $("connection").textContent = "连接成功 · " + d.text.slice(0, 180);
      } catch (e) {
        if ($("connection")) $("connection").textContent = e.message;
      }
      break;
    }
    case "history":
      await runHistory.action(val);
      break;
    case "record":
      last = await api("/runs/" + n);
      showSide("chat");
      break;
    case "removeRun":
      if (fmConfirm("删除本次运行记录和引用快照？")) {
        await api("/runs/" + n, "DELETE");
        await navigate(5);
      }
      break;
  }
}
let pending = false;
async function dispatch(a) {
  if (pending) {
    if (a === "close" && $("diagnosis")) diagnostics.close();
    if (a === "close" && $("version-layout")) workflowVersions.close();
    if (a === "close" && $("edit-message")) workflowEdits.close();
    if (a === "close" && $("design-request")) designerAction.close();
    return;
  }
  pending = true;
  try {
    await action(a);
  } catch (e) {
    failure(e);
  } finally {
    pending = false;
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (suppress) {
    suppress = false;
    return;
  }
  if (e.target === $("app")) $("app").classList.remove("show");
  if (b) dispatch(b.dataset.do);
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "message" || t.id === "sampleQ") setTestInput(t.value, true);
  if (t.id === "temp") $("tempval").textContent = t.value;
  if (t.id === "kind" && $("kindhint")) {
    $("kindhint").textContent = kinds[+t.value][2];
    updateRetrieval();
  }
  if (t.closest(".retrieval")) updateRetrieval();
  if (side === "search" && (t.id === "query" || t.closest(".retrieval"))) {
    keyword = $("query").value;
    testSettings = readRetrieval();
    hits = [];
    $("hits").replaceChildren();
    return;
  }
  if (t.id === "filter") {
    let count = 0;
    all("tbody tr").forEach((row) => {
      row.hidden = !row.cells[0].textContent
        .toLowerCase()
        .includes(t.value.toLowerCase());
      if (!row.hidden) count++;
    });
    $("empty").hidden = !!count;
  }
  if (
    !t.closest("dialog") &&
    ((t.closest(".graph-editor") && t.id !== "sampleQ") ||
      t.closest(".retrieval") ||
      [
        "name",
        "prompt",
        "temp",
        "topk",
        "kind",
        "code",
        "base",
        "modelName",
        "key",
        "forget",
      ].includes(t.id))
  ) {
    markEdited();
    if (t.closest(".graph-editor")) {
      readGraphEditor();
      drawGraph();
    }
  }
});
document.addEventListener("keydown", (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === "s" &&
    !e.isComposing &&
    tab < 2 &&
    !$("dialog").open
  ) {
    e.preventDefault();
    if (dirty) dispatch(tab === 1 && mode === "yaml" ? "saveYaml" : "save");
    return;
  }
  if (e.key === "Escape" && !$("dialog").open) {
    if (graphLink) {
      graphLink = null;
      drawGraph();
      return;
    }
    if ($("app").classList.contains("show")) $("app").classList.remove("show");
    else if (side) dispatch("dismiss");
  }
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.isComposing &&
    e.target.id === "message"
  ) {
    e.preventDefault();
    dispatch("send");
  }
});
function protectDraft(e) {
  if (
    dirty ||
    inputEdited ||
    designerAction.hasUnsavedChanges() ||
    workflowEdits.hasUnsavedChanges() ||
    workflowVersions.hasUnsavedChanges() ||
    diagnostics.isSaving()
  ) {
    e.preventDefault();
    e.returnValue = "";
  }
}
window.addEventListener("beforeunload", protectDraft);
document.body.classList.toggle(
  "dark",
  localStorage.getItem("theme") === "dark",
);
// Refresh pending requests from an app or MCP without discarding local edits.
let checkingQueue = false;
async function updateQueue() {
  const blocked = () =>
    !state || document.hidden || pending || busy || dirty || $("dialog").open;
  if (checkingQueue || blocked()) return;
  checkingQueue = true;
  try {
    const summary = await api("/approvals/waiting");
    if (blocked()) return;
    if (state.waiting !== summary.count) {
      state.waiting = summary.count;
      nav();
    }
    if (
      tab === 7 &&
      (summary.latest !==
        (approvals.find((r) => r.status === "waiting")?.id ?? null) ||
        summary.count !==
          approvals.filter((r) => r.status === "waiting").length ||
        approvals.some((r) => r.status === "processing"))
    ) {
      const rows = await api("/runs?approvals=true");
      if (!blocked() && tab === 7) {
        approvals = rows;
        $("surface").innerHTML = approvalsPage();
      }
    }
    if (
      last?.approval &&
      ["waiting", "processing"].includes(last.status) &&
      !blocked()
    ) {
      const current = await api("/runs/" + last.id);
      if (
        !blocked() &&
        current.id === last?.id &&
        current.status !== last.status
      )
        updateReviewedRun(current);
    }
  } catch {
    // A background check must never hide the editor or resend a request.
  } finally {
    checkingQueue = false;
  }
}
function openTemplatesLink() {
  const target = {
    "#start": "nav:11",
    "#edit": "edit-flow",
    "#designer": "designer",
    "#templates": "templates",
    "#tools": "nav:6",
    "#automations": "nav:8",
    "#history": "nav:5",
    "#dashboard": "nav:10",
    "#versions": "versions",
    "#members": state.me.team ? "nav:9" : null,
    "#approvals": "nav:7",
  }[location.hash];
  if (!target) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (
    pending ||
    !designerAction.close() ||
    !workflowEdits.close() ||
    !workflowVersions.close() ||
    !diagnostics.close()
  )
    return;
  return dispatch(target);
}
refresh()
  .then(() => navigate(quickStart.firstVisit() ? 11 : 1))
  .then(() => {
    window.addEventListener("hashchange", openTemplatesLink);
    window.addEventListener("focus", updateQueue);
    setInterval(updateQueue, 15000);
    return openTemplatesLink();
  })
  .catch(failure);
