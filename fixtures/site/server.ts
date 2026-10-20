import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type FixtureScenario = "issues" | "compare-a" | "compare-b" | "slow" | "flaky";

export interface FixtureHit {
  method: string;
  path: string;
  host: string;
  userAgent: string;
  cookie: string;
}

export interface FixtureHandle {
  origin: string;
  outOrigin: string;
  hits: FixtureHit[];
  outHits: FixtureHit[];
  setScenario: (scenario: FixtureScenario) => void;
  close: () => Promise<void>;
}

export async function startFixture(options: {
  scenario?: FixtureScenario;
  verificationToken?: string | null;
} = {}): Promise<FixtureHandle> {
  const state: { scenario: FixtureScenario } = { scenario: options.scenario ?? "issues" };
  const hits: FixtureHit[] = [];
  const outHits: FixtureHit[] = [];
  let flakyHits = 0;
  const out = createServer((req, res) => {
    outHits.push(record(req));
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("out-of-scope");
  });
  await listen(out);
  const outOrigin = originOf(out);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    hits.push(record(req));
    if (url.pathname === "/robots.txt") return text(res, robots());
    if (url.pathname === "/.well-known/northline-verify.txt") {
      if (!options.verificationToken) return text(res, "missing", 404);
      return text(res, options.verificationToken);
    }
    if (state.scenario === "slow") return slow(url.pathname, res);
    if (state.scenario === "flaky") return flaky(url.pathname, res, () => ++flakyHits);
    if (state.scenario === "compare-a" || state.scenario === "compare-b") return compare(state.scenario, url.pathname, res);
    return issues(url.pathname, outOrigin, res);
  });
  await listen(server);
  return {
    origin: originOf(server),
    outOrigin,
    hits,
    outHits,
    setScenario(scenario: FixtureScenario) {
      state.scenario = scenario;
    },
    close: () => Promise.all([close(server), close(out)]).then(() => undefined),
  };
}

function record(req: IncomingMessage): FixtureHit {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  return {
    method: req.method ?? "GET",
    path: url.pathname,
    host: String(req.headers.host ?? ""),
    userAgent: String(req.headers["user-agent"] ?? ""),
    cookie: String(req.headers.cookie ?? ""),
  };
}

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function originOf(server: ReturnType<typeof createServer>): string {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture port missing");
  return `http://127.0.0.1:${address.port}`;
}

function text(res: ServerResponse, body: string, status = 200): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(body);
}

function html(res: ServerResponse, body: string, status = 200, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  res.end(body);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, "content-type": "text/plain" });
  res.end("redirect");
}

function page(title: string, body: string, description?: string): string {
  const meta = description ? `<meta name="description" content="${description}">` : "";
  return `<!doctype html><html><head><title>${title}</title>${meta}</head><body><h1>${title}</h1>${body}</body></html>`;
}

function robots(): string {
  return ["User-agent: *", "Disallow: /blocked", "", "User-agent: NorthlineAudit", "Disallow: /blocked", "Allow: /", ""].join("\n");
}

function issues(pathname: string, outOrigin: string, res: ServerResponse): void {
  if (pathname === "/") {
    return html(res, page("Fixture Home", `
      <p>Home description is in the meta tag.</p>
      <h2>Routes</h2>
      <a href="/about">About</a>
      <a href="/missing">Missing</a>
      <a href="/go">Go</a>
      <a href="/chain">Chain</a>
      <a href="/loop-a">Loop</a>
      <a href="/title-a">Title A</a>
      <a href="/title-b">Title B</a>
      <a href="/untitled">Untitled</a>
      <a href="/no-desc">No description</a>
      <a href="/canon-ok">Canonical ok</a>
      <a href="/canon-missing">Canonical missing</a>
      <a href="/canon-conflict">Canonical conflict</a>
      <a href="/canon-header">Canonical header</a>
      <a href="/images">Images</a>
      <a href="/blocked">Blocked</a>
      <a href="/leave">Leave</a>
      <a href="${outOrigin}/secret">External</a>
    `, "Home description"));
  }
  if (pathname === "/about") return html(res, page("About", "<a href='/'>Home</a>", "About this fixture"));
  if (pathname === "/missing" || pathname === "/absent") return html(res, page("Missing", "not here"), 404);
  if (pathname === "/go") return redirect(res, "/about");
  if (pathname === "/chain") return redirect(res, "/chain-mid");
  if (pathname === "/chain-mid") return redirect(res, "/about");
  if (pathname === "/loop-a") return redirect(res, "/loop-b");
  if (pathname === "/loop-b") return redirect(res, "/loop-a");
  if (pathname === "/title-a" || pathname === "/title-b") {
    return html(res, page("Shared Fixture Title", "<p>Distinct body.</p>", pathname === "/title-a" ? "Alpha description" : "Beta description"));
  }
  if (pathname === "/untitled") {
    return html(res, `<!doctype html><html><head><meta name="description" content="Has a description"></head><body><h1>No title element</h1></body></html>`);
  }
  if (pathname === "/no-desc") return html(res, `<!doctype html><html><head><title>Page Without Description</title></head><body><h1>Page Without Description</h1></body></html>`);
  if (pathname === "/canon-ok") {
    return html(res, `<!doctype html><html><head><title>Canonical Ok</title><meta name="description" content="Points at about"><link rel="canonical" href="/about"></head><body><h1>Canonical Ok</h1></body></html>`);
  }
  if (pathname === "/canon-missing") {
    return html(res, `<!doctype html><html><head><title>Canonical Missing</title><meta name="description" content="Points at a 404"><link rel="canonical" href="/absent"></head><body><h1>Canonical Missing</h1></body></html>`);
  }
  if (pathname === "/canon-conflict") {
    return html(res, `<!doctype html><html><head><title>Canonical Conflict</title><meta name="description" content="Conflict"><link rel="canonical" href="/about"><meta name="robots" content="noindex,follow"></head><body><h1>Canonical Conflict</h1></body></html>`);
  }
  if (pathname === "/canon-header") {
    return html(
      res,
      `<!doctype html><html><head><title>Canonical Header</title><meta name="description" content="Header conflict"><link rel="canonical" href="/about"></head><body><h1>Canonical Header</h1></body></html>`,
      200,
      { "x-robots-tag": "noindex" },
    );
  }
  if (pathname === "/images") {
    return html(res, `<!doctype html><html><head><title>Images</title><meta name="description" content="Image alt cases"></head><body>
      <h1>Images</h1>
      <img src="/a.png" alt="Fixture diagram">
      <img src="/b.png" alt="">
      <img src="/c.png">
    </body></html>`);
  }
  if (pathname === "/blocked") return html(res, page("Blocked", "this should not be fetched"), 500);
  if (pathname === "/leave") return redirect(res, `${outOrigin}/secret`);
  return html(res, page("Missing", "not here"), 404);
}

function compare(scenario: "compare-a" | "compare-b", pathname: string, res: ServerResponse): void {
  if (pathname === "/") {
    const links = scenario === "compare-a"
      ? `<a href="/about">About</a><a href="/retired">Retired</a><a href="/stable">Stable</a>`
      : `<a href="/about">About</a><a href="/new-page">New</a><a href="/stable">Stable</a>`;
    return html(res, page("Home", links, "Compare home"));
  }
  if (pathname === "/about") {
    const title = scenario === "compare-a" ? "About One" : "About Two";
    const description = scenario === "compare-a" ? "About one description" : "About two description";
    return html(res, page(title, "<p>About body</p>", description));
  }
  if (pathname === "/stable") return html(res, page("Stable", "<p>Same</p>", "Stable description"));
  if (pathname === "/retired" && scenario === "compare-a") return html(res, page("Retired", "<p>Gone next time</p>", "Retired description"));
  if (pathname === "/new-page" && scenario === "compare-b") return html(res, page("New Page", "<p>Added</p>", "New description"));
  return html(res, page("Missing", "no"), 404);
}

function slow(pathname: string, res: ServerResponse): void {
  const match = /^\/p\/(\d+)$/.exec(pathname);
  const delay = pathname === "/" || match ? 350 : 0;
  setTimeout(() => {
    if (pathname === "/") return html(res, page("Slow", `<a href="/p/1">One</a>`, "Slow home"));
    if (match) {
      const n = Number(match[1]);
      const next = n < 8 ? `<a href="/p/${n + 1}">Next</a>` : "";
      return html(res, page(`Slow ${n}`, next, `Slow ${n}`));
    }
    return html(res, page("Missing", "no"), 404);
  }, delay);
}

function flaky(pathname: string, res: ServerResponse, nextHit: () => number): void {
  if (pathname === "/") return html(res, page("Flaky Home", `<a href="/flaky">Flaky</a>`, "Flaky home"));
  if (pathname === "/flaky") {
    const hit = nextHit();
    if (hit === 1) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("unavailable");
      return;
    }
    return html(res, page("Flaky Recovered", "<p>ok</p>", "Recovered"));
  }
  return html(res, page("Missing", "no"), 404);
}
