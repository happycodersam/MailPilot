const crypto = require("crypto");
const { google } = require("googleapis");
const { Token } = require("./db");

function getEncryptionKey() {
  const hex = process.env.TOKEN_ENCRYPTION_KEY || "";
  const k = Buffer.from(hex, "hex");
  if (k.length !== 32) {
    throw Object.assign(new Error("TOKEN_ENCRYPTION_KEY must be 64 hex characters"), { status: 500 });
  }
  return k;
}

const b64 = (b) => b.toString("base64");

function seal(plainText) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  return [b64(iv), b64(cipher.getAuthTag()), b64(encrypted)].join(".");
}

function open(sealedText) {
  const parts = String(sealedText || "").split(".");
  if (parts.length !== 3) throw new Error("Corrupted token payload");
  const [iv, tag, data] = parts.map((x) => Buffer.from(x, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

function oauth() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

async function client() {
  const t = await Token.findOne();
  if (!t) throw Object.assign(new Error("Connect Gmail first"), { status: 409 });
  const auth = oauth();
  auth.setCredentials({ refresh_token: open(t.refresh) });
  return google.gmail({ version: "v1", auth });
}

// Quota-aware token bucket pacing for Gmail API
let nextAllowedAt = 0;
async function call(units, fn) {
  const rate = Math.max(600, Number(process.env.GMAIL_UNITS_PER_MINUTE || 5800));
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const at = Math.max(now, nextAllowedAt);
    nextAllowedAt = at + (units * 60000) / rate;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
    try {
      return (await fn()).data;
    } catch (e) {
      const status = e.response?.status;
      const isRetryable = status === 429 || status >= 500 || (status === 403 && /rate|quota|userRateLimitExceeded/i.test(e.message));
      if (attempt >= 5 || !isRetryable) throw e;
      const jitter = Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt + jitter));
    }
  }
}

async function list(g, q, maxItems = 25000) {
  const all = [];
  let pageToken;
  do {
    const d = await call(5, () =>
      g.users.messages.list({ userId: "me", q, maxResults: 500, pageToken })
    );
    all.push(...(d.messages || []));
    pageToken = d.nextPageToken;
  } while (pageToken && all.length < maxItems);
  return all;
}

// Gmail label cache for sorting ("MailPilot/Shopping", etc.)
const labelCache = new Map();

async function ensureLabel(g, name) {
  if (labelCache.has(name)) return labelCache.get(name);
  const existing = await call(10, () => g.users.labels.list({ userId: "me" }));
  for (const l of existing.labels || []) {
    labelCache.set(l.name, l.id);
  }
  if (labelCache.has(name)) return labelCache.get(name);
  const created = await call(10, () =>
    g.users.labels.create({
      userId: "me",
      requestBody: {
        name,
        labelListVisibility: "labelShow",
        messageListVisibility: "show",
      },
    })
  );
  labelCache.set(name, created.id);
  return created.id;
}

async function applyLabel(g, threadId, labelName) {
  const labelId = await ensureLabel(g, labelName);
  await call(10, () =>
    g.users.threads.modify({
      userId: "me",
      id: threadId,
      requestBody: { addLabelIds: [labelId] },
    })
  );
  return labelId;
}

async function trashThread(g, threadId) {
  return call(10, () => g.users.threads.trash({ userId: "me", id: threadId }));
}

async function untrashThread(g, threadId) {
  return call(10, () => g.users.threads.untrash({ userId: "me", id: threadId }));
}

async function archiveThread(g, threadId) {
  return call(10, () =>
    g.users.threads.modify({
      userId: "me",
      id: threadId,
      requestBody: { removeLabelIds: ["INBOX"] },
    })
  );
}

async function unarchiveThread(g, threadId) {
  return call(10, () =>
    g.users.threads.modify({
      userId: "me",
      id: threadId,
      requestBody: { addLabelIds: ["INBOX"] },
    })
  );
}

module.exports = {
  seal,
  open,
  oauth,
  client,
  call,
  list,
  ensureLabel,
  applyLabel,
  trashThread,
  untrashThread,
  archiveThread,
  unarchiveThread,
};
