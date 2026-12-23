import mongoose from "mongoose";
import { isValidIndianMobile } from "../services/business.js";

const customerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    phone: {
      type: String,
      trim: true,
      validate: {
        validator: (value) => !value || isValidIndianMobile(value),
        message: "Invalid Indian mobile number.",
      },
    },
    whatsappPhone: { type: String, trim: true, maxlength: 20 },
    type: {
      type: String,
      enum: ["Shop", "Hotel", "Home", "Office", "Bar", "Event", "Other"],
      default: "Shop",
    },
    address: { type: String, trim: true, default: "", maxlength: 500 },
    notes: { type: String, trim: true, default: "", maxlength: 1000 },
    active: { type: Boolean, default: true },
    accountingLockToken: { type: String, default: null },
    accountingLockExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);
customerSchema.index(
  { phone: 1 },
  {
    name: "uniq_active_customer_phone",
    unique: true,
    partialFilterExpression: {
      active: true,
      phone: { $type: "string", $gt: "" },
    },
  },
);

export const Customer = mongoose.model("Customer", customerSchema);
