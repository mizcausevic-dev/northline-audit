export function nodeEnv(): string {
  return process.env.NODE_ENV ?? "development";
}

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required.");
  }
  return url;
}

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET ?? "";
  if (nodeEnv() === "production") {
    if (secret.length < 24 || /change-me|dev-only|local-dev/i.test(secret)) {
      throw new Error("SESSION_SECRET is missing or too weak for production.");
    }
    return secret;
  }
  return secret || "dev-only-session-secret-not-for-production";
}

export function loopbackCrawlsAllowed(): boolean {
  return process.env.ALLOW_LOOPBACK_CRAWLS === "1" && nodeEnv() !== "production";
}

export function assertProcessEnv(kind: "web" | "worker"): void {
  databaseUrl();
  sessionSecret();
  if (nodeEnv() === "production" && process.env.ALLOW_LOOPBACK_CRAWLS === "1") {
    throw new Error(`${kind} refused to start: ALLOW_LOOPBACK_CRAWLS cannot be enabled in production.`);
  }
}

export function privacyContact(): string | null {
  const value = process.env.PRIVACY_CONTACT?.trim();
  return value ? value : null;
}
