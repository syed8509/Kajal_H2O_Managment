import express from "express";
import cors from "cors";
import helmet from "helmet";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { env } from "./config/env.js";
import { requireAuth } from "./middlewares/auth.js";
import authRoutes from "./modules/auth/routes.js";
import { authenticatedRoutes } from "./routes/index.js";
import {
  performanceEndpoint,
  writePerformanceLog,
} from "./utils/performance.js";
import { DUPLICATE_CUSTOMER_PHONE_MESSAGE } from "./services/business.js";
const app = express();
app.use(helmet());
app.use(cors({ origin: env.clientOrigins }));
app.use((req, res, next) => {
  const suppliedId = req.get("x-request-id");
  req.requestId =
    suppliedId && /^[0-9a-f-]{36}$/i.test(suppliedId)
      ? suppliedId
      : randomUUID();
  req.performanceStartedAt = performance.now();
  req.performanceTimings = {};
  res.setHeader("X-Request-ID", req.requestId);
  res.on("finish", () => {
    const endpoint = performanceEndpoint(req.method, req.path);
    if (!endpoint) return;
    writePerformanceLog({
      event: "api.performance",
      requestId: req.requestId,
      endpoint,
      durationMs: Number(
        (performance.now() - req.performanceStartedAt).toFixed(2),
      ),
      ...(endpoint === "GET /api/customers/:id/ledger"
        ? {
            totalRequestDurationMs: Number(
              (performance.now() - req.performanceStartedAt).toFixed(2),
            ),
          }
        : {}),
      status: res.statusCode,
      operationTimings: req.performanceTimings,
    });
  });
  next();
});
app.use(express.json({ limit: "1mb" }));
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, app: "KAJAL H2O Business Manager" }),
);
app.use(authRoutes);
app.use("/api", requireAuth);
app.use(...authenticatedRoutes);
app.use((err, _req, res, _next) => {
  console.error(err);
  if (err?.statusCode)
    return res.status(err.statusCode).json({ message: err.message });
  if (err?.name === "ValidationError" || err?.name === "CastError")
    return res.status(400).json({ message: err.message });
  if (
    err?.code === 11000 &&
    (err?.keyPattern?.phone ||
      err?.keyValue?.phone ||
      String(err?.message || "").includes("uniq_active_customer_phone"))
  )
    return res.status(409).json({ message: DUPLICATE_CUSTOMER_PHONE_MESSAGE });
  if (err?.code === 11000)
    return res
      .status(409)
      .json({ message: "A record with this unique value already exists." });
  res.status(500).json({
    message:
      process.env.NODE_ENV === "production"
        ? "Server error."
        : err.message || "Server error.",
  });
});

export default app;
