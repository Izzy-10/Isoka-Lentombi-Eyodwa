import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createLocalChatFixture,
  isLocalChatFixtureAllowed,
} from "../src/services/chat-fixture.js";

const createTestFixture = () => {
  let currentTime = Date.parse("2026-12-06T12:00:00.000Z");
  const scheduledReplies = [];
  const fixture = createLocalChatFixture({
    now: () => currentTime += 1000,
    scheduleReply: (callback) => {
      scheduledReplies.push(callback);
      return scheduledReplies.length;
    },
    cancelReply: () => {},
  });
  return { fixture, scheduledReplies };
};

describe("local chat fixture", () => {
  it("requires both development mode and the exact opt-in query flag", () => {
    assert.equal(isLocalChatFixtureAllowed(true, "?chatFixture=1"), true);
    assert.equal(isLocalChatFixtureAllowed(false, "?chatFixture=1"), false);
    assert.equal(isLocalChatFixtureAllowed(true, "?chatFixture=true"), false);
    assert.equal(isLocalChatFixtureAllowed(true, "?other=1"), false);
  });

  it("provides a demo match and welcome message", () => {
    const { fixture } = createTestFixture();
    const matches = fixture.handleRequest("/api/matches");
    const history = fixture.handleRequest("/api/matches/fixture-match/messages");

    assert.equal(matches.results.length, 1);
    assert.equal(matches.results[0].match_id, "fixture-match");
    assert.equal(matches.results[0].profile.display_name, "Demo match");
    assert.equal(history.results.length, 1);
    assert.equal(history.results[0].sender_id, "fixture-peer");
    assert.match(history.results[0].content, /local demo match/);
  });

  it("can hold and clear a simulated polling outage for reconnect testing", () => {
    let offline = true;
    const fixture = createLocalChatFixture({ shouldFailPoll: () => offline });
    const pollPath = "/api/matches/fixture-match/messages?after=2030-01-01T00%3A00%3A00.000Z";

    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.throws(
        () => fixture.handleRequest(pollPath),
        { status: 503, message: "Temporary fixture outage. Reconnect to try again.", retryAfter: "60" },
      );
    }
    offline = false;
    assert.deepEqual(fixture.handleRequest(pollPath).results, []);
  });

  it("stores a sent message in memory and returns a scripted peer reply", () => {
    const { fixture, scheduledReplies } = createTestFixture();
    const sent = fixture.handleRequest("/api/matches/fixture-match/messages", {
      method: "POST",
      body: JSON.stringify({ content: "  Sawubona from the test  " }),
    });

    assert.equal(sent.sender_id, "local-chat-tester");
    assert.equal(sent.content, "Sawubona from the test");
    assert.equal(sent.is_read, false);
    assert.equal(scheduledReplies.length, 1);

    scheduledReplies[0]();
    const response = fixture.handleRequest(
      `/api/matches/fixture-match/messages?after=${encodeURIComponent(sent.sent_at)}`,
    );
    const [reply] = response.results;

    assert.equal(response.results.length, 1);
    assert.equal(reply.sender_id, "fixture-peer");
    assert.equal(reply.content, "Fixture reply: I received “Sawubona from the test”. This message stayed local.");
    assert.equal(response.other_read_at, sent.sent_at);

    const history = fixture.handleRequest("/api/matches/fixture-match/messages");
    assert.equal(history.results.find((message) => message.id === sent.id).is_read, true);
    assert.equal(fixture.handleRequest("/api/matches").results[0].last_message, reply.content);
  });

  it("rejects empty, oversized, and malformed message bodies", () => {
    const { fixture } = createTestFixture();
    const send = (body) => fixture.handleRequest("/api/matches/fixture-match/messages", {
      method: "POST",
      body,
    });

    assert.throws(() => send(JSON.stringify({ content: "  " })), { status: 400 });
    assert.throws(() => send(JSON.stringify({ content: "x".repeat(1001) })), { status: 400 });
    assert.throws(() => send("not-json"), { status: 400 });
  });

  it("does not serve other match IDs or unsupported methods", () => {
    const { fixture } = createTestFixture();

    assert.throws(
      () => fixture.handleRequest("/api/matches/another-match/messages"),
      { status: 404 },
    );
    assert.throws(
      () => fixture.handleRequest("/api/matches/fixture-match/messages", { method: "DELETE" }),
      { status: 405 },
    );
  });
});
