import { Router } from "express";
import { connectDB } from "../config/db.js";
import { sendResponse } from "../utils/apiResponse.js";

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

export default router;
