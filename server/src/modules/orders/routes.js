import express from "express";
import mongoose from "mongoose";
import { Customer, Order } from "../../models/index.js";
import {
  compareOrders,
  customerLedgerTotals,
  calculateFifoAccounting,
  customerAdvanceSources,
  fifoPaymentAllocations,
  isValidMoney,
  initialOrderPaymentLimit,
  orderPaymentValidationError,
  orderTotal,
  previousUnpaidDate,
} from "../../services/business.js";
import {
  groupOrdersByCustomer,
  withCustomerTotals,
  withTotals,
  normalizeItems,
  validMethod,
  httpError,
  ownerAudit,
  withCustomerLedgerLock,
} from "../../services/http-helpers.js";
import { randomUUID } from "node:crypto";
const router = express.Router();

// Orders and ledger
router.get("/api/customers/:id/account-summary", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id))
      return res.status(400).json({ message: "Choose a valid customer." });
    const customer = await Customer.findOne({
      _id: req.params.id,
      active: true,
    }).lean();
    if (!customer)
      return res.status(404).json({ message: "Active customer not found." });
    const orders = await Order.find({ customer: customer._id }).lean();
    const totals = customerLedgerTotals(orders);
    res.json({
      customerId: String(customer._id),
      previousDue: totals.due,
      previousUnpaidDate: previousUnpaidDate(orders),
      availableAdvance: totals.availableAdvance,
    });
  } catch (e) {
    next(e);
  }
});

router.get("/api/orders", async (_req, res, next) => {
  try {
    const orders = await Order.find()
      .populate("customer", "name phone whatsappPhone address")
      .lean();
    orders.sort(compareOrders);
    const ordersByCustomer = groupOrdersByCustomer(orders);
    res.json(
      orders.map((order) =>
        withTotals(
          order,
          ordersByCustomer.get(
            String(order.customer?._id || order.customer),
          ) || [order],
        ),
      ),
    );
  } catch (e) {
    next(e);
  }
});
router.post("/api/orders", async (req, Fres, next) => {
  try {
    const { customerId, items } = req.body;
    if (!mongoose.isValidObjectId(customerId))
      return res.status(400).json({ message: "Choose a valid customer." });
    const normalizedItems = normalizeItems(items);
    if (!normalizedItems.length)
      return res
        .status(400)
        .json({ message: "Add at least one valid order item." });

    const deliveryShift = req.body.deliveryShift || "Day";

    if (!["Day", "Night"].includes(deliveryShift)) {
      return res.status(400).json({
        message: "Delivery shift must be Day or Night.",
      });
    }

    const requestId = String(req.body.requestId || "").trim();
    if (!requestId || requestId.length > 100)
      return res
        .status(400)
        .json({ message: "A valid order request ID is required." });
    const existing = await Order.findOne({ requestId }).populate(
      "customer",
      "name phone whatsappPhone address",
    );
    if (existing) {
      if (String(existing.customer?._id) !== String(customerId))
        return res
          .status(409)
          .json({ message: "This request ID belongs to another order." });
      return res
        .status(200)
        .json(await withCustomerTotals(existing.toObject()));
    }

    const result = await withCustomerLedgerLock(
      customerId,
      async (customer, assertLock) => {
        const retryOrder = await Order.findOne({ requestId }).populate(
          "customer",
          "name phone whatsappPhone address",
        );
        if (retryOrder) {
          if (String(retryOrder.customer?._id) !== String(customerId))
            throw httpError(409, "This request ID belongs to another order.");
          return retryOrder;
        }
        const orders = await Order.find({ customer: customer._id }).lean();
        const totals = customerLedgerTotals(orders);
        const expectedPreviousDue = req.body.expectedPreviousDue;
        if (
          !isValidMoney(expectedPreviousDue) ||
          Math.round(Number(expectedPreviousDue) * 100) !==
            Math.round(totals.due * 100)
        )
          throw httpError(
            409,
            "The customer balance changed. Refresh the order summary and review it again.",
          );

        const adjustedPreviousDue = req.body.previousDueAmount;
        if (
          !isValidMoney(adjustedPreviousDue) ||
          Number(adjustedPreviousDue) > 100000000
        )
          throw httpError(400, "Enter a valid Previous Due amount.");
        const previousDueAmount = Number(adjustedPreviousDue);
        const adjustmentAmount =
          Math.round((previousDueAmount - totals.due) * 100) / 100;
        const reason = String(req.body.adjustmentReason || "").trim();
        if (adjustmentAmount !== 0 && (!reason || reason.length > 500))
          throw httpError(
            400,
            "Enter a reason for changing Previous Due (maximum 500 characters).",
          );

        const total = normalizedItems.reduce(
          (sum, item) => sum + item.quantity * item.unitPrice,
          0,
        );
        if (!isValidMoney(total) || total <= 0)
          throw httpError(
            400,
            "Order total must be a valid amount greater than zero.",
          );
        if (total > 100000000)
          throw httpError(400, "Order total cannot exceed ₹100,000,000.");
        const advanceToApply = req.body.advanceToApply ?? 0;
        if (!isValidMoney(advanceToApply))
          throw httpError(400, "Enter a valid advance amount.");
        const availableAdvance = totals.availableAdvance;
        if (Number(advanceToApply) > availableAdvance)
          throw httpError(
            400,
            "Advance amount exceeds the available customer advance.",
          );
        const totalPayable = previousDueAmount + total;
        if (Number(advanceToApply) > totalPayable)
          throw httpError(
            400,
            "Advance applied cannot exceed the total payable amount.",
          );

        const initialPayment = req.body.initialPayment ?? 0;
        if (!isValidMoney(initialPayment))
          throw httpError(400, "Enter a valid payment amount.");
        const maxInitialPayment = initialOrderPaymentLimit(
          total,
          previousDueAmount,
          Number(advanceToApply),
        );
        if (Number(initialPayment) > maxInitialPayment + 0.00001)
          throw httpError(
            400,
            "Payment received cannot exceed the total payable after advance.",
          );

        const owner = ownerAudit(req.owner);
        const now = new Date();
        const sourceBalances = customerAdvanceSources(orders);
        let remainingAdvance = Number(advanceToApply);
        const advanceApplications = [];
        for (const source of sourceBalances) {
          if (!remainingAdvance) break;
          const used = Math.min(source.amount, remainingAdvance);
          if (used <= 0) continue;
          advanceApplications.push({
            sourceOrder: source.sourceOrderId,
            amount: used,
            appliedAt: now,
            owner,
          });
          remainingAdvance -= used;
        }
        if (remainingAdvance > 0.00001)
          throw httpError(
            409,
            "Available advance changed. Refresh the customer summary and try again.",
          );

        const orderDate = req.body.orderDate
          ? new Date(req.body.orderDate)
          : now;
        if (!Number.isFinite(orderDate.getTime()))
          throw httpError(400, "Enter a valid order date.");
        const orderData = {
          orderNumber: `KH-${Date.now().toString().slice(-8)}-${Math.floor(Math.random() * 90 + 10)}`,
          requestId,
          customer: customer._id,
          items: normalizedItems,
          orderDate,
          deliveryDate: req.body.deliveryDate
            ? new Date(req.body.deliveryDate)
            : null,
          deliveryStatus: "Pending",
          deliveryShift,
          address: String(req.body.address || customer.address || "").slice(
            0,
            500,
          ),
          notes: String(req.body.notes || "").slice(0, 1000),
          previousDueSnapshot: {
            amount: totals.due,
            unpaidDate: previousUnpaidDate(orders),
            availableAdvance: totals.availableAdvance,
            capturedAt: now,
          },
          advanceApplications,
        };
        if (adjustmentAmount !== 0) {
          orderData.previousDueAdjustment = {
            originalAmount: totals.due,
            adjustedAmount: previousDueAmount,
            amount: adjustmentAmount,
            date: now,
            reason,
            owner,
          };
        }
        const order = new Order(orderData);
        if (Number(initialPayment) > 0) {
          const allocations = fifoPaymentAllocations(
            [...orders, order.toObject()],
            Number(initialPayment),
          );
          order.payments.push({
            amount: Number(initialPayment),
            appliedToPreviousDue: 0,
            allocations,
            method: validMethod(req.body.initialPaymentMethod),
            note: "Initial order payment",
            paidAt: now,
            idempotencyKey: `${requestId}:initial-payment`,
            recordedBy: owner,
          });
        }
        await assertLock();
        await order.save();
        await order.populate("customer", "name phone whatsappPhone address");
        return order;
      },
    );
    res.status(201).json(await withCustomerTotals(result.toObject()));
  } catch (e) {
    next(e);
  }
});
router.patch("/api/orders/:id/delivery", async (req, res, next) => {
  try {
    const status = req.body.deliveryStatus;
    if (!["Pending", "Delivered", "Cancelled"].includes(status))
      return res.status(400).json({ message: "Invalid delivery status." });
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
        if (current.deliveryStatus === "Cancelled" && status !== "Cancelled")
          throw httpError(400, "Cancelled orders cannot be reopened.");
        if (status === "Cancelled" && !current.cancellationReversal) {
          const customerOrders = await Order.find({
            customer: _customer._id,
          }).lean();
          const accounting = calculateFifoAccounting(customerOrders);
          const reversedAllocations = accounting.allocations.filter(
            (allocation) => allocation.targetOrderId === String(current._id),
          );
          const runningBalances = new Map(accounting.balances);
          runningBalances.set(String(current._id), 0);
          const replacementAllocations = [];
          const groupedReversals = new Map();
          for (const allocation of reversedAllocations) {
            const key = `${allocation.paymentOrderId}:${allocation.paymentId}`;
            const group = groupedReversals.get(key) || {
              ...allocation,
              amount: 0,
            };
            group.amount += allocation.amount;
            groupedReversals.set(key, group);
          }
          for (const reversal of groupedReversals.values()) {
            const remainingCustomerDue = [...runningBalances.values()].reduce(
              (sum, amount) => sum + Math.max(0, amount),
              0,
            );
            const amountToReallocate = Math.min(
              reversal.amount,
              remainingCustomerDue,
            );
            if (amountToReallocate <= 0) continue;
            const targets = fifoPaymentAllocations(
              customerOrders,
              amountToReallocate,
              runningBalances,
            );
            for (const target of targets) {
              replacementAllocations.push({
                paymentOrderId: reversal.paymentOrderId,
                paymentId: reversal.paymentId,
                targetOrder: target.targetOrder,
                amount: target.amount,
                date: new Date(),
                owner: ownerAudit(req.owner),
              });
            }
          }
          const adjustmentAmount = Number(
            current.previousDueAdjustment?.amount || 0,
          );
          const releasedAdvance = (current.advanceApplications || []).reduce(
            (sum, item) => sum + item.amount,
            0,
          );
          current.cancellationReversal = {
            date: new Date(),
            orderAmount: orderTotal(current),
            adjustmentAmount,
            releasedAdvance,
            reversedAllocations: reversedAllocations.map((allocation) => ({
              paymentOrderId: allocation.paymentOrderId,
              paymentId: allocation.paymentId || "legacy-unknown",
              targetOrder: current._id,
              amount: allocation.amount,
              date: new Date(),
              owner: ownerAudit(req.owner),
            })),
            replacementAllocations,
            reason: String(req.body.reason || "Order cancelled").slice(0, 500),
            owner: ownerAudit(req.owner),
          };
        }
        current.deliveryStatus = status;
        if (status === "Delivered")
          current.deliveryDate = req.body.deliveryDate
            ? new Date(req.body.deliveryDate)
            : new Date();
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

export default router;
