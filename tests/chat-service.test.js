import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createChatPoller, parseRetryAfterDelay } from "../src/services/chat-poller.js";

const message = (id, senderId, sentAt) => ({
  id,
  sender_id: senderId,
  content: id,
  sent_at: sentAt,
  is_read: false,
});

function createHarness(transport, { after, pollInterval, maxPollInterval, random, now } = {}) {
  const scheduled = [];
  const cancelled = [];
  const events = { messages: [], reads: [], statuses: [], errors: [] };
  let readyCount = 0;
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const chat = createChatPoller("fixture-match", {
    after,
    pollInterval,
    maxPollInterval,
    random,
    now,
    transport,
    onMessage: (item) => events.messages.push(item),
    onRead: (item) => events.reads.push(item),
    onStatus: (status) => events.statuses.push(status),
    onError: (error) => events.errors.push(error),
    onReady: () => {
      readyCount += 1;
      resolveReady();
    },
    schedulePoll: (callback, delay) => {
      const timer = { callback, delay };
      scheduled.push(timer);
      return timer;
    },
    cancelPoll: (timer) => cancelled.push(timer),
  });
  return { chat, ready, events, scheduled, cancelled, get readyCount() { return readyCount; } };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("Timed out waiting for poller state.");
}

describe("chat polling", () => {
  it("parses Retry-After seconds and HTTP-date values", () => {
    const now = Date.parse("2026-12-07T12:00:00.000Z");

    assert.equal(parseRetryAfterDelay("12", now), 12_000);
    assert.equal(parseRetryAfterDelay("Mon, 07 Dec 2026 12:01:00 GMT", now), 60_000);
    assert.equal(parseRetryAfterDelay("Mon, 07 Dec 2026 11:59:00 GMT", now), 0);
    assert.equal(parseRetryAfterDelay("invalid", now), null);
    assert.equal(parseRetryAfterDelay("-5", now), null);
  });

  it("loads history, advances the cursor, and delivers new messages and read receipts", async () => {
    const first = message("first", "fixture-peer", "2026-12-06T12:00:00.000Z");
    const next = message("next", "fixture-peer", "2026-12-06T12:00:04.000Z");
    const calls = [];
    const transport = {
      getMessages: async (matchId) => {
        calls.push(["history", matchId]);
        return { results: [first], other_read_at: null };
      },
      getMessagesAfter: async (matchId, cursor) => {
        calls.push(["after", matchId, cursor]);
        return { results: [next], other_read_at: "2026-12-06T12:00:03.000Z" };
      },
      sendChatMessage: async () => { throw new Error("Unexpected send"); },
      markChatRead: async () => {},
    };
    const harness = createHarness(transport);

    await harness.ready;
    assert.deepEqual(calls, [["history", "fixture-match"]]);
    assert.deepEqual(harness.events.messages, [first]);
    assert.deepEqual(harness.events.statuses, ["online"]);
    assert.deepEqual(harness.events.errors, [""]);
    assert.equal(harness.readyCount, 1);
    assert.equal(harness.scheduled[0].delay, 4000);

    await harness.scheduled[0].callback();

    assert.deepEqual(calls[1], [
      "after",
      "fixture-match",
      "2026-12-06T11:59:59.999Z",
    ]);
    assert.deepEqual(harness.events.messages, [first, next]);
    assert.deepEqual(harness.events.reads, [{ other_read_at: "2026-12-06T12:00:03.000Z" }]);
    assert.equal(harness.readyCount, 1);
    harness.chat.close();
  });

  it("retries transient failures and returns online after recovery", async () => {
    let attempts = 0;
    const transport = {
      getMessages: async () => {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error("Temporary network error");
          error.status = 503;
          throw error;
        }
        return { results: [], other_read_at: null };
      },
      getMessagesAfter: async () => ({ results: [], other_read_at: null }),
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const harness = createHarness(transport);

    await waitFor(() => harness.events.statuses.includes("offline") && harness.scheduled.length === 1);
    assert.deepEqual(harness.events.statuses, ["offline"]);
    assert.deepEqual(harness.events.errors, ["Temporary network error"]);
    assert.equal(harness.scheduled.length, 1);

    await harness.scheduled[0].callback();
    await harness.ready;

    assert.deepEqual(harness.events.statuses, ["offline", "online"]);
    assert.deepEqual(harness.events.errors, ["Temporary network error", ""]);
    assert.equal(attempts, 2);
    assert.equal(harness.readyCount, 1);
    harness.chat.close();
  });

  it("manually reconnects immediately and resets the retry backoff", async () => {
    let attempts = 0;
    const transport = {
      getMessages: async () => {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error("Temporary network error");
          error.status = 503;
          throw error;
        }
        return { results: [], other_read_at: null };
      },
      getMessagesAfter: async () => ({ results: [], other_read_at: null }),
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const harness = createHarness(transport, { pollInterval: 100, random: () => 0 });

    await waitFor(() => harness.events.statuses.includes("offline") && harness.scheduled.length === 1);
    const pendingRetry = harness.scheduled[0];
    assert.equal(harness.chat.reconnect(), true);
    await harness.ready;

    assert.deepEqual(harness.events.statuses, ["offline", "online"]);
    assert.equal(attempts, 2);
    assert.deepEqual(harness.cancelled, [pendingRetry]);
    assert.equal(harness.scheduled[1].delay, 100);
    assert.equal(harness.chat.reconnect(), false);
    harness.chat.close();
  });

  it("backs off exponentially with jitter, caps retries, and resets after success", async () => {
    let attempts = 0;
    const transport = {
      getMessages: async () => {
        attempts += 1;
        if (attempts <= 3) {
          const error = new Error("Temporary network error");
          error.status = 503;
          throw error;
        }
        return { results: [], other_read_at: null };
      },
      getMessagesAfter: async () => ({ results: [], other_read_at: null }),
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const harness = createHarness(transport, {
      pollInterval: 100,
      maxPollInterval: 250,
      random: () => 0.5,
    });

    await waitFor(() => harness.scheduled.length === 1);
    assert.equal(harness.scheduled[0].delay, 75);

    await harness.scheduled[0].callback();
    assert.equal(harness.scheduled[1].delay, 150);
    await harness.scheduled[1].callback();
    assert.equal(harness.scheduled[2].delay, 187);
    await harness.scheduled[2].callback();
    await harness.ready;

    assert.equal(harness.scheduled[3].delay, 100);
    assert.deepEqual(harness.events.statuses, ["offline", "offline", "offline", "online"]);
    assert.deepEqual(harness.events.errors, [
      "Temporary network error",
      "Temporary network error",
      "Temporary network error",
      "",
    ]);
    assert.equal(attempts, 4);
    harness.chat.close();
  });

  it("keeps retry delays inside the equal-jitter window", async () => {
    const failingTransport = {
      getMessages: async () => {
        const error = new Error("Temporary network error");
        error.status = 503;
        throw error;
      },
      getMessagesAfter: async () => ({ results: [], other_read_at: null }),
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const minimumJitter = createHarness(failingTransport, { pollInterval: 100, random: () => 0 });
    const maximumJitter = createHarness(failingTransport, { pollInterval: 100, random: () => 0.99 });

    await waitFor(() => minimumJitter.scheduled.length === 1 && maximumJitter.scheduled.length === 1);

    const lowerDelay = minimumJitter.scheduled[0].delay;
    const upperDelay = maximumJitter.scheduled[0].delay;
    assert.equal(lowerDelay, 50);
    assert.equal(upperDelay, 99);
    assert.ok(lowerDelay >= 50 && lowerDelay < 100);
    assert.ok(upperDelay >= 50 && upperDelay < 100);
    minimumJitter.chat.close();
    maximumJitter.chat.close();
  });

  it("honors Retry-After seconds and dates beyond the client backoff cap", async () => {
    const fixedNow = Date.parse("2026-12-07T12:00:00.000Z");
    const retryCases = [
      ["12", 12_000],
      [new Date(fixedNow + 60_000).toUTCString(), 60_000],
      ["2147484", 2_147_483_647],
    ];

    for (const [retryAfter, expectedDelay] of retryCases) {
      const transport = {
        getMessages: async () => {
          const error = new Error("Please retry later.");
          error.status = 429;
          error.retryAfter = retryAfter;
          throw error;
        },
        getMessagesAfter: async () => ({ results: [], other_read_at: null }),
        sendChatMessage: async () => {},
        markChatRead: async () => {},
      };
      const harness = createHarness(transport, {
        pollInterval: 100,
        maxPollInterval: 250,
        random: () => 0,
        now: () => fixedNow,
      });

      await waitFor(() => harness.scheduled.length === 1);
      assert.equal(harness.scheduled[0].delay, expectedDelay);
      harness.chat.close();
    }
  });

  it("retries transient HTTP statuses", async () => {
    for (const status of [408, 425, 500, 502, 504, 599]) {
      const transport = {
        getMessages: async () => {
          const error = new Error(`Temporary request error: ${status}`);
          error.status = status;
          throw error;
        },
        getMessagesAfter: async () => ({ results: [], other_read_at: null }),
        sendChatMessage: async () => {},
        markChatRead: async () => {},
      };
      const harness = createHarness(transport, { pollInterval: 100, random: () => 0 });

      await waitFor(() => harness.scheduled.length === 1);

      assert.deepEqual(harness.events.statuses, ["offline"]);
      assert.equal(harness.scheduled[0].delay, 50);
      harness.chat.close();
    }
  });

  it("stops polling on permanent HTTP errors", async () => {
    for (const [status, expectedStatus] of [
      [400, "failed"],
      [403, "closed"],
      [404, "closed"],
      [405, "failed"],
      [409, "failed"],
      [410, "failed"],
      [422, "failed"],
      [499, "failed"],
      [501, "failed"],
      [505, "failed"],
    ]) {
      const transport = {
        getMessages: async () => {
          const error = new Error(`Request rejected: ${status}`);
          error.status = status;
          throw error;
        },
        getMessagesAfter: async () => ({ results: [], other_read_at: null }),
        sendChatMessage: async () => {},
        markChatRead: async () => {},
      };
      const harness = createHarness(transport);

      await waitFor(() => harness.events.statuses.includes(expectedStatus));

      assert.deepEqual(harness.events.statuses, [expectedStatus]);
      assert.deepEqual(harness.events.errors, [`Request rejected: ${status}`]);
      assert.equal(harness.scheduled.length, 0);
      await assert.rejects(harness.chat.send("Should not send"), /chat is no longer available/);
    }
  });

  it("closes on an authentication error without scheduling another poll", async () => {
    let attempts = 0;
    const transport = {
      getMessages: async () => {
        attempts += 1;
        const error = new Error("Log in to continue.");
        error.status = 401;
        throw error;
      },
      getMessagesAfter: async () => ({ results: [], other_read_at: null }),
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const harness = createHarness(transport);

    await waitFor(() => harness.events.statuses.includes("closed"));

    assert.deepEqual(harness.events.statuses, ["closed"]);
    assert.deepEqual(harness.events.errors, ["Log in to continue."]);
    assert.equal(attempts, 1);
    assert.equal(harness.scheduled.length, 0);
    await assert.rejects(harness.chat.send("Should not send"), /chat is no longer available/);
  });

  it("cancels the pending poll and ignores its callback after close", async () => {
    let incrementalCalls = 0;
    const transport = {
      getMessages: async () => ({ results: [], other_read_at: null }),
      getMessagesAfter: async () => {
        incrementalCalls += 1;
        return { results: [], other_read_at: null };
      },
      sendChatMessage: async () => {},
      markChatRead: async () => {},
    };
    const harness = createHarness(transport);

    await harness.ready;
    const pendingPoll = harness.scheduled[0];
    harness.chat.close();
    await pendingPoll.callback();

    assert.deepEqual(harness.cancelled, [pendingPoll]);
    assert.equal(incrementalCalls, 0);
    assert.equal(harness.scheduled.length, 1);
  });
});
