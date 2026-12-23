import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { Customer, Order } from "../models/index.js";
import {
  calculateFifoAccounting,
  isValidMoney,
  normalizeIndianMobile,
  orderDue,
  orderPaid,
  orderTotal,
} from "./business.js";

export function sanitizeCustomer(body) {
  const phone = normalizeIndianMobile(body.phone);
  return {
    name: String(body.name || "")
      .trim()
      .slice(0, 120),
    phone,
    whatsappPhone: String(body.whatsappPhone ?? phone)
      .trim()
      .slice(0, 20),
    type: ["Shop", "Hotel", "Home", "Office", "Bar", "Event", "Other"].includes(
      body.type,
    )
      ? body.type
      : "Shop",
    address: String(body.address || "")
      .trim()
      .slice(0, 500),
    notes: String(body.notes || "")
      .trim()
      .slice(0, 1000),
    ...(typeof body.active === "boolean" ? { active: body.active } : {}),
  };
}
export function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((i) => ({
      product: String(i.product),
      quantity: Number(i.quantity),
      unitPrice: Number(i.unitPrice),
    }))
    .filter(
      (i) =>
        ["250ml", "500ml", "1L", "2L", "20L"].includes(i.product) &&
        Number.isInteger(i.quantity) &&
        i.quantity > 0 &&
        Number.isFinite(i.unitPrice) &&
        i.unitPrice >= 0 &&
        isValidMoney(i.unitPrice),
    );
}
export function validMethod(m) {
  return ["Cash", "UPI", "Bank Transfer", "Other"].includes(m) ? m : "Cash";
}
export function groupOrdersByCustomer(orders) {
  const grouped = new Map();
  for (const order of orders) {
    const customerId = String(order.customer?._id || order.customer);
    const rows = grouped.get(customerId) || [];
    rows.push(order);
    grouped.set(customerId, rows);
  }
  return grouped;
}

export async function withCustomerTotals(order) {
  const customerId = String(order.customer?._id || order.customer);
  const relatedOrders = await Order.find({ customer: customerId }).lean();
  return withTotals(order, relatedOrders);
}

export function withTotals(o, relatedOrders = [o]) {
  const total = orderTotal(o);
  const paid = orderPaid(o);
  const accounting = calculateFifoAccounting(relatedOrders);
  const id = String(o._id || o.id || "");
  const allocatedPaid = accounting.allocations
    .filter((allocation) => allocation.targetOrderId === id)
    .reduce((sum, allocation) => sum + allocation.amount, 0);
  const due = accounting.balances.get(id) ?? orderDue(o);
  const previousDue = Number(o.previousDueSnapshot?.amount || 0);
  const adjustment = Number(o.previousDueAdjustment?.amount || 0);
  const advanceApplied = (o.advanceApplications || []).reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0,
  );
  const adjustedPreviousDue = Math.max(0, previousDue + adjustment);
  const totalPayable = adjustedPreviousDue + total;
  return {
    ...o,
    total,
    paid,
    allocatedPaid,
    due,
    paymentStatus:
      o.deliveryStatus === "Cancelled"
        ? "Cancelled"
        : due <= 0
          ? "Paid"
          : allocatedPaid > 0
            ? "Partially Paid"
            : "Unpaid",
    customerDue: accounting.due,
    customerAvailableAdvance: accounting.availableAdvance,
    previousDue,
    adjustedPreviousDue,
    previousUnpaidDate: o.previousDueSnapshot?.unpaidDate || null,
    availableAdvanceAtCreation: Number(
      o.previousDueSnapshot?.availableAdvance || 0,
    ),
    advanceApplied,
    totalPayable,
    finalOutstandingDue: due,
  };
}

export function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export function ownerAudit(owner = {}) {
  return {
    id: mongoose.isValidObjectId(owner.sub) ? owner.sub : null,
    name: String(owner.name || "Owner").slice(0, 120),
    email: String(owner.email || "").slice(0, 254),
  };
}

export async function withCustomerLedgerLock(customerId, action) {
  // Each financial posting is one atomic Order document write; this short lease
  // serializes balance reads and advance allocation without a second ledger.
  const id = String(customerId?._id || customerId);
  const token = randomUUID();
  const now = new Date();
  const customer = await Customer.findOneAndUpdate(
    {
      _id: id,
      active: true,
      $or: [
        { accountingLockExpiresAt: null },
        { accountingLockExpiresAt: { $lt: now } },
      ],
    },
    {
      $set: {
        accountingLockToken: token,
        accountingLockExpiresAt: new Date(now.getTime() + 300000),
      },
    },
    { new: true },
  );
  if (!customer)
    throw httpError(
      409,
      "This customer account is being updated. Try again shortly.",
    );
  try {
    const assertLock = async () => {
      const checkedAt = new Date();
      const lockResult = await Customer.updateOne(
        {
          _id: id,
          accountingLockToken: token,
          accountingLockExpiresAt: { $gt: checkedAt },
        },
        {
          $set: {
            accountingLockExpiresAt: new Date(checkedAt.getTime() + 300000),
          },
        },
      );
      if (lockResult.modifiedCount !== 1)
        throw httpError(
          409,
          "Customer balance lock expired. Refresh and try again.",
        );
    };
    return await action(customer, assertLock);
  } finally {
    await Customer.updateOne(
      { _id: id, accountingLockToken: token },
      { $set: { accountingLockToken: null, accountingLockExpiresAt: null } },
    );
  }
}
export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
export function csvCell(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = "'" + s; // reduce spreadsheet formula injection risk
  return '"' + s.replace(/"/g, '""') + '"';
}
export function sendCsv(res, filename, rows) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(
    "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n"),
  );
}
