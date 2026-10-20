export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const THEMES: { id: string; label: string }[] = [
  { id: "bento-dark", label: "Bento Grid dark" },
  { id: "bento-light", label: "Bento Grid light" },
  { id: "cosmic-dark", label: "Cosmic Cyber dark" },
  { id: "cosmic-light", label: "Cosmic Cyber light" },
  { id: "swiss-dark", label: "Swiss Architect dark" },
  { id: "swiss-light", label: "Swiss Architect light" },
  { id: "aqua-dark", label: "Aqua Web 2.0 dark" },
  { id: "aqua-light", label: "Aqua Web 2.0 light" },
  { id: "brutalist-dark", label: "Pop Brutalist dark" },
  { id: "brutalist-light", label: "Pop Brutalist light" },
  { id: "steel-dark", label: "Steel Tactical dark" },
  { id: "steel-light", label: "Steel Tactical light" },
  { id: "parchment-dark", label: "Parchment dark" },
  { id: "parchment-light", label: "Parchment light" },
];

export function safeTheme(value: string | undefined): string {
  return THEMES.some((theme) => theme.id === value) ? (value as string) : "cosmic-dark";
}

export function layout(opts: {
  title: string;
  theme: string;
  csrf: string;
  body: string;
  workerStale?: boolean;
  user?: { name: string; email: string; org: string; role: string; orgs: { id: string; name: string }[] };
}): string {
  const themeOptions = THEMES.map(
    (theme) => `<option value="${esc(theme.id)}"${theme.id === opts.theme ? " selected" : ""}>${esc(theme.label)}</option>`,
  ).join("");
  const nav = opts.user
    ? `<nav class="side">
        <a class="brand" href="/"><span>Northline</span><small>Audit desk</small></a>
        <a href="/">Projects</a>
        <a href="/integrations">Integrations</a>
        <a href="/activity">Activity</a>
        <a href="/members">Members</a>
        <a href="/privacy">Privacy</a>
        <form method="post" action="/logout" class="logout">${hidden(opts.csrf)}<button type="submit">Sign out</button></form>
      </nav>`
    : `<nav class="side"><a class="brand" href="/login"><span>Northline</span><small>Audit desk</small></a></nav>`;
  const orgSwitch = opts.user
    ? `<form method="post" action="/org" class="org-switch">${hidden(opts.csrf)}
         <label>Organization <select name="organizationId">${opts.user.orgs
           .map((org) => `<option value="${esc(org.id)}"${org.name === opts.user?.org ? " selected" : ""}>${esc(org.name)}</option>`)
           .join("")}</select></label>
         <button type="submit">Switch</button>
         <span class="role">${esc(opts.user.role)}</span>
       </form>`
    : "";
  const banner = opts.workerStale
    ? `<p class="banner">The crawler worker has no recent heartbeat. Queued crawls stay queued until that separate process is running. Restarting this website does not start the worker.</p>`
    : "";
  return `<!doctype html>
<html lang="en" data-theme="${esc(opts.theme)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="csrf" content="${esc(opts.csrf)}">
  <title>${esc(opts.title)} · Northline</title>
  <link rel="icon" href="/favicon.svg">
  <link rel="stylesheet" href="/assets/app.css">
</head>
<body>
  <a class="skip" href="#content">Skip to content</a>
  <div class="shell">
    ${nav}
    <div class="workspace">
      <header class="top">
        <div>
          <p class="eyebrow">Evidence-backed crawl audits</p>
          <strong>${esc(opts.user?.name ?? "Sign in")}</strong>
          ${opts.user ? `<span class="muted">${esc(opts.user.email)}</span>` : ""}
        </div>
        <div class="top-tools">
          ${orgSwitch}
          <label class="theme-label">Theme <select id="theme">${themeOptions}</select></label>
        </div>
      </header>
      ${banner}
      <main id="content">${opts.body}</main>
    </div>
  </div>
  <script src="/assets/app.js" defer></script>
</body>
</html>`;
}

export function hidden(csrf: string): string {
  return `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
}

export function projectNav(projectId: string, active: string): string {
  const items = [
    ["Overview", ""],
    ["Settings", "/settings"],
    ["Inventory", "/inventory"],
    ["Schedules", "/schedules"],
    ["Remediation", "/remediation"],
    ["Compare", "/compare"],
    ["Activity", "/activity"],
  ];
  return `<nav class="tabs">${items
    .map(([label, suffix]) => {
      const key = suffix || "overview";
      return `<a class="${active === key ? "is-active" : ""}" href="/projects/${esc(projectId)}${suffix}">${label}</a>`;
    })
    .join("")}</nav>`;
}

export function statusPill(status: string): string {
  return `<span class="pill pill-${esc(status)}">${esc(labelStatus(status))}</span>`;
}

export function labelStatus(status: string): string {
  const labels: Record<string, string> = {
    queued: "Queued",
    running: "Running",
    cancel_requested: "Cancel requested",
    cancelled: "Cancelled, partial results",
    completed: "Completed",
    completed_limited: "Stopped at page limit",
    failed: "Failed, partial results kept",
  };
  return labels[status] ?? status;
}

export function observedDirectives(meta: string | null, header: string | null): string {
  const raw = [meta, header].filter(Boolean).join("; ");
  if (/noindex/i.test(raw) || /(^|[,\s])none([,\s]|$)/i.test(raw)) return "noindex observed in the fetched response";
  return "no noindex directive observed in meta robots or X-Robots-Tag";
}
