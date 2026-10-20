const root = document.documentElement;
const select = document.querySelector("#theme");
const stored = localStorage.getItem("northline-theme");
const allowed = new Set([
  "bento-dark", "bento-light", "cosmic-dark", "cosmic-light", "swiss-dark", "swiss-light",
  "aqua-dark", "aqua-light", "brutalist-dark", "brutalist-light", "steel-dark", "steel-light",
  "parchment-dark", "parchment-light",
]);
if (stored && allowed.has(stored)) {
  root.dataset.theme = stored;
  if (select) select.value = stored;
}
select?.addEventListener("change", () => {
  const value = select.value;
  if (!allowed.has(value)) return;
  root.dataset.theme = value;
  localStorage.setItem("northline-theme", value);
  document.cookie = `nl_theme=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
});

const poll = document.querySelector("[data-poll-url]");
if (poll instanceof HTMLElement) {
  const url = poll.dataset.pollUrl;
  const statusNode = document.querySelector("[data-run-status]");
  let last = statusNode?.textContent ?? "";
  const timer = setInterval(async () => {
    if (!url) return;
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) return;
    const body = await response.json();
    const counts = document.querySelector("[data-run-counts]");
    if (counts) {
      counts.textContent = `${body.pagesFetched} fetched, ${body.pagesSkipped} skipped, ${body.pagesFailed} with errors, ${body.queueDepth} queued`;
    }
    if (body.terminal && body.status !== last) {
      clearInterval(timer);
      location.reload();
    }
    last = body.status;
  }, 2000);
}

document.querySelectorAll("[data-print]").forEach((node) => {
  node.addEventListener("click", () => window.print());
});

document.querySelectorAll("[data-confirm]").forEach((node) => {
  node.addEventListener("submit", (event) => {
    const message = node.getAttribute("data-confirm");
    if (message && !window.confirm(message)) event.preventDefault();
  });
});
