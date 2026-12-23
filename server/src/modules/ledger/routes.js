import express from "express";
import { performance } from "node:perf_hooks";
import { Customer, Order } from "../../models/index.js";
import {
  customerLedgerRows,
  customerLedgerTotals,
} from "../../services/business.js";
import {
  measureOperation,
  measureSyncOperation,
} from "../../utils/performance.js";
const router = express.Router();

// Ledger statement for a customer
router.get("/api/customers/:id/ledger", async (req, res, next) => {
  try {
    const customer = await measureOperation(req, "customerLookupMs", () =>
      Customer.findById(req.params.id)
        .select(
          "name phone whatsappPhone type address active createdAt updatedAt",
        )
        .lean(),
    );
    if (!customer)
      return res.status(404).json({ message: "Customer not found." });
    const orders = await measureOperation(req, "orderHistoryQueryMs", () =>
      Order.find({ customer: customer._id })
        .populate("advanceApplications.sourceOrder", "orderNumber")
        .lean(),
    );
    let fifoCalculationMs = 0;
    const onFifoCalculation = (durationMs) => {
      fifoCalculationMs += durationMs;
    };
    const rows = measureSyncOperation(req, "ledgerGenerationMs", () =>
      customerLedgerRows(orders, { onFifoCalculation }),
    );
    const totals = customerLedgerTotals(orders, { onFifoCalculation });
    req.performanceTimings.fifoCalculationMs = Number(
      fifoCalculationMs.toFixed(2),
    );
    const responseStartedAt = performance.now();
    const payload = {
      customer,
      rows,
      balance: totals.netBalance,
      due: totals.due,
      availableAdvance: totals.availableAdvance,
    };
    req.performanceTimings.responsePreparationMs = Number(
      (performance.now() - responseStartedAt).toFixed(2),
    );
    res.json(payload);
  } catch (e) {
    next(e);
  }
});

export default router;
