const POLL_INTERVAL = 4000;
const MAX_POLL_INTERVAL = 30_000;
const MAX_TIMER_DELAY = 2_147_483_647;
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429]);
const PERMANENT_SERVER_STATUSES = new Set([501, 505]);

const isRetryablePollError = (error) => {
  const status = error?.status;
  if (!Number.isInteger(status)) return true;
  return RETRYABLE_HTTP_STATUSES.has(status) || (
    status >= 500 && status <= 599 && !PERMANENT_SERVER_STATUSES.has(status)
  );
};

export function parseRetryAfterDelay(value, now = Date.now()) {
  if (typeof value !== "string" || !value.trim()) return null;
  const retryAfter = value.trim();
  if (/^[+-]?\d+(?:\.\d+)?$/.test(retryAfter)) {
    if (!/^\d+$/.test(retryAfter)) return null;
    const delay = Number(retryAfter) * 1000;
    return Number.isFinite(delay) ? delay : null;
  }
  const retryAt = Date.parse(retryAfter);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - now) : null;
}

export function createChatPoller(matchId, {
  onMessage,
  onRead,
  onReady,
  onError,
  onStatus,
  after,
  transport,
  schedulePoll = setTimeout,
  cancelPoll = clearTimeout,
  pollInterval = POLL_INTERVAL,
  maxPollInterval = MAX_POLL_INTERVAL,
  random = Math.random,
  now = Date.now,
} = {}) {
  let closed = false;
  let inFlight = false;
  let ready = false;
  let consecutiveFailures = 0;
  let retryAfterMs = null;
  let cursor = after ? new Date(Date.parse(after) - 1).toISOString() : null;
  let timer;

  const scheduleAfter = (delay) => {
    if (delay <= MAX_TIMER_DELAY) {
      timer = schedulePoll(poll, delay);
      return;
    }

    const deadline = now() + delay;
    const scheduleChunk = () => {
      if (closed) return;
      const remaining = Math.max(0, deadline - now());
      const callback = remaining > MAX_TIMER_DELAY ? scheduleChunk : poll;
      timer = schedulePoll(callback, Math.min(remaining, MAX_TIMER_DELAY));
    };
    scheduleChunk();
  };

  const poll = async () => {
    if (closed || inFlight) return;
    inFlight = true;
    try {
      const response = cursor ? await transport.getMessagesAfter(matchId, cursor) : await transport.getMessages(matchId);
      if (closed) return;
      consecutiveFailures = 0;
      retryAfterMs = null;
      for (const message of response.results || []) onMessage?.(message);
      const newest = response.results?.at(-1)?.sent_at;
      if (newest) cursor = new Date(Date.parse(newest) - 1).toISOString();
      if (response.other_read_at) onRead?.({ other_read_at: response.other_read_at });
      onStatus("online");
      onError("");
      if (!ready) {
        ready = true;
        onReady?.();
      }
    } catch (error) {
      if (closed) return;
      if (!isRetryablePollError(error)) {
        closed = true;
        onStatus([401, 403, 404].includes(error.status) ? "closed" : "failed");
        onError(error.message || "Chat polling stopped because the request was rejected.");
        return;
      }
      consecutiveFailures += 1;
      retryAfterMs = parseRetryAfterDelay(error.retryAfter, now());
      onStatus("offline");
      onError(error.message || "Unable to reach chat. Retrying…");
    } finally {
      inFlight = false;
      if (!closed) {
        let retryDelay = pollInterval;
        if (consecutiveFailures > 0) {
          const backoff = Math.min(
            pollInterval * 2 ** (consecutiveFailures - 1),
            maxPollInterval,
          );
          retryDelay = Math.max(1, Math.floor(backoff / 2 + random() * (backoff / 2)));
        }
        scheduleAfter(Math.max(retryDelay, retryAfterMs ?? 0));
      }
    }
  };

  void poll();

  return {
    reconnect: () => {
      if (closed || inFlight || consecutiveFailures === 0) return false;
      cancelPoll(timer);
      timer = undefined;
      consecutiveFailures = 0;
      retryAfterMs = null;
      void poll();
      return true;
    },
    send: async (content) => {
      if (closed) throw new Error("This chat is no longer available.");
      const message = await transport.sendChatMessage(matchId, content);
      if (!closed) {
        onMessage?.(message);
        if (!cursor || Date.parse(message.sent_at) > Date.parse(cursor)) {
          cursor = new Date(Date.parse(message.sent_at) - 1).toISOString();
        }
      }
      return message;
    },
    markRead: async () => {
      if (closed) return;
      try {
        await transport.markChatRead(matchId);
      } catch (error) {
        if (error.status === 401 || error.status === 404) {
          closed = true;
          onStatus("closed");
        }
        onError(error.message || "Unable to update message status.");
      }
    },
    close: () => { closed = true; cancelPoll(timer); },
  };
}
