import { env } from "../config/env.js";

export function errorHandler(err, _req, res, _next) {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON payload",
    });
  }

  if (err?.name === "MulterError") {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "File is too large. Maximum allowed size is 5MB."
        : err.message || "File upload error";
    return res.status(400).json({
      success: false,
      message,
    });
  }

  const statusCode = err?.statusCode || 500;
  const message =
    statusCode >= 500 && env.NODE_ENV === "production"
      ? "Internal server error"
      : err?.message || "Internal server error";

  const payload = {
    success: false,
    message,
  };

  if (err?.details) {
    payload.details = err.details;
  }

  if (statusCode >= 500) {
    console.error("[Server Error]", err);
  }

  return res.status(statusCode).json(payload);
}

