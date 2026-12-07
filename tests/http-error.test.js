import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createApiError } from "../src/services/http-error.js";

const response = (status, retryAfter) => ({
  status,
  headers: new Headers(retryAfter ? { "Retry-After": retryAfter } : {}),
});

describe("API retry metadata", () => {
  it("preserves Retry-After and the response status on API errors", () => {
    const error = createApiError(response(429, "12"), { detail: "Too many requests." });

    assert.equal(error.message, "Too many requests.");
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, "12");
  });

  it("leaves retry metadata unset when the response has no Retry-After", () => {
    const error = createApiError(response(503), {});

    assert.equal(error.status, 503);
    assert.equal(error.retryAfter, undefined);
  });
});
