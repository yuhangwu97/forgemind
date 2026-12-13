"use strict";
const el = (id) => document.getElementById(id);
function decision(approved) {
  const pending = approved === null;
  document.querySelector(".decision").hidden = !pending;
  el("reset").hidden = pending;
  el("review").dataset.state = pending
    ? "waiting"
    : approved
      ? "approved"
      : "declined";
  el("outcome").textContent = pending
    ? "Choose an action to simulate a decision. No data is sent."
    : approved
      ? "Simulated result · Ticket T-001 created for order FM1024."
      : "Declined · The workflow stopped before creating a ticket.";
  el(pending ? "approve" : "reset").focus({ preventScroll: true });
}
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
