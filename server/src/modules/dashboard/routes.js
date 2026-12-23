import express from "express";
import { Customer, Order } from "../../models/index.js";
import { customerDue, customerLedgerTotals } from "../../services/business.js";
import {
  groupOrdersByCustomer,
  withTotals,
} from "../../services/http-helpers.js";
const router = express.Router();

router.get("/api/dashboard", async (_req, res, next) => {
  try {
    const [
      customerCount,
      summary,
      recentOrders,
      activeCustomers,
      ledgerOrders,
    ] = await Promise.all([
      Customer.countDocuments({ active: true }),
      Order.aggregate([
        {
          $project: {
            orderDate: 1,
            deliveryStatus: 1,
            isActiveSale: { $ne: ["$deliveryStatus", "Cancelled"] },
            total: {
              $sum: {
                $map: {
                  input: { $ifNull: ["$items", []] },
                  as: "item",
                  in: { $multiply: ["$$item.quantity", "$$item.unitPrice"] },
                },
              },
            },
            paid: { $sum: { $ifNull: ["$payments.amount", []] } },
            todayCollected: {
              $sum: {
                $map: {
                  input: {
                    $filter: {
                      input: { $ifNull: ["$payments", []] },
                      as: "payment",
                      cond: {
                        $eq: [
                          {
                            $dateToString: {
                              date: "$$payment.paidAt",
                              format: "%Y-%m-%d",
                              timezone: "Asia/Kolkata",
                            },
                          },
                          {
                            $dateToString: {
                              date: "$$NOW",
                              format: "%Y-%m-%d",
                              timezone: "Asia/Kolkata",
                            },
                          },
                        ],
                      },
                    },
                  },
                  as: "payment",
                  in: "$$payment.amount",
                },
              },
            },
            isToday: {
              $eq: [
                {
                  $dateToString: {
                    date: "$orderDate",
                    format: "%Y-%m-%d",
                    timezone: "Asia/Kolkata",
                  },
                },
                {
                  $dateToString: {
                    date: "$$NOW",
                    format: "%Y-%m-%d",
                    timezone: "Asia/Kolkata",
                  },
                },
              ],
            },
            isThisMonth: {
              $eq: [
                {
                  $dateToString: {
                    date: "$orderDate",
                    format: "%Y-%m",
                    timezone: "Asia/Kolkata",
                  },
                },
                {
                  $dateToString: {
                    date: "$$NOW",
                    format: "%Y-%m",
                    timezone: "Asia/Kolkata",
                  },
                },
              ],
            },
          },
        },
        {
          $group: {
            _id: null,
            todaySales: {
              $sum: {
                $cond: [{ $and: ["$isToday", "$isActiveSale"] }, "$total", 0],
              },
            },
            monthlySales: {
              $sum: {
                $cond: [
                  { $and: ["$isThisMonth", "$isActiveSale"] },
                  "$total",
                  0,
                ],
              },
            },
            todayOrders: {
              $sum: {
                $cond: [{ $and: ["$isToday", "$isActiveSale"] }, 1, 0],
              },
            },
            totalCollection: { $sum: "$paid" },
            todayCollected: { $sum: "$todayCollected" },
            pendingDeliveries: {
              $sum: { $cond: [{ $eq: ["$deliveryStatus", "Pending"] }, 1, 0] },
            },
          },
        },
      ]),
      Order.find({ deliveryStatus: { $ne: "Cancelled" } })
        .populate("customer", "name phone")
        .sort({ orderDate: -1 })
        .limit(6)
        .lean(),
      Customer.find({ active: true }).select("_id").lean(),
      Order.find().lean(),
    ]);
    const metrics = summary[0] || {};
    const activeCustomerIds = new Set(
      activeCustomers.map((customer) => String(customer._id)),
    );
    const ordersByCustomer = new Map();
    for (const order of ledgerOrders) {
      const customerId = String(order.customer);
      if (!activeCustomerIds.has(customerId)) continue;
      const customerOrders = ordersByCustomer.get(customerId) || [];
      customerOrders.push(order);
      ordersByCustomer.set(customerId, customerOrders);
    }
    const totalDue = [...ordersByCustomer.values()].reduce(
      (sum, customerOrders) => sum + customerDue(customerOrders),
      0,
    );
    const recentWithBalances = recentOrders.map((order) => {
      const customerId = String(order.customer?._id || order.customer);
      return withTotals(order, ordersByCustomer.get(customerId) || [order]);
    });
    res.json({
      customerCount,
      todaySales: metrics.todaySales || 0,
      monthlySales: metrics.monthlySales || 0,
      totalCollection: metrics.totalCollection || 0,
      todayCollected: metrics.todayCollected || 0,
      totalDue,
      todayOrders: metrics.todayOrders || 0,
      pendingDeliveries: metrics.pendingDeliveries || 0,
      recentOrders: recentWithBalances,
    });
  } catch (e) {
    next(e);
  }
});

export default router;
