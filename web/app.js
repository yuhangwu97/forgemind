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
  timer,
  z = 1,
  dx = 0,
  dy = 0,
  scale = 1,
  dirty = false;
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
  if (!res.ok) throw Object.assign(Error(data.error || "请求失败"), { status: res.status });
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
    resetRetrieval();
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
    generate: [(entry.provider || state.provider).model, "LLM"],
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
    plan: `<p class="story">模型通过工具调用，在搜索知识库与直接回答之间选择。该步骤会增加一次模型调用。</p><div class="line"></div>${item("模型服务", esc((entry.provider || state.provider).model), "box", "nav:4")}`,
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
      item("模型服务", esc((entry.provider || state.provider).model), "box", "nav:4"),
    output:
      item("试运行", "查看回答和检索来源", "play", "chat") +
      item("本地 API", "查看发布与调用方式", "plug", "publish"),
  };
  return (
    panelHead(nodes[k][0]) +
    `<div class="scroll">${content[k]}</div><div class="panelfoot spread">${btn("调整流程", "settings-2", "config")}${["generate", "retrieve"].includes(k) ? btn("保存版本", "check", "save", "primary") : btn("试运行", "play", "run", "primary")}</div>`
  );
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

function providerPage() {
  const p = state.provider;
  return page(
    "模型服务",
    ui("设置默认服务，或为不同工作流指定模型。", "Set a default service or choose a model per workflow."),
    `<div class="config">
 ${field("Base URL", `<input type="url" id="base" autocomplete="off" value="${esc(p.base)}">`, "填写到 /v1 等服务前缀，不带 /chat/completions。仅本机允许 HTTP。")}
 ${field("模型名称", `<input id="modelName" value="${esc(p.model)}">`)}
 ${field("API Key", `<input type="password" autocomplete="new-password" placeholder="${state.has_key ? "已设置，留空可保留" : "本机无需密钥时留空"}" id="key">`, "只保存在服务进程内存中。更换地址后不会沿用原密钥。")}
 ${state.has_key ? '<label class="flex"><input type="checkbox" id="forget">清除当前密钥</label><br>' : ""}
 <p class="muted">模型会收到问题、系统提示词和命中的文档片段。请仅连接你信任的服务。更改模型后，涉及生成的已发布流程需重新发布。</p><br>
 <div class="flex">${btn("保存配置", "check", "saveModel", "primary")}${btn("测试已保存的连接", "plug", "testModel", "border")}</div>
 <p id="connection" class="story" style="margin-top:20px"></p></div>${providerRoutes.render()}`,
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
                `<details ${w.id === entry.id || list.length === 1 ? "open" : ""}><summary>${I("chevron-right", "chev")} ${esc(w.published_name)}　${tag("已发布 v" + w.published, true)}　<code>flow_${w.id}</code></summary><div class="app-links"><a href="/app/${w.id}${w.has_pages?'/records':''}" target="_blank" rel="noopener">${I("arrow-up-right")} 打开应用</a>${btn("复制本机链接", "copy", "appUrl:" + w.id, "border")}</div><pre>${esc(endpoint(w.id))}</pre>${btn("复制请求", "copy", "curl:" + w.id, "border")} ${state.me.role==="admin"?btn("撤回发布", "", "off:" + w.id):""}</details>`,
            )
            .join("")
        : `<p class="empty">还没有已发布的工作流。</p>`) +
      `<br>${state.me.role==="admin"?btn("发布当前工作流", "upload", "publish", "border"):btn(ui("申请发布","Request release"),"upload","release-submit","border")}<div class="line"></div>
 <h3>MCP · 标准输入输出</h3>${!["127.0.0.1", "localhost"].includes(location.hostname) ? ui("请在运行 Studio 的主机配置本地 stdio 客户端或使用上方 HTTPS API。", "Configure stdio on the Studio host or use the HTTPS API above.") : `<p>保持工作台运行，将以下配置中的服务器添加到本机 MCP 客户端。客户端可调用所有已发布的工具，回答可能包含资料原文。工作流暂停时会返回待审批的运行编号，请到人工审批查看。</p><pre id="mcp">${esc(JSON.stringify({ mcpServers: { forgemind: { command: state.me.team ? "forgemind" : state.executable, args: ["mcp"], env: { FORGEMIND_PORT: location.port, ...(state.me.team ? { FORGEMIND_ACCESS_TOKEN: "<personal-access-token>" } : {}) } } } }, null, 2))}</pre>${btn("复制配置", "copy", "copyMcp", "border")}`}`,
  );
}
function publication() {
  showDialog(
    ui("发布业务应用", "Publish app"),
    `<h2>${esc(f.name)} · v${entry.version}</h2><p class="desc">${entry.published ? ui("重新发布后，原申请人仍有访问权限时可查旧版审批进度。旧版待审和接续入口会失效，请先办结在途申请。","Complete open requests first. Applicants with current access retain read-only access to prior approval status. Old approvals and handoffs expire.") : ui("确认分发范围和审批后的操作，再交给团队使用。","Check who can use the app and what approval will trigger.")}</p>${flowUses(f, "retrieve") ? `<p class="story">${retrievalLabel(f)} · Top ${f.top_k}。使用范围内文档的最新内容。</p>` : ""}${entry.published ? tag("将替换已发布的 v" + entry.published) : ""}${releaseDesk.checklist(entry)}${publicationSettings()}${toolNotice(f)}<details><summary>${ui("查看 API 调用示例","API example")}</summary><pre>${esc(endpoint(entry.id))}</pre></details>`,
    btn("取消", "", "close", "border") + releaseDesk.footer(entry),
  );
  bindPublication();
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
              read_policy: undefined,
              form: undefined,
              delivery: undefined,
              workspace: undefined,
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
 <h3>5　接入业务 API</h3><p class="empty">在「连接器中心」导入 OpenAPI、连接 MCP 或手动注册接口。在画布中插入「多工具 Agent」「变量映射」或「结构化输出」。写入前请在「人工审批」核对请求，试运行也可能操作外部系统。</p>
 <h3>6　自动运行</h3><p class="empty">发布工作流后，在「自动化」绑定发布版本，选择 Webhook、按间隔或每日定时，可选群机器人通知。重新发布后请创建新的触发器。</p>
 <h3>${ui("7　排查失败与恢复版本", "7　Diagnose failures and restore versions")}</h3><p class="empty">${ui("在「业务运营中心」点开失败记录，选择「调试助手」查看失败节点与修复建议。通过工作流顶部的「版本」对比、复制或恢复草稿。修复和恢复都不会自动发布。", "Open a failure in Dashboard and choose Debug assistant. Use Versions in the workflow toolbar to compare, copy or restore drafts. Fixes and restores never auto-publish.")}</p>
 <small>记录会保存问题、回答、命中的原文片段与流程快照。删除资料后，已有快照仍保留，需在运行记录中单独删除。</small>`,
    btn("打开知识库", "book-open", "nav:2", "primary"),
  );
}
async function createDshFlow(key, value) {
  const stock = key === "dsh-flow";
  const sample = stock || value === "inventory" ? "USB-C" : "";
  if (!canReplaceInput(sample)) return;
  const tool = await api(stock ? "/dsh/stock-tool" : "/dsh/app-tool", "POST",
    stock ? { scenario: value } : { appId: value });
  const nodes = [{ id: "dsh", kind: "tool", method: tool.method, tool_id: tool.id, next: "output" }];
  if (!stock) nodes.unshift({
    id: "review", kind: "approval", next: "dsh",
    prompt: ui("请核对应用、输入和业务影响，批准后将以申请人的身份调用 ", "Check the input and impact. Approval calls this app as the requester: ") + tool.name,
  });
  const saved = await api("/flows", "POST", { flow: {
    name: tool.name, steps: [], graph: { start: nodes[0].id, nodes },
    top_k: 3, retrieval: "keyword", document_ids: [], temperature: 0.1, prompt: "",
  } });
  mode = "graph";
  await refresh(saved.id);
  setTestInput(sample);
  await navigate(1);
  showSide("chat");
  notify(ui("草稿已创建，可以试运行。", "Draft created. Ready for a trial."));
}
async function action(a) {
  const [key, val] = a.split(":"),
    n = Number(val);
  if (busy && key !== "theme") {
    notify("请等待当前运行完成");
    return;
  }
  if (key === "nav" && !canVisit(n)) throw Error("当前角色没有此权限");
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
  if (key === "studio") return applicationStudio.action(a);
  if (key === "scenario") return await scenarioStudio.action(a);
  if (key === "delivery") return await deliveryDesk.action(a);
  if (key === "case-board") return await caseBoard.action(a);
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
      "dsh-open",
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
  if (key === "provider") return providerRoutes.action(a);
  if (key === "dsh-open") return navigate(12, val);
  if (key === "dsh-flow" || key === "dsh-app-flow") return createDshFlow(key, val);
  if (key === "business-order") return navigate(12, { runId: decodeURIComponent(val) });
  if (await businessInbox.action(a)) return;
  if (await appMarket.action(a)) return;
  if (await stockAssistant.action(a)) {
    if (val === "send") await dshStudio.refreshCount();
    return;
  }
  if (await dshStudio.action(a)) return;
  if (await diagnostics.action(a)) return;
  if (await quickStart.action(a)) return;
  if (await workflowVersions.action(a)) return;
  if (await releaseDesk.action(a)) return;
  if (await dashboard.action(a)) return;
  if (await workflowEdits.action(a)) return;
  if (await designerAction(a)) return;
  if (await workspaceAction(a)) return;
  if (await knowledgeAction(key, n)) return;
  if (await trialAction(key, val)) return;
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
      await navigate(n, n === 12 ? "assistant" : undefined);
      break;
    case "refresh":
      await refresh();
      await navigate(tab, tab === 12 ? dshStudio.refreshScope() : undefined);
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
      if ($("pb") && !$("pb").canClose()) return;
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
    case "publish":
      if(state.me.role!=="admin") return releaseDesk.action("release-submit");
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
        confirm_sharing: Boolean($("as-share-ok")?.checked),
        expected_pending:w.release?.pending_version,
        ...(key === "on" ? {...publishOptions(),review_id:releaseDesk.pending(w)?.id} : {}),
        expected_provider: w.provider || state.provider,
        expected_published: w.published ?? 0,
        expected_revision: w.published_revision || "",
        version: w.version,
      });
      $("dialog").close();
      await refresh();
      if (key==="on") {await navigate(13); releaseDesk.success(w);}
      else { await navigate(3); notify("已撤回"); }
      break;
    }
    case "appUrl":
      await copy(location.origin + "/app/" + n+(state.flows.find(w=>w.id===n)?.has_pages?"/records":""));
      break;
    case "curl":
      await copy(endpoint(n));
      break;
    case "copyMcp":
      await copy($("mcp").textContent);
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
$("dialog").addEventListener("cancel",e=>{
  if ($("pb") && !$("pb").canClose())e.preventDefault();
});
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
  if (knowledgeInput(t)) return;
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
refresh()
  .then(openInitialPage)
  .then(() => {
    window.addEventListener("hashchange", openStudioLink);
    window.addEventListener("focus", updateQueue);
    setInterval(updateQueue, 15000);
    updateQueue();
    return openStudioLink();
  })
  .catch(failure);
