import { Router } from "express";
import { connectDB } from "../config/db.js";
import { sendResponse } from "../utils/apiResponse.js";
import servicesRoutes from "./services/index.js";
import bookingsRoutes from "./bookings/index.js";
import statsRoutes from "./stats/index.js";
import adminRoutes from "./admin/index.js";
import usersRoutes from "./users/index.js";
import uploadRoutes from "./upload/index.js";
import paymentsRoutes from "./payments/index.js";

const router = Router();

router.get("/health", async (_req, res) => {
  await connectDB();
  return sendResponse(res, {
    message: "WedPlan API is healthy",
    data: {
      status: "ok",
      timestamp: new Date().toISOString(),
    },
  });
});

router.use("/users", usersRoutes);
router.use("/services", servicesRoutes);
router.use("/bookings", bookingsRoutes);
router.use("/stats", statsRoutes);
router.use("/admin", adminRoutes);
router.use("/upload", uploadRoutes);
router.use("/payments", paymentsRoutes);

export default router;
