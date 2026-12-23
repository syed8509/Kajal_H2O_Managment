import mongoose from "mongoose";
import { performance } from "node:perf_hooks";
import { Customer } from "../models/Customer.js";
import { writePerformanceLog } from "../utils/performance.js";
export async function connectDatabase(uri) {
  const started = performance.now();
  await mongoose.connect(uri);
  writePerformanceLog({
    event: "startup.performance",
    endpoint: "startup.mongodb_connect",
    durationMs: Number((performance.now() - started).toFixed(2)),
    status: "connected",
  });
  const indexes = performance.now();
  await Customer.createIndexes();
  writePerformanceLog({
    event: "startup.performance",
    endpoint: "startup.customer_create_indexes",
    durationMs: Number((performance.now() - indexes).toFixed(2)),
    status: "complete",
  });
}
