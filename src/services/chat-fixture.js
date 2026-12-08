const FIXTURE_FLAG = "chatFixture";
const FIXTURE_UID = "local-chat-tester";
const FIXTURE_MATCH_ID = "fixture-match";
const PEER_UID = "fixture-peer";

export function isLocalChatFixtureAllowed(isDev, search) {
  return isDev === true && new URLSearchParams(search || "").get(FIXTURE_FLAG) === "1";
}

const isEnabled = () =>
  typeof window !== "undefined" &&
  isLocalChatFixtureAllowed(import.meta.env.DEV, window.location.search);

const json = (status, body) => {
  if (status >= 400) {
    const error = new Error(body.detail);
    error.status = status;
    throw error;
  }
  return body;
};

export function createLocalChatFixture({
  now = () => Date.now(),
  scheduleReply = (callback) => setTimeout(callback, 700),
  cancelReply = (timer) => clearTimeout(timer),
  shouldFailPoll = () => false,
} = {}) {
  const initialMessage = {
    id: "fixture-welcome",
    sender_id: PEER_UID,
    content: "Hi! This is a local demo match. Send a message and I’ll reply here.",
    sent_at: new Date(now() - 60_000).toISOString(),
    is_read: false,
  };

  let messages = [initialMessage];
  let nextMessageId = 1;
  let otherReadAt = null;
  let replyTimer;

  const match = {
    match_id: FIXTURE_MATCH_ID,
    matched_at: initialMessage.sent_at,
    profile: {
      id: PEER_UID,
      display_name: "Demo match",
      age: 28,
      verified: false,
      profile_photo: "",
      photo_urls: [],
    },
    last_message: initialMessage.content,
    last_message_at: initialMessage.sent_at,
    unread_count: 0,
  };

  function handleRequest(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const url = new URL(path, "http://localhost");

    if (url.pathname === "/api/matches" && method === "GET") {
      return json(200, { results: [{ ...match }] });
    }

    const route = url.pathname.match(/^\/api\/matches\/([^/]+)(?:\/(messages|read))?$/);
    if (!route || decodeURIComponent(route[1]) !== FIXTURE_MATCH_ID) {
      return json(404, { detail: "This local chat fixture route was not found." });
    }

    const subroute = route[2];
    if (subroute === "read" && method === "POST") {
      return json(200, { read: 0 });
    }

    if (subroute !== "messages") {
      return json(404, { detail: "This local chat fixture route was not found." });
    }

    if (method === "GET") {
      const after = url.searchParams.get("after");
      const before = url.searchParams.get("before");
      if (after && shouldFailPoll()) {
        const error = new Error("Temporary fixture outage. Reconnect to try again.");
        error.status = 503;
        error.retryAfter = "60";
        throw error;
      }
      let results = messages;
      if (after) results = results.filter((message) => Date.parse(message.sent_at) > Date.parse(after));
      if (before) results = results.filter((message) => Date.parse(message.sent_at) < Date.parse(before));
      if (before) results = results.slice(-50);
      else results = results.slice(-100);
      return json(200, { results: results.map((message) => ({ ...message })), other_read_at: otherReadAt });
    }

    if (method === "POST") {
      let body;
      try {
        body = JSON.parse(options.body || "{}");
      } catch {
        return json(400, { detail: "Message body must be valid JSON." });
      }
      const content = typeof body.content === "string" ? body.content.trim() : "";
      if (!content || content.length > 1000) {
        return json(400, { detail: "Messages must be 1 to 1000 characters." });
      }

      const sentAt = new Date(now()).toISOString();
      const message = {
        id: `fixture-message-${nextMessageId++}`,
        sender_id: FIXTURE_UID,
        content,
        sent_at: sentAt,
        is_read: false,
      };
      messages = [...messages, message];
      match.last_message = content.slice(0, 80);
      match.last_message_at = sentAt;

      cancelReply(replyTimer);
      replyTimer = scheduleReply(() => {
        const replyAt = new Date(now()).toISOString();
        otherReadAt = sentAt;
        messages = messages.map((item) =>
          item.id === message.id ? { ...item, is_read: true } : item,
        );
        const reply = {
          id: `fixture-message-${nextMessageId++}`,
          sender_id: PEER_UID,
          content: `Fixture reply: I received “${content}”. This message stayed local.`,
          sent_at: replyAt,
          is_read: false,
        };
        messages = [...messages, reply];
        match.last_message = reply.content.slice(0, 80);
        match.last_message_at = replyAt;
      });

      return json(201, { ...message });
    }

    return json(405, { detail: "That method is not available in the local chat fixture." });
  }

  return { handleRequest };
}

const localChatFixture = createLocalChatFixture({
  shouldFailPoll: () =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("chatFixtureOffline") === "1",
});

export function isLocalChatFixtureEnabled() {
  return isEnabled();
}

export function getLocalChatFixtureUser() {
  return isEnabled() ? { uid: FIXTURE_UID, isLocalChatFixture: true } : null;
}

export function handleLocalChatFixtureRequest(path, options = {}) {
  return localChatFixture.handleRequest(path, options);
}
