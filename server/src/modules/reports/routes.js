import express from "express";
import mongoose from "mongoose";
import { Customer, Order } from "../../models/index.js";
import {
  buildCustomerLedgerExport,
  parseIndiaDateRange,
  paymentDetailsExportRows,
  paymentDetailsHeaders,
} from "../../utils/exports.js";
import {
  groupOrdersByCustomer,
  withTotals,
  sendCsv,
} from "../../services/http-helpers.js";
const router = express.Router();

// Export: JSON backup and CSV
router.get("/api/export/customers/:id/ledger.csv", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id))
      return res.status(400).json({ message: "Choose a valid customer." });
    const customer = await Customer.findById(req.params.id)
      .select("name phone")
      .lean();
    if (!customer)
      return res.status(404).json({ message: "Customer not found." });
    const range = parseIndiaDateRange(req.query.from, req.query.to);
    const orders = await Order.find({ customer: customer._id }).lean();
    const statement = buildCustomerLedgerExport(orders, customer, range);
    const suffix = `${req.query.from || "all"}-to-${req.query.to || "latest"}`;
    sendCsv(res, `kajal-h2o-customer-ledger-${suffix}.csv`, statement.rows);
  } catch (e) {
    next(e);
  }
});

router.get(
  "/api/export/customers/:id/payment-details.csv",
  async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id))
        return res.status(400).json({ message: "Choose a valid customer." });
      const customer = await Customer.findById(req.params.id)
        .select("_id")
        .lean();
      if (!customer)
        return res.status(404).json({ message: "Customer not found." });
      const range = parseIndiaDateRange(req.query.from, req.query.to);
      const orders = await Order.find({ customer: customer._id }).lean();
      const rows = [
        paymentDetailsHeaders,
        ...paymentDetailsExportRows(orders, range),
      ];
      const suffix = `${req.query.from || "all"}-to-${req.query.to || "latest"}`;
      sendCsv(res, `kajal-h2o-payment-details-${suffix}.csv`, rows);
    } catch (e) {
      next(e);
    }
  },
);

router.get("/api/export/backup.json", async (_req, res, next) => {
  try {
    const [customers, orders] = await Promise.all([
      Customer.find()
        .select("-accountingLockToken -accountingLockExpiresAt")
        .lean(),
      Order.find().lean(),
    ]);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="kajal-h2o-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    res.json({
      app: "KAJAL H2O Business Manager",
      exportedAt: new Date().toISOString(),
      customers,
      orders,
    });
  } catch (e) {
    next(e);
  }
});
router.get("/api/export/customers.csv", async (_req, res, next) => {
  try {
    const customers = await Customer.find().lean();
    const rows = [
      ["ID", "Name", "Phone", "WhatsApp Phone", "Type", "Address", "Active"],
      ...customers.map((c) => [
        c._id,
        c.name,
        c.phone,
        c.whatsappPhone,
        c.type,
        c.address,
        c.active,
      ]),
    ];
    sendCsv(res, "kajal-h2o-customers.csv", rows);
  } catch (e) {
    next(e);
  }
});
router.get("/api/export/orders.csv", async (_req, res, next) => {
  try {
    const orders = await Order.find().populate("customer", "name phone").lean();
    const ordersByCustomer = groupOrdersByCustomer(orders);
    const rows = [
      [
        "Order Number",
        "Customer",
        "Phone",
        "Order Date",
        "Delivery Date",
        "Delivery Status",
        "Items",
        "Total INR",
        "Paid INR",
        "Due INR",
        "Previous Due INR",
        "Previous Due Adjustment INR",
        "Adjustment Reason",
        "Previous Unpaid Date",
        "Total Payable INR",
        "Available Advance INR",
        "Advance Applied INR",
        "Final Outstanding Due INR",
      ],
      ...orders.map((o) => {
        const totals = withTotals(
          o,
          ordersByCustomer.get(String(o.customer?._id || o.customer)) || [o],
        );
        return [
          o.orderNumber,
          o.customer?.name || "",
          o.customer?.phone || "",
          o.orderDate,
          o.deliveryDate || "",
          o.deliveryStatus,
          o.items
            .map((i) => `${i.product} x ${i.quantity} @ ${i.unitPrice}`)
            .join("; "),
          totals.total,
          totals.paid,
          totals.due,
          totals.previousDue,
          Number(o.previousDueAdjustment?.amount || 0),
          o.previousDueAdjustment?.reason || "",
          totals.previousUnpaidDate || "",
          totals.totalPayable,
          totals.availableAdvanceAtCreation,
          totals.advanceApplied,
          totals.finalOutstandingDue,
        ];
      }),
    ];
    sendCsv(res, "kajal-h2o-orders.csv", rows);
  } catch (e) {
    next(e);
  }
});

export default router;
