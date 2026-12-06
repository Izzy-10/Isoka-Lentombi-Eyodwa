import { getMessages, getMessagesAfter, markChatRead, sendChatMessage } from "./api.js";

const POLL_INTERVAL = 4000;

export function openChat(matchId, { onMessage, onRead, onReady, onError, onStatus, after }) {
  let closed = false;
  let inFlight = false;
  let ready = false;
  let cursor = after ? new Date(Date.parse(after) - 1).toISOString() : null;
  let timer;

  const poll = async () => {
    if (closed || inFlight) return;
    inFlight = true;
    try {
      const response = cursor ? await getMessagesAfter(matchId, cursor) : await getMessages(matchId);
      if (closed) return;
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
      onStatus("offline");
      onError(error.message || "Unable to reach chat. Retrying…");
    } finally {
      inFlight = false;
      if (!closed) timer = setTimeout(poll, POLL_INTERVAL);
    }
  };

  void poll();

  return {
    send: async (content) => {
      if (closed) throw new Error("This chat is no longer available.");
      const message = await sendChatMessage(matchId, content);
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
        await markChatRead(matchId);
      } catch (error) {
        if (error.status === 401 || error.status === 404) {
          closed = true;
          onStatus("closed");
        }
        onError(error.message || "Unable to update message status.");
      }
    },
    close: () => { closed = true; clearTimeout(timer); },
  };
}
