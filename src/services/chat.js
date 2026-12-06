import { getMessages, getMessagesAfter, markChatRead, sendChatMessage } from "./api.js";
import { createChatPoller } from "./chat-poller.js";

const defaultTransport = { getMessages, getMessagesAfter, markChatRead, sendChatMessage };

export function openChat(matchId, options = {}) {
  return createChatPoller(matchId, {
    ...options,
    transport: options.transport || defaultTransport,
  });
}
