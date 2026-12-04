import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { connectDB } from "./config/db.js";
import routes from "./routes/index.js";
import { handleStripeWebhook } from "./routes/payments/webhook.js";
import { notFound } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";

const app = express();

// Step 1: Stripe webhook must stay BEFORE express.json() so Stripe gets the raw Buffer body
app.post(
  "/api/webhooks/stripe",
  express.raw({ type: "application/json" }),
  handleStripeWebhook,
);

// Step 2: Allow requests from our Next.js frontend with credentials
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/+$/, "");
      if (env.ALLOWED_ORIGINS.includes(cleanOrigin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Step 3: Parse JSON bodies for all normal routes
app.use(express.json({ limit: "2mb" }));

// Step 4: Make sure MongoDB is connected on every serverless cold start
app.use(async (_req, _res, next) => {
  await connectDB();
  next();
});

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "WedPlan API is running",
  });
});

// Step 5: Mount all API routes
app.use("/", routes);

app.use(notFound);
app.use(errorHandler);

export default app;
