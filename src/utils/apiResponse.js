// Every successful response has the same shape:
//   { success: true, message: "...", data: ... }
//
// Every error response has the same shape (see middleware/errorHandler.js):
//   { success: false, message: "..." }

export function sendSuccess(
  res,
  data = null,
  message = "Success",
  statusCode = 200,
  meta = null,
) {
  const payload = {
    success: true,
    message,
    data,
  };

  if (meta) {
    payload.meta = meta;
  }

  return res.status(statusCode).json(payload);
}
