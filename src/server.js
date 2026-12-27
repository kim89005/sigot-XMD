import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicDirectory = fileURLToPath(new URL("../public/", import.meta.url));

function apiKeyMatches(candidate, expected) {
  if (typeof candidate !== "string") return false;
  const supplied = Buffer.from(candidate);
  const configured = Buffer.from(expected);
  return supplied.length === configured.length && crypto.timingSafeEqual(supplied, configured);
}

function requireApiKey(expectedKey) {
  return (request, response, next) => {
    const authorization = request.get("authorization");
    const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const supplied = bearer ?? request.get("x-api-key");
    if (!apiKeyMatches(supplied, expectedKey)) {
      response.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}

function rateLimit({ max, windowMs }) {
  let windowEndsAt = Date.now() + windowMs;
  let requests = 0;
  return (_request, response, next) => {
    const now = Date.now();
    if (now >= windowEndsAt) {
      windowEndsAt = now + windowMs;
      requests = 0;
    }
    if (requests >= max) {
      const retryAfter = Math.max(1, Math.ceil((windowEndsAt - now) / 1000));
      response.set("Retry-After", String(retryAfter));
      response.status(429).json({ error: "Too many requests. Try again later." });
      return;
    }
    requests += 1;
    next();
  };
}

export function createApp({
  apiKey,
  bot,
  settingsStore,
  logger,
  apiRateLimit = { max: 120, windowMs: 60_000 },
  pairingRateLimit = { max: 5, windowMs: 60_000 }
}) {
  const app = express();
  app.disable("x-powered-by");
  app.use((request, response, next) => {
    response.set("Content-Security-Policy", [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'"
    ].join("; "));
    response.set("X-Content-Type-Options", "nosniff");
    response.set("Referrer-Policy", "no-referrer");
    const started = Date.now();
    response.on("finish", () => {
      logger.info({
        method: request.method,
        path: request.path,
        statusCode: response.statusCode,
        durationMs: Date.now() - started
      }, "HTTP request");
    });
    next();
  });

  app.get("/health", (_request, response) => response.json({ status: "ok" }));
  app.use(express.static(publicDirectory, {
    index: "index.html",
    maxAge: "1h",
    setHeaders(response, filePath) {
      if (path.basename(filePath) === "index.html") response.setHeader("Cache-Control", "no-cache");
    }
  }));

  app.use("/api", requireApiKey(apiKey));
  app.use("/api", rateLimit(apiRateLimit));
  app.use(express.json({ limit: "128kb", strict: true }));
  app.get("/api/status", (_request, response) => response.json(bot.status()));
  app.post("/api/pair", rateLimit(pairingRateLimit), async (request, response, next) => {
    try {
      const { phoneNumber } = request.body ?? {};
      if (typeof phoneNumber !== "string" || !/^\+?[1-9]\d{7,14}$/.test(phoneNumber)) {
        response.status(400).json({ error: "phoneNumber must be an international number in E.164 format." });
        return;
      }
      const pairingCode = await bot.requestPairingCode(phoneNumber.replace(/^\+/, ""));
      response.json({ pairingCode });
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/disconnect", async (_request, response, next) => {
    try {
      await bot.disconnect();
      response.json({ disconnected: true });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/settings", (_request, response) => response.json(settingsStore.get()));
  app.post("/api/settings", async (request, response, next) => {
    try {
      response.json(await settingsStore.update(request.body));
    } catch (error) {
      next(error);
    }
  });

  app.use((request, response) => response.status(404).json({ error: "Not found" }));
  app.use((error, _request, response, _next) => {
    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({ error: "Request body must be valid JSON." });
      return;
    }
    const statusCode = Number.isInteger(error.statusCode)
      ? error.statusCode
      : Number.isInteger(error.status) && error.status >= 400 && error.status < 500
        ? error.status
        : 500;
    if (statusCode >= 500) logger.error({ err: error }, "HTTP request failed");
    response.status(statusCode).json({
      error: statusCode < 500 ? error.message : "Internal server error"
    });
  });

  return app;
}
