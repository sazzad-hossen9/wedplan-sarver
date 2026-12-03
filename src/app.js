import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { connectDB } from "./config/db.js";
import routes from "./routes/index.js";
import { handleStripeWebhook } from "./routes/payments/webhook.js";
import { notFound } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";

const app = express();

// Stripe webhook MUST be registered BEFORE express.json() to preserve raw Buffer body
app.post(
  "/api/webhooks/stripe",
  express.raw({ type: "application/json" }),
  handleStripeWebhook,
);

const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser clients (curl, server-to-server, Stripe webhooks)
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, "");
    if (env.ALLOWED_ORIGINS.includes(normalized)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "2mb" }));

// Ensure DB connection is ready (important for serverless deployments)
app.use(async (_req, _res, next) => {
  await connectDB();
  next();
});

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "WedPlan Backend API",
  });
});

app.use("/", routes);

app.use(notFound);
app.use(errorHandler);

export default app;
