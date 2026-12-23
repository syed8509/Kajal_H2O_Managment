import dashboardRoutes from "../modules/dashboard/routes.js";
import customerRoutes from "../modules/customers/routes.js";
import orderRoutes from "../modules/orders/routes.js";
import paymentRoutes from "../modules/payments/routes.js";
import ledgerRoutes from "../modules/ledger/routes.js";
import reportRoutes from "../modules/reports/routes.js";

export const authenticatedRoutes = [
  dashboardRoutes,
  customerRoutes,
  orderRoutes,
  paymentRoutes,
  ledgerRoutes,
  reportRoutes,
];
