import express from "express";
import mongoose from "mongoose";
import { Customer, Order } from "../../models/index.js";
import {
  compareCustomers,
  customerLedgerTotals,
  INVALID_MOBILE_MESSAGE,
  DUPLICATE_CUSTOMER_PHONE_MESSAGE,
  isValidIndianMobile,
  normalizeIndianMobile,
  previousUnpaidDate,
} from "../../services/business.js";
import { sanitizeCustomer, escapeRegex } from "../../services/http-helpers.js";
const router = express.Router();

// Customers
router.get("/api/customers", async (req, res, next) => {
  try {
    const q = String(req.query.q || "").trim();
    const filter = q
      ? {
          active: true,
          $or: [
            { name: { $regex: escapeRegex(q), $options: "i" } },
            { phone: { $regex: escapeRegex(q) } },
            { address: { $regex: escapeRegex(q), $options: "i" } },
          ],
        }
      : { active: true };
    const customers = await Customer.find(filter)
      .select(
        "name phone whatsappPhone type address notes active createdAt updatedAt",
      )
      .lean();
    const ids = customers.map((c) => c._id);
    const orders = await Order.find({
      customer: { $in: ids },
    }).lean();
    const ordersByCustomer = new Map();
    for (const o of orders) {
      const customerOrders = ordersByCustomer.get(String(o.customer)) || [];
      customerOrders.push(o);
      ordersByCustomer.set(String(o.customer), customerOrders);
    }
    const result = customers.map((c) => {
      const totals = customerLedgerTotals(
        ordersByCustomer.get(String(c._id)) || [],
      );
      return {
        ...c,
        balance: totals.due,
        availableAdvance: totals.availableAdvance,
        lifetimeSales: totals.sales,
      };
    });
    result.sort(compareCustomers);
    res.json(result);
  } catch (e) {
    next(e);
  }
});
router.post("/api/customers", async (req, res, next) => {
  try {
    const { name } = req.body;
    const phone = normalizeIndianMobile(req.body.phone);
    if (!String(name || "").trim())
      return res.status(400).json({ message: "Customer name is required." });
    if (phone && !isValidIndianMobile(phone))
      return res.status(400).json({ message: INVALID_MOBILE_MESSAGE });
    if (phone && (await Customer.exists({ phone, active: true })))
      return res
        .status(409)
        .json({ message: DUPLICATE_CUSTOMER_PHONE_MESSAGE });
    const customer = await Customer.create(
      sanitizeCustomer({ ...req.body, phone }),
    );
    res.status(201).json(customer);
  } catch (e) {
    next(e);
  }
});
router.put("/api/customers/:id", async (req, res, next) => {
  try {
    const phone = normalizeIndianMobile(req.body.phone);
    if (phone && !isValidIndianMobile(phone))
      return res.status(400).json({ message: INVALID_MOBILE_MESSAGE });
    if (!mongoose.isValidObjectId(req.params.id))
      return res.status(404).json({ message: "Customer not found." });
    if (
      phone &&
      (await Customer.exists({
        phone,
        active: true,
        _id: { $ne: req.params.id },
      }))
    )
      return res
        .status(409)
        .json({ message: DUPLICATE_CUSTOMER_PHONE_MESSAGE });
    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      sanitizeCustomer({ ...req.body, phone }),
      { new: true, runValidators: true },
    );
    if (!customer)
      return res.status(404).json({ message: "Customer not found." });
    res.json(customer);
  } catch (e) {
    next(e);
  }
});
router.delete("/api/customers/:id", async (req, res, next) => {
  try {
    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      { active: false },
      { new: true },
    );
    if (!customer)
      return res.status(404).json({ message: "Customer not found." });
    res.json({ message: "Customer archived." });
  } catch (e) {
    next(e);
  }
});

export default router;
