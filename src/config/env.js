import "dotenv/config";

function parseOrigins(raw) {
  return (raw || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

const allowedOrigins = parseOrigins(process.env.CLIENT_URL);
const primaryClientUrl = allowedOrigins[0] || "http://localhost:3000";

export const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: Number(process.env.PORT) || 5000,
  DB_URI: process.env.DB_URI || "",
  DB_NAME: process.env.DB_NAME || "wedplan",
  CLIENT_URL: primaryClientUrl,
  ALLOWED_ORIGINS: allowedOrigins,
  BETTER_AUTH_URL: (process.env.BETTER_AUTH_URL || primaryClientUrl).replace(
    /\/+$/,
    "",
  ),
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || "",
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || "",
  IMGBB_API_KEY: process.env.IMGBB_API_KEY || "",
  ADMIN_EMAIL: process.env.ADMIN_EMAIL || "",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "",
};

if (!env.DB_URI) {
  throw new Error("Missing required environment variable: DB_URI");
}

