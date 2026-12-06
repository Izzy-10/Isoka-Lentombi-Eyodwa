// api/_lib/firebase.js
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";

// api/_lib/util.js
import { randomUUID } from "node:crypto";
var HttpError = class extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
};
var uuid = () => randomUUID();
var toDate = (v) => v == null ? null : v instanceof Date ? v : typeof v.toDate === "function" ? v.toDate() : new Date(v);
var iso = (v) => {
  const d = toDate(v);
  return d ? d.toISOString() : null;
};
var SAST_MS = 2 * 3600 * 1e3;
var dayKey = (d = /* @__PURE__ */ new Date()) => new Date(d.getTime() + SAST_MS).toISOString().slice(0, 10);
var startOfDay = (d = /* @__PURE__ */ new Date()) => new Date(Date.parse(`${dayKey(d)}T00:00:00.000Z`) - SAST_MS);
function parseDob(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = /* @__PURE__ */ new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}
function ageFrom(dob, now = /* @__PURE__ */ new Date()) {
  const [y, m, d] = dob.split("-").map(Number);
  const month = now.getUTCMonth() + 1;
  return now.getUTCFullYear() - y - (month < m || month === m && now.getUTCDate() < d ? 1 : 0);
}
var pairId = (a, b) => [a, b].sort().join("_");

// api/_lib/firebase.js
var override = null;
function init() {
  if (getApps().length) return;
  const json = process.env.FIREBASE_CREDENTIALS_JSON || process.env.GCP_SERVICE_ACCOUNT;
  if (!json) throw new HttpError(500, "The server is missing Firebase Admin credentials.");
  try {
    const serviceAccount = JSON.parse(json);
    if (typeof serviceAccount.private_key === "string") serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(serviceAccount), storageBucket: process.env.FIREBASE_STORAGE_BUCKET || void 0 });
  } catch {
    throw new HttpError(500, "Firebase Admin credentials aren't valid service account JSON.");
  }
}
var db = () => override?.db ?? (init(), getFirestore());
var auth = () => override?.auth ?? (init(), getAuth());
var bucket = () => override?.bucket ?? (init(), getStorage().bucket());

// api/_lib/config.js
var FREE_DAILY_SWIPES = 10;
var PREMIUM_DAILY_SUPERLIKES = 5;
var MAX_MESSAGE_LENGTH = 1e3;
var GENDERS = ["Man", "Woman", "Non-binary"];
var REPORT_REASONS = ["fake_profile", "harassment", "inappropriate_content", "scam", "underage", "other"];
var REJECT_REASONS = {
  no_match: "The selfie doesn't match the profile photos",
  pose: "The pose wasn't followed",
  unclear: "The selfie is unclear or looks edited",
  expired: "It wasn't reviewed in time"
};
var termsVersion = () => process.env.TERMS_VERSION || "2026-11-draft";
var adminUids = () => (process.env.ADMIN_UIDS || "").split(",").map((s) => s.trim()).filter(Boolean);
var storageBucketName = () => process.env.FIREBASE_STORAGE_BUCKET || "";
var paymentEmailDomain = () => process.env.PAYMENT_EMAIL_DOMAIN || "pay.isoka.app";
var PLANS = {
  premium: { name: "Isoka Premium", amount: 9900, days: 30, features: ["Unlimited swipes", "5 super likes a day", "Up to 10 photos"] },
  vip: { name: "Isoka VIP", amount: 24900, days: 30, features: ["Everything in Premium", "Unlimited super likes"] }
};
var RANK = { free: 0, premium: 1, vip: 2 };
var POSES = [
  "holding up two fingers (a peace sign)",
  "giving a thumbs up",
  "holding up three fingers",
  "touching your nose with one finger",
  "holding your open hand flat next to your face",
  "holding a closed fist next to your cheek"
];

// api/_lib/auth.js
var STALE_MS = 10 * 60 * 1e3;
async function authenticate(req) {
  const [scheme, token] = String(req.headers?.authorization || "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) throw new HttpError(401, "Log in to continue.");
  let decoded;
  try {
    decoded = await auth().verifyIdToken(token);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(401, "Invalid or expired login. Log in again.");
  }
  const uid = decoded.uid;
  const ref = db().collection("users").doc(uid);
  const snap = await ref.get();
  const now = /* @__PURE__ */ new Date();
  const defaults = { tier: "free", tier_expires_at: null, is_verified: false, is_banned: false, email: "", phone_number: "", created_at: now, last_active_at: now };
  let user = { ...defaults, ...snap.exists ? snap.data() : {} };
  if (!snap.exists) await ref.set(user);
  if (user.is_banned) throw new HttpError(403, "This account has been suspended.");
  const patch = {};
  if (snap.exists) {
    for (const k of Object.keys(defaults)) if (!(k in snap.data())) patch[k] = defaults[k];
  }
  const expires = toDate(user.tier_expires_at);
  if (user.tier !== "free" && expires && expires <= now) {
    patch.tier = "free";
    patch.tier_expires_at = null;
  }
  if (decoded.email && decoded.email !== user.email) patch.email = decoded.email;
  if (decoded.phone_number && decoded.phone_number !== user.phone_number) patch.phone_number = decoded.phone_number;
  if (!user.last_active_at || now - toDate(user.last_active_at) > STALE_MS) {
    patch.last_active_at = now;
    try {
      await db().collection("profiles").doc(uid).update({ last_active_at: now });
    } catch {
    }
  }
  if (Object.keys(patch).length) {
    await ref.update(patch);
    user = { ...user, ...patch };
  }
  return { uid, user, isAdmin: adminUids().includes(uid) };
}

// api/_lib/notify.js
var notifRef = (id = uuid()) => db().collection("notifications").doc(id);
var notifDoc = (userId, type, content, data = {}) => ({
  user_id: userId,
  type,
  content: String(content).slice(0, 200),
  data,
  is_read: false,
  created_at: /* @__PURE__ */ new Date()
});
var notify = (userId, type, content, data = {}, id) => notifRef(id).set(notifDoc(userId, type, content, data));

// api/_lib/profile.js
function profileOut(p, user) {
  return {
    display_name: p.display_name,
    dob: p.dob,
    gender: p.gender,
    looking_for: p.looking_for,
    bio: p.bio || "",
    interests: p.interests,
    province: p.province,
    city: p.city,
    lat: p.lat ?? null,
    lng: p.lng ?? null,
    profile_photo: p.profile_photo,
    photo_urls: p.photo_urls,
    video_url: p.video_url || "",
    tiktok_username: p.tiktok_username || "",
    age: ageFrom(p.dob),
    verified: !!user.is_verified
  };
}
function isOwnPhoto(url, uid) {
  const bucket2 = storageBucketName();
  if (!bucket2) return true;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
  if (u.protocol !== "https:" || u.hostname !== "firebasestorage.googleapis.com" || !m || m[1] !== bucket2) return false;
  let obj;
  try {
    obj = decodeURIComponent(m[2]);
  } catch {
    return false;
  }
  return obj.startsWith(`users/${uid}/photos/`) && !obj.includes("..");
}
var str = (v) => typeof v === "string" ? v.trim() : "";
function validateProfile(b, { uid, user, existing }) {
  const errors = {};
  const out = {};
  out.display_name = str(b.display_name);
  if (out.display_name.length < 2) errors.display_name = "Enter the name you want people to see.";
  else if (out.display_name.length > 30) errors.display_name = "Use 30 characters or fewer for your name.";
  const dob = parseDob(b.dob);
  if (!dob) errors.dob = "Enter your date of birth.";
  else if (ageFrom(dob) < 18) errors.dob = "You must be 18 or older to use Isoka.";
  else if (existing && dob !== existing.dob) errors.dob = "Date of birth can't be changed. Contact us if it's wrong.";
  out.dob = dob;
  if (!GENDERS.includes(b.gender)) errors.gender = "Choose a valid option.";
  out.gender = b.gender;
  out.looking_for = str(b.looking_for);
  if (!out.looking_for || out.looking_for.length > 40) errors.looking_for = "Choose what you're looking for.";
  out.bio = str(b.bio);
  if (out.bio.length > 300) errors.bio = "Keep your bio under 300 characters.";
  const interests = b.interests;
  if (!Array.isArray(interests) || !interests.every((i) => typeof i === "string" && i.length <= 30)) errors.interests = "Interests must be a list of text.";
  else if (interests.length < 3 || interests.length > 10) errors.interests = "Pick between 3 and 10 interests.";
  out.interests = interests;
  out.province = str(b.province);
  out.city = str(b.city);
  if (!out.province || out.province.length > 40) errors.province = "Choose your province.";
  if (!out.city || out.city.length > 60) errors.city = "Choose your city.";
  for (const [key, lim] of [["lat", 90], ["lng", 180]]) {
    if (!(key in b)) out[key] = existing?.[key] ?? null;
    else if (b[key] === null) out[key] = null;
    else if (typeof b[key] === "number" && Math.abs(b[key]) <= lim) out[key] = b[key];
    else errors[key] = "That location isn't valid.";
  }
  const limit = user.tier !== "free" ? 10 : 3;
  const photos = b.photo_urls;
  if (!Array.isArray(photos) || !photos.every((p) => typeof p === "string")) errors.photo_urls = "Photos must be a list of links.";
  else if (photos.length < (process.env.ALLOW_NO_PHOTOS === "1" ? 0 : 1) || photos.length > limit) errors.photo_urls = `Add between 1 and ${limit} photos.`;
  else if (new Set(photos).size !== photos.length) errors.photo_urls = "The same photo is in the list twice.";
  else if (!photos.every((p) => isOwnPhoto(p, uid))) errors.photo_urls = "Photos must be uploaded through Isoka.";
  out.photo_urls = photos;
  for (const [key, max] of [["video_url", 1e3], ["tiktok_username", 50]]) {
    const v = key in b ? str(b[key]) : existing?.[key] || "";
    if (v.length > max) errors[key] = "That is too long.";
    out[key] = v;
  }
  return { value: out, errors };
}
async function getProfile({ uid, user }) {
  const snap = await db().collection("profiles").doc(uid).get();
  if (!snap.exists) throw new HttpError(404, "Profile not set up yet.");
  return { status: 200, body: profileOut(snap.data(), user) };
}
async function putProfile({ uid, user, body }) {
  const ref = db().collection("profiles").doc(uid);
  const snap = await ref.get();
  const existing = snap.exists ? snap.data() : null;
  const { value, errors } = validateProfile(body, { uid, user, existing });
  if (!existing && body.accepted_terms !== true) errors.accepted_terms = "Accept the Terms and Privacy Policy to continue.";
  if (Object.keys(errors).length) throw new HttpError(400, Object.values(errors)[0], { errors });
  const now = /* @__PURE__ */ new Date();
  const doc = {
    ...value,
    profile_photo: value.photo_urls[0] || "",
    // the main photo is always the first one
    verified: !!user.is_verified,
    hidden: existing?.hidden ?? false,
    last_active_at: now,
    updated_at: now,
    created_at: existing?.created_at ?? now
  };
  const userPatch = {};
  if (body.accepted_terms === true) {
    userPatch.accepted_terms_at = now;
    userPatch.terms_version = termsVersion();
  }
  let badgeRemoved = false;
  if (existing && user.is_verified && value.photo_urls.some((u) => !(existing.photo_urls || []).includes(u))) {
    badgeRemoved = true;
    userPatch.is_verified = false;
    doc.verified = false;
  }
  await ref.set(doc);
  if (Object.keys(userPatch).length) await db().collection("users").doc(uid).update(userPatch);
  if (badgeRemoved) await notify(uid, "verify", "You added a new photo, so your gold badge was removed. Verify again to get it back.");
  return { status: existing ? 200 : 201, body: { ...profileOut(doc, { ...user, ...userPatch }), badge_removed: badgeRemoved } };
}

// api/_lib/matching.js
var card = (id, p) => ({
  id,
  display_name: p.display_name,
  verified: !!p.verified,
  age: ageFrom(p.dob),
  bio: p.bio || "",
  city: p.city,
  province: p.province,
  interests: p.interests,
  profile_photo: p.profile_photo,
  photo_urls: p.photo_urls,
  video_url: p.video_url || ""
});
async function blockedIds(uid) {
  const [a, b] = await Promise.all([
    db().collection("blocks").where("blocker_id", "==", uid).get(),
    db().collection("blocks").where("blocked_id", "==", uid).get()
  ]);
  return /* @__PURE__ */ new Set([...a.docs.map((d) => d.data().blocked_id), ...b.docs.map((d) => d.data().blocker_id)]);
}
function score(me2, other, now = /* @__PURE__ */ new Date()) {
  const mine2 = new Set(me2.interests);
  let s = other.interests.filter((i) => mine2.has(i)).length * 3;
  if (me2.looking_for === other.looking_for) s += 2;
  if (me2.city === other.city) s += 2;
  else if (me2.province === other.province) s += 1;
  const last = toDate(other.last_active_at);
  if (last && now - last < 3 * 864e5) s += 1.5;
  if (other.profile_photo && other.photo_urls.length >= 2) s += 0.5;
  return s + Math.random();
}
var counterRef = (uid) => db().collection("swipe_counts").doc(`${uid}_${dayKey()}`);
async function swipesLeft(uid, user) {
  if (user.tier !== "free") return null;
  const c = await counterRef(uid).get();
  return Math.max(0, FREE_DAILY_SWIPES - (c.exists ? c.data().n : 0));
}
async function discover({ uid, user, query: q }) {
  const meSnap = await db().collection("profiles").doc(uid).get();
  if (!meSnap.exists) throw new HttpError(409, "Finish setting up your profile first.");
  const me2 = meSnap.data();
  const minAge = q.min_age ? Number(q.min_age) : null;
  const maxAge = q.max_age ? Number(q.max_age) : null;
  if (minAge !== null && Number.isNaN(minAge) || maxAge !== null && Number.isNaN(maxAge)) throw new HttpError(400, "Age filters must be numbers.");
  const [seenSnap, blocked] = await Promise.all([db().collection("seen").doc(uid).get(), blockedIds(uid)]);
  const seen = new Set(seenSnap.exists ? seenSnap.data().ids : []);
  const found = [];
  let cursor = null;
  for (let page = 0; page < 4 && found.length < 20; page++) {
    let query = db().collection("profiles");
    if (q.gender) query = query.where("gender", "==", q.gender);
    if (q.city) query = query.where("city", "==", q.city);
    query = query.orderBy("last_active_at", "desc").limit(50);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    for (const d of snap.docs) {
      const p = d.data();
      if (d.id === uid || seen.has(d.id) || blocked.has(d.id) || p.hidden || !p.photo_urls?.length) continue;
      const age = ageFrom(p.dob);
      if (minAge !== null && age < minAge || maxAge !== null && age > maxAge) continue;
      found.push({ id: d.id, p });
    }
    if (snap.docs.length < 50) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  const ranked = found.map((x) => ({ ...x, s: score(me2, x.p) })).sort((a, b) => b.s - a.s).slice(0, 20);
  return { status: 200, body: { results: ranked.map((x) => card(x.id, x.p)), swipes_left: await swipesLeft(uid, user) } };
}
async function swipe({ uid, user, body }) {
  const { swiped_id: target2, action } = body;
  if (!["like", "dislike", "superlike"].includes(action)) throw new HttpError(400, "Action must be like, dislike or superlike.");
  if (typeof target2 !== "string" || !target2 || target2 === uid) throw new HttpError(404, "That person isn't available.");
  const [meP, themP, b1, b2] = await Promise.all([
    db().collection("profiles").doc(uid).get(),
    db().collection("profiles").doc(target2).get(),
    db().collection("blocks").doc(`${uid}_${target2}`).get(),
    db().collection("blocks").doc(`${target2}_${uid}`).get()
  ]);
  if (!meP.exists) throw new HttpError(409, "Finish setting up your profile first.");
  if (!themP.exists || themP.data().hidden || !themP.data().photo_urls?.length || b1.exists || b2.exists) throw new HttpError(404, "That person isn't available.");
  if (user.tier === "free" && action === "superlike") throw new HttpError(403, "Super likes are part of Isoka Premium.");
  const swipeRef = db().collection("swipes").doc(`${uid}_${target2}`);
  const reverseRef = db().collection("swipes").doc(`${target2}_${uid}`);
  const seenRef = db().collection("seen").doc(uid);
  const cRef = counterRef(uid);
  const mRef = db().collection("matches").doc(pairId(uid, target2));
  const result = await db().runTransaction(async (tx) => {
    const [existing, reverse, seenSnap, cSnap] = await Promise.all([tx.get(swipeRef), tx.get(reverseRef), tx.get(seenRef), tx.get(cRef)]);
    if (existing.exists) throw new HttpError(400, "You've already swiped on this person.");
    const c = cSnap.exists ? cSnap.data() : { n: 0, superlikes: 0 };
    if (user.tier === "free" && c.n >= FREE_DAILY_SWIPES) throw new HttpError(429, "You've used your 10 swipes today. Come back tomorrow or upgrade.");
    if (action === "superlike" && user.tier === "premium" && c.superlikes >= PREMIUM_DAILY_SUPERLIKES) throw new HttpError(429, "You've used your 5 super likes today.");
    const now = /* @__PURE__ */ new Date();
    const n = c.n + 1;
    tx.set(swipeRef, { swiper_id: uid, swiped_id: target2, action, swiped_at: now });
    tx.set(cRef, { user_id: uid, day: dayKey(now), n, superlikes: c.superlikes + (action === "superlike" ? 1 : 0) });
    tx.set(seenRef, { ids: [...seenSnap.exists ? seenSnap.data().ids : [], target2] });
    const mutual = action !== "dislike" && reverse.exists && ["like", "superlike"].includes(reverse.data().action);
    if (mutual) {
      const members = [uid, target2].sort();
      tx.set(mRef, {
        member_ids: members,
        created_at: now,
        is_active: true,
        match_score: Math.round(score(meP.data(), themP.data()) * 10) / 10,
        last_message: null,
        last_message_at: null,
        unread: { [members[0]]: 0, [members[1]]: 0 }
      });
      tx.set(notifRef(), notifDoc(target2, "match", `You matched with ${meP.data().display_name}`, { match_id: mRef.id }));
    }
    return { matched: mutual, match_id: mutual ? mRef.id : null, left: user.tier === "free" ? Math.max(0, FREE_DAILY_SWIPES - n) : null };
  });
  return { status: 201, body: { matched: result.matched, match_id: result.match_id, swipes_left: result.left } };
}
async function listMatches({ uid }) {
  const snap = await db().collection("matches").where("member_ids", "array-contains", uid).get();
  const active = snap.docs.filter((d) => d.data().is_active);
  const others = await Promise.all(active.map((d) => db().collection("profiles").doc(d.data().member_ids.find((m) => m !== uid)).get()));
  const results = [];
  active.forEach((d, i) => {
    const m = d.data();
    if (!others[i].exists) return;
    results.push({
      match_id: d.id,
      matched_at: iso(m.created_at),
      profile: card(others[i].id, others[i].data()),
      last_message: m.last_message,
      last_message_at: iso(m.last_message_at),
      unread_count: m.unread?.[uid] || 0,
      _sort: toDate(m.last_message_at || m.created_at).getTime()
    });
  });
  results.sort((a, b) => b._sort - a._sort);
  return { status: 200, body: { results: results.map(({ _sort, ...r }) => r) } };
}
async function unmatch({ uid, params }) {
  const ref = db().collection("matches").doc(params.id);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().is_active || !snap.data().member_ids.includes(uid)) throw new HttpError(404, "Match not found.");
  await ref.update({ is_active: false });
  return { status: 204, body: null };
}

// api/_lib/chat.js
var recent = /* @__PURE__ */ new Map();
function tooFast(uid) {
  const now = Date.now();
  const times = (recent.get(uid) || []).filter((t) => now - t < 1e4);
  if (times.length >= 20) return true;
  recent.set(uid, [...times, now]);
  return false;
}
async function activeMatch(uid, id) {
  const ref = db().collection("matches").doc(id);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().is_active || !snap.data().member_ids.includes(uid)) throw new HttpError(404, "This chat is no longer available.");
  return { ref, data: snap.data() };
}
async function sendMessage({ uid, params, body }) {
  const text = typeof body.content === "string" ? body.content.trim() : "";
  if (!text || text.length > MAX_MESSAGE_LENGTH) throw new HttpError(400, "Messages must be 1 to 1000 characters.");
  if (tooFast(uid)) throw new HttpError(429, "You're sending messages too fast. Slow down.");
  const { ref: mRef } = await activeMatch(uid, params.id);
  const msgRef = mRef.collection("messages").doc(uuid());
  const me2 = await db().collection("profiles").doc(uid).get();
  const saved = await db().runTransaction(async (tx) => {
    const mSnap = await tx.get(mRef);
    const m = mSnap.data();
    if (!m.is_active) throw new HttpError(404, "This chat is no longer available.");
    const other = m.member_ids.find((x) => x !== uid);
    const now = /* @__PURE__ */ new Date();
    tx.set(msgRef, { sender_id: uid, content: text, is_read: false, sent_at: now, read_at: null });
    tx.update(mRef, {
      last_message: text.slice(0, 80),
      last_message_at: now,
      last_sender_id: uid,
      unread: { ...m.unread, [other]: (m.unread?.[other] || 0) + 1 }
    });
    tx.set(notifRef(`msg_${mRef.id}_${other}`), notifDoc(other, "message", `${me2.exists ? me2.data().display_name : "Someone"}: ${text.slice(0, 80)}`, { match_id: mRef.id }));
    return now;
  });
  return { status: 201, body: { id: msgRef.id, sender_id: uid, content: text, sent_at: iso(saved), is_read: false } };
}
async function markRead({ uid, params }) {
  const { ref: mRef, data: m } = await activeMatch(uid, params.id);
  const other = m.member_ids.find((x) => x !== uid);
  const unread = await mRef.collection("messages").where("sender_id", "==", other).where("is_read", "==", false).get();
  const now = /* @__PURE__ */ new Date();
  const batch = db().batch();
  unread.docs.forEach((d) => batch.update(d.ref, { is_read: true, read_at: now }));
  batch.update(mRef, { unread: { ...m.unread, [uid]: 0 }, read_at: { ...m.read_at || {}, [uid]: now } });
  const nRef = notifRef(`msg_${mRef.id}_${uid}`);
  if ((await nRef.get()).exists) batch.update(nRef, { is_read: true });
  await batch.commit();
  return { status: 200, body: { read: unread.size } };
}
async function listMessages({ uid, params, query }) {
  const { ref, data: m } = await activeMatch(uid, params.id);
  const parse = (v) => {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, "That date isn't valid.");
    return d;
  };
  const col = ref.collection("messages");
  let q;
  if (query.after) q = col.where("sent_at", ">", parse(query.after)).orderBy("sent_at", "asc").limit(100);
  else if (query.before) q = col.where("sent_at", "<", parse(query.before)).orderBy("sent_at", "desc").limit(50);
  else q = col.orderBy("sent_at", "desc").limit(50);
  const rows = (await q.get()).docs.map((d) => ({ id: d.id, sender_id: d.data().sender_id, content: d.data().content, sent_at: iso(d.data().sent_at), is_read: d.data().is_read }));
  if (!query.after) rows.reverse();
  const other = m.member_ids.find((x) => x !== uid);
  return { status: 200, body: { results: rows, other_read_at: iso(m.read_at?.[other]) } };
}

// api/_lib/safety.js
async function target(uid, id) {
  if (typeof id !== "string" || !id || id === uid) throw new HttpError(404, "That person isn't available.");
  const snap = await db().collection("users").doc(id).get();
  if (!snap.exists) throw new HttpError(404, "That person isn't available.");
  return id;
}
async function deactivateMatchesBetween(a, b) {
  const snap = await db().collection("matches").where("member_ids", "array-contains", a).get();
  await Promise.all(snap.docs.filter((d) => d.data().member_ids.includes(b)).map((d) => d.ref.update({ is_active: false })));
}
async function blockUser({ uid, body }) {
  const t = await target(uid, body.user_id);
  await db().collection("blocks").doc(`${uid}_${t}`).set({ blocker_id: uid, blocked_id: t, created_at: /* @__PURE__ */ new Date() });
  await deactivateMatchesBetween(uid, t);
  return { status: 201, body: { blocked: true } };
}
async function listBlocks({ uid }) {
  const snap = await db().collection("blocks").where("blocker_id", "==", uid).get();
  const profiles = await Promise.all(snap.docs.map((d) => db().collection("profiles").doc(d.data().blocked_id).get()));
  return { status: 200, body: { results: snap.docs.map((d, i) => ({ user_id: d.data().blocked_id, display_name: profiles[i].exists ? profiles[i].data().display_name : "Unknown" })) } };
}
async function unblockUser({ uid, params }) {
  await db().collection("blocks").doc(`${uid}_${params.id}`).delete();
  return { status: 204, body: null };
}
async function reportUser({ uid, body }) {
  const t = await target(uid, body.user_id);
  if (!REPORT_REASONS.includes(body.reason)) throw new HttpError(400, "Choose a reason for your report.");
  await db().collection("reports").doc(uuid()).set({
    reporter_id: uid,
    reported_id: t,
    reason: body.reason,
    details: String(body.details || "").slice(0, 500),
    status: "open",
    created_at: /* @__PURE__ */ new Date()
  });
  return { status: 201, body: { reported: true } };
}

// api/_lib/payments.js
var BASE = "https://api.paystack.co";
var secret = () => {
  if (!process.env.PAYSTACK_SECRET_KEY) throw new HttpError(500, "PAYSTACK_SECRET_KEY is not set.");
  return process.env.PAYSTACK_SECRET_KEY;
};
async function call(path, options) {
  let res, body;
  try {
    res = await fetch(`${BASE}${path}`, { ...options, headers: { Authorization: `Bearer ${secret()}`, "Content-Type": "application/json" } });
    body = await res.json();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, "Couldn't reach Paystack.");
  }
  if (!res.ok || !body.status) throw new HttpError(502, body.message || "Paystack refused the request.");
  return body.data;
}
var paystack = {
  initializeTransaction: (payload) => call("/transaction/initialize", { method: "POST", body: JSON.stringify(payload) }),
  verifyTransaction: (reference) => call(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" })
};
var publicPlan = (id, p) => ({ id, name: p.name, amount: p.amount, currency: "ZAR", days: p.days, features: p.features });
var listPlans = async () => ({ status: 200, body: { results: Object.entries(PLANS).map(([id, p]) => publicPlan(id, p)) } });
async function billing({ uid, user }) {
  const snap = await db().collection("payments").where("user_id", "==", uid).get();
  const rows = snap.docs.map((d) => d.data()).sort((a, b) => toDate(b.created_at) - toDate(a.created_at)).slice(0, 10);
  return {
    status: 200,
    body: {
      tier: user.tier,
      tier_expires_at: iso(user.tier_expires_at),
      payments: rows.map((p) => ({ plan: p.plan, amount: p.amount, currency: p.currency, status: p.status, created_at: iso(p.created_at) }))
    }
  };
}
async function initialize({ uid, user, body, origin }) {
  const plan = PLANS[body.plan];
  if (!plan) throw new HttpError(400, "Choose Premium or VIP.");
  if (RANK[user.tier] > RANK[body.plan]) throw new HttpError(400, `You already have ${PLANS[user.tier].name}, which includes this.`);
  const reference = `isoka_${uuid().replaceAll("-", "")}`;
  const ref = db().collection("payments").doc(reference);
  await ref.set({ user_id: uid, plan: body.plan, amount: plan.amount, currency: "ZAR", status: "pending", reference, created_at: /* @__PURE__ */ new Date(), paid_at: null, expires_at: null });
  try {
    const data = await paystack.initializeTransaction({
      email: user.email || `${uid}@${paymentEmailDomain()}`,
      // phone-login users have no email; Paystack needs one
      amount: plan.amount,
      currency: "ZAR",
      reference,
      callback_url: `${origin}/payment/callback`,
      metadata: { user_id: uid, plan: body.plan }
    });
    return { status: 201, body: { authorization_url: data.authorization_url, reference } };
  } catch (e) {
    await ref.update({ status: "failed" });
    throw new HttpError(502, `We couldn't start your payment. ${e.message}`);
  }
}
async function fulfil(reference, data) {
  const pRef = db().collection("payments").doc(reference);
  return db().runTransaction(async (tx) => {
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) return null;
    const p = pSnap.data();
    if (p.status === "success") return p;
    if (data.status !== "success") {
      if (["failed", "abandoned", "reversed"].includes(data.status)) tx.update(pRef, { status: "failed" });
      return p;
    }
    if (data.amount !== p.amount || data.currency !== p.currency) {
      console.error(`Payment ${reference} amount mismatch: got ${data.amount} ${data.currency}, expected ${p.amount} ${p.currency}`);
      tx.update(pRef, { status: "failed" });
      return p;
    }
    const uRef = db().collection("users").doc(p.user_id);
    const user = (await tx.get(uRef)).data();
    const now = /* @__PURE__ */ new Date();
    const expires = toDate(user.tier_expires_at);
    const start2 = user.tier === p.plan && expires && expires > now ? expires : now;
    const expiresAt = new Date(start2.getTime() + PLANS[p.plan].days * 864e5);
    tx.update(pRef, { status: "success", paid_at: now, expires_at: expiresAt });
    tx.update(uRef, { tier: p.plan, tier_expires_at: expiresAt });
    return { ...p, status: "success" };
  });
}
async function verify({ uid, body }) {
  const reference = String(body.reference || "");
  const snap = await db().collection("payments").doc(reference).get();
  if (!snap.exists || snap.data().user_id !== uid) throw new HttpError(404, "We couldn't find that payment.");
  if (snap.data().status === "pending") await fulfil(reference, await paystack.verifyTransaction(reference));
  const p = (await db().collection("payments").doc(reference).get()).data();
  const u = (await db().collection("users").doc(uid).get()).data();
  return { status: 200, body: { status: p.status, plan: p.plan, tier: u.tier, tier_expires_at: iso(u.tier_expires_at) } };
}
async function webhook({ headers, body }) {
  if (!headers["x-paystack-signature"]) throw new HttpError(401, "Missing signature.");
  const reference = body?.event === "charge.success" ? body?.data?.reference : null;
  if (typeof reference === "string" && (await db().collection("payments").doc(reference).get()).exists) {
    await fulfil(reference, await paystack.verifyTransaction(reference));
  }
  return { status: 200, body: { ok: true } };
}

// api/_lib/verification.js
var MAX_ATTEMPTS_PER_DAY = 3;
var selfieExists = async (path) => {
  try {
    return (await bucket().file(path).exists())[0];
  } catch {
    return false;
  }
};
var deleteSelfie = async (path) => {
  try {
    await bucket().file(path).delete();
  } catch {
  }
};
async function mine(uid) {
  const snap = await db().collection("verifications").where("user_id", "==", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() })).sort((a, b) => toDate(b.created_at) - toDate(a.created_at));
}
function state(user, all) {
  if (user.is_verified) return { verified: true, status: "approved" };
  const latest = all.find((v) => ["started", "pending"].includes(v.status)) || all[0];
  if (!latest) return { verified: false, status: "none" };
  const out = { verified: false, status: latest.status };
  if (latest.status === "started") Object.assign(out, { challenge: latest.challenge, upload_path: latest.selfie_path });
  if (latest.status === "rejected") out.reject_reason = REJECT_REASONS[latest.reject_reason];
  return out;
}
async function getState({ uid, user }) {
  return { status: 200, body: state(user, await mine(uid)) };
}
async function start({ uid, user, body }) {
  if (user.is_verified) throw new HttpError(400, "You're already verified.");
  if (!(await db().collection("profiles").doc(uid).get()).exists) throw new HttpError(409, "Finish setting up your profile first.");
  if (body.consent !== true) throw new HttpError(400, "Please agree so we can look at your selfie.");
  let all = await mine(uid);
  const open = all.find((v) => ["started", "pending"].includes(v.status));
  if (open?.status === "pending") throw new HttpError(409, "Your selfie is already being reviewed.");
  if (!open) {
    if (all.filter((v) => toDate(v.created_at) >= startOfDay()).length >= MAX_ATTEMPTS_PER_DAY) throw new HttpError(429, "You've tried 3 times today. Try again tomorrow.");
    const id = uuid();
    const now = /* @__PURE__ */ new Date();
    await db().collection("verifications").doc(id).set({
      user_id: uid,
      challenge: POSES[Math.floor(Math.random() * POSES.length)],
      status: "started",
      selfie_path: `users/${uid}/verification/${id}.jpg`,
      reject_reason: "",
      consented_at: now,
      created_at: now,
      submitted_at: null,
      reviewed_at: null,
      reviewed_by: null
    });
    all = await mine(uid);
  }
  return { status: 200, body: state(user, all) };
}
async function submit({ uid, user }) {
  const all = await mine(uid);
  const v = all.find((x) => x.status === "started");
  if (!v) throw new HttpError(404, "Start verification first.");
  if (!await selfieExists(v.selfie_path)) throw new HttpError(400, "We didn't receive your selfie. Take it again.");
  await v.ref.update({ status: "pending", submitted_at: /* @__PURE__ */ new Date() });
  return { status: 200, body: state(user, await mine(uid)) };
}
async function review(id, approved, reason = "", reviewerId = null) {
  const vRef = db().collection("verifications").doc(id);
  const path = await db().runTransaction(async (tx) => {
    const vSnap = await tx.get(vRef);
    if (!vSnap.exists || vSnap.data().status !== "pending") return null;
    const v = vSnap.data();
    const now = /* @__PURE__ */ new Date();
    tx.update(vRef, {
      status: approved ? "approved" : "rejected",
      reject_reason: approved ? "" : REJECT_REASONS[reason] ? reason : "unclear",
      reviewed_at: now,
      reviewed_by: reviewerId,
      selfie_path: ""
    });
    if (approved) {
      tx.update(db().collection("users").doc(v.user_id), { is_verified: true });
      tx.update(db().collection("profiles").doc(v.user_id), { verified: true });
      tx.set(notifRef(), notifDoc(v.user_id, "verify", "You're verified. Your gold badge is now on your profile."));
    } else {
      const why = REJECT_REASONS[reason] || REJECT_REASONS.unclear;
      tx.set(notifRef(), notifDoc(v.user_id, "verify", `We couldn't verify you: ${why.toLowerCase()}. You can try again.`));
    }
    return v.selfie_path || "";
  });
  if (path === null) return false;
  if (path) await deleteSelfie(path);
  return true;
}

// api/_lib/account.js
async function exportData({ uid, user }) {
  const [profile, matches, payments, swipes, blocks, reports] = await Promise.all([
    db().collection("profiles").doc(uid).get(),
    db().collection("matches").where("member_ids", "array-contains", uid).get(),
    db().collection("payments").where("user_id", "==", uid).get(),
    db().collection("swipes").where("swiper_id", "==", uid).get(),
    db().collection("blocks").where("blocker_id", "==", uid).get(),
    db().collection("reports").where("reporter_id", "==", uid).get()
  ]);
  const names = await Promise.all(matches.docs.map((d) => db().collection("profiles").doc(d.data().member_ids.find((m) => m !== uid)).get()));
  const msgs = await Promise.all(matches.docs.map((d) => d.ref.collection("messages").get()));
  const p = profile.exists ? profile.data() : null;
  return {
    status: 200,
    body: {
      account: { id: uid, email: user.email || "", phone_number: user.phone_number || "", tier: user.tier, tier_expires_at: iso(user.tier_expires_at), joined: iso(user.created_at), accepted_terms_at: iso(user.accepted_terms_at), terms_version: user.terms_version || "" },
      profile: p && { display_name: p.display_name, dob: p.dob, gender: p.gender, looking_for: p.looking_for, bio: p.bio, interests: p.interests, province: p.province, city: p.city, lat: p.lat ?? null, lng: p.lng ?? null, photo_urls: p.photo_urls },
      matches: matches.docs.map((d, i) => ({ match_id: d.id, matched_at: iso(d.data().created_at), active: d.data().is_active, with: names[i].exists ? names[i].data().display_name : null })),
      messages: msgs.flatMap((s, i) => s.docs.map((m) => ({ match_id: matches.docs[i].id, from_me: m.data().sender_id === uid, content: m.data().content, sent_at: iso(m.data().sent_at) }))).sort((a, b) => a.sent_at.localeCompare(b.sent_at)),
      swipes_made: swipes.size,
      blocks_made: blocks.size,
      reports_made: reports.size,
      payments: payments.docs.map((d) => ({ plan: d.data().plan, amount_cents: d.data().amount, currency: d.data().currency, status: d.data().status, created_at: iso(d.data().created_at) }))
    }
  };
}
async function deleteWhere(collection, field, uid) {
  const snap = await db().collection(collection).where(field, "==", uid).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}
async function deleteAccount({ uid }) {
  const vers = await db().collection("verifications").where("user_id", "==", uid).get();
  await Promise.all(vers.docs.filter((d) => d.data().selfie_path).map((d) => deleteSelfie(d.data().selfie_path)));
  const matches = await db().collection("matches").where("member_ids", "array-contains", uid).get();
  await Promise.all(matches.docs.map((d) => db().recursiveDelete(d.ref)));
  await Promise.all([
    ["swipes", "swiper_id"],
    ["swipes", "swiped_id"],
    ["blocks", "blocker_id"],
    ["blocks", "blocked_id"],
    ["reports", "reporter_id"],
    ["reports", "reported_id"],
    ["notifications", "user_id"],
    ["payments", "user_id"],
    ["verifications", "user_id"],
    ["swipe_counts", "user_id"]
  ].map(([c, f]) => deleteWhere(c, f, uid)));
  await Promise.all(["seen", "profiles", "users"].map((c) => db().collection(c).doc(uid).delete()));
  try {
    await bucket().deleteFiles({ prefix: `users/${uid}/` });
  } catch {
  }
  try {
    await auth().deleteUser(uid);
  } catch {
  }
  return { status: 204, body: null };
}

// api/_lib/admin.js
var requireAdmin = (ctx) => {
  if (!ctx.isAdmin) throw new HttpError(403, "Admins only.");
};
var name = async (id) => {
  const s = await db().collection("profiles").doc(id).get();
  return s.exists ? s.data().display_name : "Unknown";
};
async function me({ uid, user, isAdmin }) {
  const p = await db().collection("profiles").doc(uid).get();
  return { status: 200, body: { id: uid, tier: user.tier, is_verified: !!user.is_verified, onboarded: p.exists, is_admin: isAdmin, email: user.email || "", phone_number: user.phone_number || "" } };
}
async function pendingVerifications(ctx) {
  requireAdmin(ctx);
  const snap = await db().collection("verifications").where("status", "==", "pending").get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toDate(a.submitted_at) - toDate(b.submitted_at)).slice(0, 20);
  const results = await Promise.all(rows.map(async (v) => {
    const profile = await db().collection("profiles").doc(v.user_id).get();
    let selfie_url = null;
    try {
      [selfie_url] = await bucket().file(v.selfie_path).getSignedUrl({ action: "read", expires: Date.now() + 10 * 60 * 1e3 });
    } catch {
    }
    return { id: v.id, display_name: profile.exists ? profile.data().display_name : "Unknown", challenge: v.challenge, submitted_at: iso(v.submitted_at), selfie_url, photo_urls: profile.exists ? profile.data().photo_urls : [] };
  }));
  return { status: 200, body: { results } };
}
async function reviewVerification(ctx) {
  requireAdmin(ctx);
  const { decision, reason } = ctx.body;
  if (!["approve", "reject"].includes(decision)) throw new HttpError(400, "Decision must be approve or reject.");
  if (decision === "reject" && !REJECT_REASONS[reason]) throw new HttpError(400, "Choose a reason.");
  const done = await review(ctx.params.id, decision === "approve", reason, ctx.uid);
  if (!done) throw new HttpError(409, "That one was already reviewed.");
  return { status: 200, body: { ok: true } };
}
async function openReports(ctx) {
  requireAdmin(ctx);
  const snap = await db().collection("reports").where("status", "==", "open").get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toDate(a.created_at) - toDate(b.created_at)).slice(0, 50);
  const results = await Promise.all(rows.map(async (r) => ({
    id: r.id,
    reason: r.reason,
    details: r.details,
    created_at: iso(r.created_at),
    reported_id: r.reported_id,
    reported_name: await name(r.reported_id),
    reporter_name: await name(r.reporter_id)
  })));
  return { status: 200, body: { results } };
}
async function actOnReport(ctx) {
  requireAdmin(ctx);
  const { action } = ctx.body;
  if (!["dismiss", "ban"].includes(action)) throw new HttpError(400, "Action must be dismiss or ban.");
  const ref = db().collection("reports").doc(ctx.params.id);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError(404, "Report not found.");
  const r = snap.data();
  if (action === "ban") {
    await db().collection("users").doc(r.reported_id).update({ is_banned: true });
    try {
      await db().collection("profiles").doc(r.reported_id).update({ hidden: true });
    } catch {
    }
    const matches = await db().collection("matches").where("member_ids", "array-contains", r.reported_id).get();
    await Promise.all(matches.docs.map((d) => d.ref.update({ is_active: false })));
    try {
      await auth().updateUser(r.reported_id, { disabled: true });
    } catch {
    }
  }
  await ref.update({ status: action === "ban" ? "actioned" : "reviewed" });
  return { status: 200, body: { ok: true } };
}

// api/_lib/cron.js
async function purge({ headers }) {
  if (!process.env.CRON_SECRET || headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) throw new HttpError(401, "Not allowed.");
  const now = Date.now();
  let removed = 0, expired = 0;
  const started = await db().collection("verifications").where("status", "==", "started").get();
  for (const d of started.docs) {
    if (now - toDate(d.data().created_at) < 7 * 864e5) continue;
    if (d.data().selfie_path) await deleteSelfie(d.data().selfie_path);
    await d.ref.delete();
    removed++;
  }
  const pending = await db().collection("verifications").where("status", "==", "pending").get();
  for (const d of pending.docs) {
    if (now - toDate(d.data().submitted_at) < 30 * 864e5) continue;
    if (await review(d.id, false, "expired")) expired++;
  }
  return { status: 200, body: { removed_unfinished: removed, expired_unreviewed: expired } };
}

// api/_lib/router.js
var ROUTES = [
  ["GET", "/", health, { public: true }],
  ["GET", "/health", health, { public: true }],
  ["GET", "/me", me],
  ["GET", "/profiles/me", getProfile],
  ["PUT", "/profiles/me", putProfile],
  ["GET", "/discover", discover],
  ["POST", "/swipes", swipe],
  ["GET", "/matches", listMatches],
  ["DELETE", "/matches/:id", unmatch],
  ["GET", "/matches/:id/messages", listMessages],
  ["POST", "/matches/:id/messages", sendMessage],
  ["POST", "/matches/:id/read", markRead],
  ["GET", "/blocks", listBlocks],
  ["POST", "/blocks", blockUser],
  ["DELETE", "/blocks/:id", unblockUser],
  ["POST", "/reports", reportUser],
  ["GET", "/notifications", listNotifications],
  ["POST", "/notifications/read", markNotificationsRead],
  ["GET", "/payments/plans", listPlans],
  ["GET", "/payments/me", billing],
  ["POST", "/payments/initialize", initialize],
  ["POST", "/payments/verify", verify],
  ["POST", "/payments/webhook", webhook, { public: true }],
  ["GET", "/verification", getState],
  ["POST", "/verification/start", start],
  ["POST", "/verification/submit", submit],
  ["GET", "/account/export", exportData],
  ["DELETE", "/account", deleteAccount],
  ["GET", "/admin/verifications", pendingVerifications],
  ["POST", "/admin/verifications/:id", reviewVerification],
  ["GET", "/admin/reports", openReports],
  ["POST", "/admin/reports/:id", actOnReport],
  ["GET", "/cron/purge", purge, { public: true }]
];
async function health() {
  const raw = process.env.FIREBASE_CREDENTIALS_JSON || process.env.GCP_SERVICE_ACCOUNT;
  let key = "missing", project = null;
  if (raw) {
    try {
      const k = JSON.parse(raw);
      key = k.private_key && k.client_email ? "ok" : "incomplete service account JSON";
      project = k.project_id || null;
    } catch {
      key = "invalid service account JSON";
    }
  }
  const set = (v) => v ? "set" : "missing";
  return {
    status: 200,
    body: {
      ok: true,
      server: "isoka",
      firebase_key: key,
      firebase_project: project,
      storage_bucket: set(process.env.FIREBASE_STORAGE_BUCKET),
      paystack_key: set(process.env.PAYSTACK_SECRET_KEY),
      admin_ids: process.env.ADMIN_UIDS ? "set" : "none yet",
      photos_optional: process.env.ALLOW_NO_PHOTOS === "1" ? "yes (testing mode)" : "no"
    }
  };
}
async function listNotifications({ uid }) {
  let docs;
  try {
    docs = (await db().collection("notifications").where("user_id", "==", uid).orderBy("created_at", "desc").limit(30).get()).docs;
  } catch (e) {
    console.error("Notifications index missing:", e.message);
    docs = (await db().collection("notifications").where("user_id", "==", uid).limit(200).get()).docs.sort((a, b) => toDate(b.data().created_at) - toDate(a.data().created_at)).slice(0, 30);
  }
  const results = docs.map((d) => ({ id: d.id, type: d.data().type, content: d.data().content, data: d.data().data, is_read: d.data().is_read, created_at: iso(d.data().created_at) }));
  return { status: 200, body: { unread_count: results.filter((n) => !n.is_read).length, results } };
}
async function markNotificationsRead({ uid }) {
  const snap = await db().collection("notifications").where("user_id", "==", uid).where("is_read", "==", false).get();
  await Promise.all(snap.docs.map((d) => d.ref.update({ is_read: true })));
  return { status: 200, body: { unread_count: 0 } };
}
function match(pattern, path) {
  const a = pattern.split("/"), b = path.split("/");
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}
async function dispatch({ method, url, headers = {}, body = {}, origin = "" }) {
  try {
    const u = new URL(url, "http://localhost");
    const path = u.pathname.replace(/^\/api/, "").replace(/\/$/, "") || "/";
    for (const [m, pattern, handler2, opts] of ROUTES) {
      if (m !== method) continue;
      const params = match(pattern, path);
      if (!params) continue;
      const ctx = { method, params, headers, body: body && typeof body === "object" ? body : {}, query: Object.fromEntries(u.searchParams), origin };
      if (!opts?.public) Object.assign(ctx, await authenticate({ headers }));
      return await handler2(ctx);
    }
    throw new HttpError(404, "Not found.");
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { detail: e.message, ...e.extra } };
    console.error(e);
    return { status: 500, body: { detail: "Something went wrong on our side. Try again." } };
  }
}

// api/index.js
async function handler(req, res) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const { status, body } = await dispatch({
    method: req.method,
    url: req.url,
    headers: req.headers,
    body: req.body,
    origin: (process.env.FRONTEND_URL || `${proto}://${host}`).replace(/\/$/, "")
  });
  if (status === 204) return res.status(204).end();
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}
export {
  handler as default
};
