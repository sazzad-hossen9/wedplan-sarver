export function sendResponse(
  res,
  { statusCode = 200, success = true, message = "Success", data = null, meta = null },
) {
  const payload = {
    success,
    message,
    data,
  };
  if (meta) {
    payload.meta = meta;
  }
  return res.status(statusCode).json(payload);
}
