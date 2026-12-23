import express from "express";
import mongoose from "mongoose";
import { Customer, Order } from "../../models/index.js";
import {
  customerLedgerTotals,
  customerPaymentDueSnapshot,
  fifoPaymentAllocations,
  findPaymentByIdempotencyKey,
  isValidMoney,
} from "../../services/business.js";
import {
  validMethod,
  httpError,
  ownerAudit,
  withCustomerLedgerLock,
} from "../../services/http-helpers.js";
const router = express.Router();

router.post("/api/orders/:id/payments", async (req, res, next) => {
  try {
    const amount = Number(req.body.amount);
    if (!isValidMoney(amount, { allowZero: false }))
      return res
        .status(400)
        .json({ message: "Enter a valid payment amount greater than zero." });
    const idempotencyKey = String(req.body.idempotencyKey || "").trim();
    if (!idempotencyKey || idempotencyKey.length > 100)
      return res
        .status(400)
        .json({ message: "A valid payment request ID is required." });
    const initialOrder = await Order.findById(req.params.id)
      .select("customer")
      .lean();
    if (!initialOrder)
      return res.status(404).json({ message: "Order not found." });
    const order = await withCustomerLedgerLock(
      initialOrder.customer,
      async (_customer, assertLock) => {
        const current = await Order.findById(req.params.id).populate(
          "customer",
          "name phone whatsappPhone address",
        );
        if (!current) throw httpError(404, "Order not found.");
        const orders = await Order.find({ customer: _customer._id }).lean();
        const priorReceipt = findPaymentByIdempotencyKey(
          orders,
          idempotencyKey,
        );
        if (priorReceipt)
          return priorReceipt._id.equals(current._id) ? current : priorReceipt;
        if (current.deliveryStatus === "Cancelled")
          throw httpError(400, "Cancelled orders cannot receive payments.");
        const totals = customerLedgerTotals(orders);
        if (totals.due <= 0)
          throw httpError(
            400,
            "This customer has no outstanding order balance.",
          );
        if (amount > totals.due + 0.00001)
          throw httpError(
            400,
            "Payment cannot exceed the customer's total outstanding due.",
          );
        const paidAt = req.body.paidAt ? new Date(req.body.paidAt) : new Date();
        if (!Number.isFinite(paidAt.getTime()))
          throw httpError(400, "Enter a valid payment date.");
        const allocations = fifoPaymentAllocations(orders, amount);
        current.payments.push({
          amount,
          appliedToPreviousDue: 0,
          allocations,
          method: validMethod(req.body.method),
          reference: String(req.body.reference || "").slice(0, 100),
          note: String(req.body.note || "").slice(0, 500),
          paidAt,
          idempotencyKey,
          recordedBy: ownerAudit(req.owner),
        });
        await assertLock();
        await current.save();
        return current;
      },
    );
    res.json(await withCustomerTotals(order.toObject()));
  } catch (e) {
    next(e);
  }
});
router.post("/api/customers/:id/payments", async (req, res, next) => {
  try {
    const amount = Number(req.body.amount);
    if (!isValidMoney(amount, { allowZero: false }))
      return res
        .status(400)
        .json({ message: "Enter a valid payment amount greater than zero." });
    const idempotencyKey = String(req.body.idempotencyKey || "").trim();
    if (!idempotencyKey || idempotencyKey.length > 100)
      return res
        .status(400)
        .json({ message: "A valid payment request ID is required." });
    if (!mongoose.isValidObjectId(req.params.id))
      return res.status(404).json({ message: "Active customer not found." });

    const result = await withCustomerLedgerLock(
      req.params.id,
      async (customer, assertLock) => {
        const orders = await Order.find({ customer: customer._id }).lean();
        const totals = customerLedgerTotals(orders);
        const priorOrder = findPaymentByIdempotencyKey(orders, idempotencyKey);
        if (priorOrder) {
          const priorPayment = priorOrder.payments.find(
            (payment) => payment.idempotencyKey === idempotencyKey,
          );
          const dueSnapshot = customerPaymentDueSnapshot(
            priorPayment?.customerDueBefore ?? totals.due + amount,
            priorPayment?.amount ?? amount,
          );
          return {
            customer: {
              _id: customer._id,
              name: customer.name,
              phone: customer.phone,
              whatsappPhone: customer.whatsappPhone,
            },
            amount: priorPayment?.amount ?? amount,
            ...dueSnapshot,
          };
        }
        if (totals.due <= 0)
          throw httpError(400, "This customer has no outstanding balance.");
        if (amount > totals.due + 0.00001)
          throw httpError(
            400,
            "Payment cannot exceed the customer's total outstanding due.",
          );
        const paidAt = req.body.paidAt ? new Date(req.body.paidAt) : new Date();
        if (!Number.isFinite(paidAt.getTime()))
          throw httpError(400, "Enter a valid payment date.");
        const allocations = fifoPaymentAllocations(orders, amount);
        const receiptOrderId = allocations[0]?.targetOrder;
        const receiptOrder = await Order.findOne({
          _id: receiptOrderId,
          customer: customer._id,
          deliveryStatus: { $ne: "Cancelled" },
        });
        if (!receiptOrder)
          throw httpError(
            409,
            "Customer balances changed. Refresh and try again.",
          );
        const dueSnapshot = customerPaymentDueSnapshot(totals.due, amount);
        receiptOrder.payments.push({
          amount,
          appliedToPreviousDue: 0,
          customerDueBefore: dueSnapshot.previousDue,
          customerDueAfter: dueSnapshot.currentDue,
          allocations,
          method: validMethod(req.body.method),
          reference: String(req.body.reference || "").slice(0, 100),
          note: String(req.body.note || "").slice(0, 500),
          paidAt,
          idempotencyKey,
          recordedBy: ownerAudit(req.owner),
        });
        await assertLock();
        await receiptOrder.save();
        return {
          customer: {
            _id: customer._id,
            name: customer.name,
            phone: customer.phone,
            whatsappPhone: customer.whatsappPhone,
          },
          amount,
          ...dueSnapshot,
        };
      },
    );
    res.json(result);
  } catch (e) {
    next(e);
  }
});

export default router;
