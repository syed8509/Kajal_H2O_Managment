import { performance } from "node:perf_hooks";
import { env } from "./config/env.js";
import { connectDatabase } from "./config/database.js";
import app from "./app.js";
import { processStartedAt, writePerformanceLog } from "./utils/performance.js";
if (!env.mongoUri || !env.jwtSecret) {
  console.error(
    "Missing MONGODB_URI or JWT_SECRET. Copy .env.example to .env and configure it.",
  );
  process.exit(1);
}
await connectDatabase(env.mongoUri);
app.listen(env.port, () => {
  writePerformanceLog({
    event: "startup.performance",
    endpoint: "startup.server_readiness",
    durationMs: Number((performance.now() - processStartedAt).toFixed(2)),
    status: "ready",
  });
  console.info(`KAJAL H2O API running on port ${env.port}`);
});
