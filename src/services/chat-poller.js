const POLL_INTERVAL = 4000;
const MAX_POLL_INTERVAL = 30_000;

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
} = {}) {
  let closed = false;
  let inFlight = false;
  let ready = false;
  let consecutiveFailures = 0;
  let cursor = after ? new Date(Date.parse(after) - 1).toISOString() : null;
  let timer;

  const poll = async () => {
    if (closed || inFlight) return;
    inFlight = true;
    try {
      const response = cursor ? await transport.getMessagesAfter(matchId, cursor) : await transport.getMessages(matchId);
      if (closed) return;
      consecutiveFailures = 0;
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
      if ([401, 403, 404].includes(error.status)) {
        closed = true;
        onStatus("closed");
        onError(error.message);
        return;
      }
      consecutiveFailures += 1;
      onStatus("offline");
      onError(error.message || "Unable to reach chat. Retrying…");
    } finally {
      inFlight = false;
      if (!closed) {
        if (consecutiveFailures === 0) {
          timer = schedulePoll(poll, pollInterval);
        } else {
          const backoff = Math.min(
            pollInterval * 2 ** (consecutiveFailures - 1),
            maxPollInterval,
          );
          const jitteredBackoff = Math.max(1, Math.floor(backoff / 2 + random() * (backoff / 2)));
          timer = schedulePoll(poll, jitteredBackoff);
        }
      }
    }
  };

  void poll();

  return {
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
