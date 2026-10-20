import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: process.env.NORTHLINE_SERVICE ?? "web" },
  redact: {
    paths: [
      "password",
      "passwordHash",
      "verificationToken",
      "verification_token",
      "cookie",
      "req.headers.cookie",
      "req.headers.authorization",
      "DATABASE_URL",
    ],
    remove: true,
  },
});
