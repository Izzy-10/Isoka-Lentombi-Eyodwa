export function createApiError(response, body = {}) {
  const error = new Error(body.detail || "Something went wrong. Try again.");
  error.status = response.status;

  const retryAfter = response.headers?.get?.("Retry-After");
  if (retryAfter) error.retryAfter = retryAfter;

  return error;
}
