"use strict";
const el = (id) => document.getElementById(id);
// Fixed fixtures for the public site. Only Studio can generate or run a workflow.
const icons = {
  order: "M4 4h16v13H9l-5 4zM8 9h8M8 12h4",
  stock: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7 5l10 5",
  map: "M9 4h-4v16h4m6 0h4v-16h-4M9 12h6m-3-3 3 3-3 3",
  review: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 11l3 3 5-5",
};
const lookup = {
  icon: "order",
  title: "Look up order",
  tool: "GET /orders?q=FM1024",
  value: "SKU-7",
  mapping: "/data/sku → sku",
  data: { data: { found: true, sku: "SKU-7" } },
};
const ticket = (text) => ({
  icon: "review",
  title: "Review support ticket",
  tool: "POST /tickets",
  value: "Approval",
  mapping: text,
  data: { text },
});
const examples = {
  order: {
    request:
      "Look up the order, check stock using its SKU, then create a support ticket after approval.",
    steps: [
      lookup,
      {
        icon: "stock",
        title: "Check inventory",
        tool: "GET /inventory/SKU-7",
        value: "12 in stock",
        mapping: "/available → quantity",
        data: { sku: "SKU-7", available: 12 },
      },
      ticket("Order FM1024 · SKU-7 · 12 units available"),
    ],
    result: "Ticket T-001 created for order FM1024.",
  },
  sales: {
    request:
      "Turn a trial request into a ticket with the company name and seat count, pending approval.",
    steps: [
      {
        icon: "order",
        title: "Read the trial request",
        tool: "JSON input",
        value: "12 seats",
        mapping: "/company → customer · /seats → seats",
        data: { company: "Sparrow Studio", seats: 12 },
      },
      {
        icon: "map",
        title: "Prepare the ticket",
        tool: "Text template",
        value: "Draft",
        mapping: "{{vars.customer}} · {{vars.seats}} seats",
        data: { customer: "Sparrow Studio", seats: 12 },
      },
      ticket("Sparrow Studio · 12 seats"),
    ],
    result: "Ticket T-002 created for Sparrow Studio.",
  },
  stock: {
    request:
      "Find the SKU for an order and use the MCP stock tool to return a JSON inventory report.",
    steps: [
      lookup,
      {
        icon: "stock",
        title: "Check inventory",
        tool: "MCP · stock_lookup",
        value: "12 in stock",
        mapping: "sku → stock_lookup.sku",
        data: { sku: "SKU-7", available: 12 },
      },
      {
        icon: "map",
        title: "Return the stock report",
        tool: "JSON output",
        value: "Read only",
        mapping: "/available → quantity",
        data: { sku: "SKU-7", quantity: 12 },
      },
    ],
  },
};

const choices = document.querySelectorAll("[data-example]");
const controls = document.querySelector(".decision");
// The two requests share a proposed draft until the visitor confirms them.
// Keep the whole demo in memory, including the undo stack.
const edits = {
  threshold: ["Below 5", "Below 10"],
  notify: ["Off", "Feishu"],
};
const requests = document.querySelectorAll("[data-edit]");
const saved = new Set();
const pendingEdits = [];
let version = 1;
function showChanges() {
  el("edit-version").textContent = "Draft v" + version;
  for (const button of requests) {
    const key = button.dataset.edit;
    const row = el("diff-" + key);
    const pending = pendingEdits.includes(key);
    const applied = saved.has(key);
    button.setAttribute("aria-disabled", String(applied || pending));
    row.classList.toggle("modified", pending);
    row.cells[1].textContent = edits[key][Number(applied)];
    row.cells[2].textContent = edits[key][Number(applied || pending)];
  }
  const count = pendingEdits.length;
  el("save-edit").disabled = el("undo-edit").disabled = !count;
  el("restart-edit").hidden = version === 1;
  el("edit-help").textContent =
    saved.size + count < requests.length
      ? "Choose a request to preview its effect."
      : count
        ? "Compare both settings before confirming."
        : "Reset to try another edit.";
  const review = pendingEdits.includes("threshold") || saved.has("threshold");
  const impact = review
    ? "With 7 in stock, this order needs approval."
    : "With 7 in stock, this order skips approval.";
  const state = count
    ? count === 1
      ? "1 change pending. "
      : count + " changes pending. "
    : version > 1
      ? "Saved on this page only. "
      : "";
  el("edit-status").textContent = state + impact;
}
for (const button of requests)
  button.onclick = () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    pendingEdits.push(button.dataset.edit);
    showChanges();
  };
el("undo-edit").onclick = () => {
  const removed = pendingEdits.pop();
  showChanges();
  document
    .querySelector('[data-edit="' + removed + '"]')
    .focus({ preventScroll: true });
};
el("save-edit").onclick = () => {
  for (const key of pendingEdits) saved.add(key);
  pendingEdits.length = 0;
  version++;
  showChanges();
  el("restart-edit").focus({ preventScroll: true });
};
el("restart-edit").onclick = () => {
  version = 1;
  saved.clear();
  pendingEdits.length = 0;
  showChanges();
  requests[0].focus({ preventScroll: true });
};
showChanges();

const hint =
  "Expand a step to see its JSON. Approve or decline the sample write.";
let example;
function stepRow(step) {
  const row = document.createElement("li");
  const fields = document.createElement("details");
  const label = document.createElement("summary");
  const preview = document.createElement("pre");
  if (step.icon === "review") row.id = "review";
  label.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg><strong></strong><samp></samp><code></code><span class="mapping"></span>';
  label.querySelector("path").setAttribute("d", icons[step.icon]);
  label.querySelector("strong").textContent = step.title;
  label.querySelector("samp").textContent = step.value;
  label.querySelector("code").textContent = step.tool;
  label.querySelector(".mapping").textContent = step.mapping;
  preview.textContent = JSON.stringify(step.data, null, 2);
  fields.append(label, preview);
  row.append(fields);
  return row;
}

function choose(button) {
  for (const item of choices)
    item.setAttribute("aria-pressed", String(item === button));
  const editing = button.dataset.example === "edit";
  el("edit-demo").hidden = !editing;
  el("workflow").hidden = editing;
  if (editing) return;
  example = examples[button.dataset.example];
  el("request").textContent = "“" + example.request + "”";
  el("trace").replaceChildren(...example.steps.map(stepRow));
  controls.hidden = !example.result;
  el("reset").hidden = true;
  if (!example.result)
    el("trace").querySelector("li:last-child details").open = true;
  el("outcome").textContent = example.result
    ? hint
    : "This workflow only reads data. No approval or write is needed.";
}
function decision(approved) {
  const pending = approved === null;
  controls.hidden = !pending;
  el("reset").hidden = pending;
  el("review").dataset.state = pending
    ? "waiting"
    : approved
      ? "approved"
      : "declined";
  el("review").querySelector("samp").textContent = pending
    ? "Approval"
    : approved
      ? "Approved"
      : "Declined";
  el("outcome").textContent = pending
    ? hint
    : approved
      ? "Simulated result · " + example.result
      : "Declined · The workflow stopped before creating a ticket.";
  el(pending ? "approve" : "reset").focus({ preventScroll: true });
}
for (const option of choices) option.onclick = () => choose(option);
choose(choices[0]);
el("preview").hidden = false;
el("approve").onclick = () => decision(true);
el("decline").onclick = () => decision(false);
el("reset").onclick = () => decision(null);
const docker = el("commands").textContent;
const guidance = el("help").cloneNode(true);
const options = document.querySelectorAll("[data-mode]");
for (const option of options)
  option.onclick = () => {
    for (const item of options)
      item.setAttribute("aria-pressed", String(item === option));
    const team = option.dataset.mode === "docker";
    el("commands").textContent = team
      ? docker
      : docker.replace(
          "docker compose up -d --build",
          "cargo run --locked -- start",
        );
    if (team) el("help").replaceWith(guidance.cloneNode(true));
    else
      el("help").textContent =
        "Use a current stable Rust toolchain and a C compiler. This starts single-user mode. Keep the terminal open while you work.";
    el("copy").textContent = "Copy";
  };
el("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(el("commands").textContent);
    el("copy").textContent = "Copied";
    setTimeout(() => {
      el("copy").textContent = "Copy";
    }, 1800);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el("commands"));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    el("copy").textContent = "Selected";
  }
};
