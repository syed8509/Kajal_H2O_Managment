import { performance } from "node:perf_hooks";
const enabled = process.env.PERFORMANCE_LOGS === "true";
export const processStartedAt = performance.now();
export function writePerformanceLog(fields) {
  if (!enabled) return;
  console.info(
    JSON.stringify({ timestamp: new Date().toISOString(), ...fields }),
  );
}
export function measureOperation(req, name, operation) {
  const startedAt = performance.now();
  return Promise.resolve()
    .then(operation)
    .finally(() => {
      req.performanceTimings[name] = Number(
        (performance.now() - startedAt).toFixed(2),
      );
    });
}
export function measureSyncOperation(req, name, operation) {
  const startedAt = performance.now();
  try {
    return operation();
  } finally {
    req.performanceTimings[name] = Number(
      (performance.now() - startedAt).toFixed(2),
    );
  }
}
export function performanceEndpoint(method, path) {
  if (method === "POST" && path === "/api/auth/login")
    return "POST /api/auth/login";
  if (method === "GET" && path === "/api/dashboard")
    return "GET /api/dashboard";
  if (method === "PATCH" && /^\/api\/orders\/[^/]+\/delivery$/.test(path))
    return "PATCH /api/orders/:id/delivery";
  if (method === "POST" && /^\/api\/orders\/[^/]+\/payments$/.test(path))
    return "POST /api/orders/:id/payments";
  if (method === "POST" && /^\/api\/customers\/[^/]+\/payments$/.test(path))
    return "POST /api/customers/:id/payments";
  if (method === "GET" && /^\/api\/customers\/[^/]+\/ledger$/.test(path))
    return "GET /api/customers/:id/ledger";
  return null;
}
