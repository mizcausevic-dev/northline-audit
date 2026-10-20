import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sessionSecret } from "../env.js";

export interface SessionPayload {
  uid: string;
  oid: string;
  csrf: string;
  exp: number;
}

const WEEK = 60 * 60 * 24 * 7;

export function createSession(uid: string, oid: string): { token: string; payload: SessionPayload } {
  const payload: SessionPayload = {
    uid,
    oid,
    csrf: randomBytes(18).toString("base64url"),
    exp: Math.floor(Date.now() / 1000) + WEEK,
  };
  return { token: sign(payload), payload };
}

export function readSession(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  if (!body || !mac) return null;
  const expected = createHmac("sha256", sessionSecret()).update(body).digest("base64url");
  const left = Buffer.from(mac);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (!payload.uid || !payload.oid || !payload.csrf || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function sign(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", sessionSecret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function newCsrf(): string {
  return randomBytes(18).toString("base64url");
}
