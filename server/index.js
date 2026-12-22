require("dotenv").config({ quiet: true });
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const { google } = require("googleapis");

const { Email, Token, Rule, Activity, Settings, getSettings } = require("./lib/db");
const gmail = require("./lib/gmail");
const job = require("./lib/job");
const llm = require("./lib/llm");
const { suggest, normalizePolicy, summarizeQueue } = require("./lib/cleanup");
const { classify } = require("./lib/rules");
const { CATEGORIES, KINDS, IMPORTANCES, DEFAULT_SETTINGS } = require("./lib/constants");

const PORT = Number(process.env.PORT || 3000);
const app = express();

// Security guard: local-only to block DNS rebinding & cross-site requests
const localHostRx = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!localHostRx.test(req.headers.host || "")) {
    return res.status(403).json({ error: "Forbidden host" });
  }
  if (origin && !localHostRx.test(origin.replace(/^https?:\/\//, ""))) {
    return res.status(403).json({ error: "Forbidden origin" });
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(express.json({ limit: "256kb" }));

const isValidId = (id) => mongoose.isValidObjectId(id);
const escapeRx = (s) => String(s).slice(0, 120).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── Health & Diagnostics ─────────────────────────────────────────────────────
app.get("/api/health", async (_req, res) => {
  const settings = await getSettings();
  const token = await Token.findOne().lean();
  res.json({
    ok: true,
    dbConnected: mongoose.connection.readyState === 1,
    gmailConnected: Boolean(token),
    account: token?.email || null,
    env: {
      googleClientId: Boolean(process.env.GOOGLE_CLIENT_ID),
      googleClientSecret: Boolean(process.env.GOOGLE_CLIENT_SECRET),
      encryptionKeyValid: (Buffer.from(process.env.TOKEN_ENCRYPTION_KEY || "", "hex")).length === 32,
      mongoConfigured: Boolean(process.env.MONGODB_URI),
    },
    ai: llm.getProviderInfo(settings.aiProvider),
  });
});

// ── OAuth ────────────────────────────────────────────────────────────────────
app.get("/api/auth/google", (_req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.status(400).send("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first.");
  }
  const state = crypto.randomBytes(24).toString("hex");
  res.cookie("state", state, { httpOnly: true, sameSite: "lax", maxAge: 600000 });
  res.redirect(
    gmail.oauth().generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      state,
      scope: ["email", "https://www.googleapis.com/auth/gmail.modify"],
    })
  );
});

app.get(["/auth/google/callback", "/api/auth/google/callback"], async (req, res) => {
  if (req.query.error) {
    return res.status(400).send(`Google sign-in cancelled: ${String(req.query.error)}`);
  }
  const cookie = req.headers.cookie?.match(/(?:^|; )state=([a-f0-9]+)/)?.[1];
  if (!cookie || cookie !== req.query.state || !req.query.code) {
    return res.status(400).send("Sign-in expired or invalid state; try again from MailPilot.");
  }
  const auth = gmail.oauth();
  const { tokens } = await auth.getToken(String(req.query.code));
  if (!tokens.refresh_token) {
    return res.status(400).send("Google did not return a refresh token. Remove app access in your Google Account and reconnect.");
  }
  auth.setCredentials(tokens);
  const { data } = await google.oauth2({ version: "v2", auth }).userinfo.get();
  await Token.deleteMany({});
  await Token.create({ email: data.email, refresh: gmail.seal(tokens.refresh_token) });
  await Activity.create({ action: "auth", detail: `Connected Gmail account ${data.email}` });
  res.clearCookie("state");
  res.redirect("/");
});

app.post("/api/auth/disconnect", async (_req, res) => {
  await Token.deleteMany({});
  await Activity.create({ action: "auth", detail: "Disconnected Gmail account" });
  res.json({ ok: true });
});

// ── Status & KPIs ────────────────────────────────────────────────────────────
app.get("/api/status", async (_req, res) => {
  const [token, settings, inbox] = await Promise.all([
    Token.findOne().lean(),
    getSettings(),
    Email.find(
      { inInbox: true },
      "category importance kind receivedAt starred keep messageCount hasAttachments needsAi confidence protected unread snoozedUntil source"
    ).lean(),
  ]);

  const categories = {};
  const kinds = {};
  const importances = { High: 0, Medium: 0, Low: 0 };
  let unread = 0;
  let pending = 0;

  for (const m of inbox) {
    categories[m.category || "Notifications"] = (categories[m.category || "Notifications"] || 0) + 1;
    kinds[m.kind || "other"] = (kinds[m.kind || "other"] || 0) + 1;
    if (importances[m.importance] !== undefined) importances[m.importance]++;
    if (m.unread) unread++;
    if (m.needsAi) pending++;
  }

  const queue = summarizeQueue(inbox, Date.now(), settings);

  res.json({
    account: token?.email || null,
    job: job.state,
    total: inbox.length,
    unread,
    pending,
    categories,
    kinds,
    importances,
    cleanup: queue.total,
    queue,
    options: CATEGORIES,
    kindOptions: KINDS,
    importanceOptions: IMPORTANCES,
    ai: llm.getProviderInfo(settings.aiProvider),
  });
});

// ── Sync & Reclassify ────────────────────────────────────────────────────────
app.post("/api/sync", (_req, res) => res.json(job.start()));
app.post("/api/ai/run", (_req, res) => res.json(job.startAiOnly()));
app.post("/api/cancel", (_req, res) => {
  job.state.cancel = true;
  res.json(job.state);
});
app.post("/api/reclassify", async (_req, res) => {
  const updated = await job.reclassifyAll();
  await Activity.create({ action: "reclassify", detail: `Re-evaluated ${updated} inbox thread(s) with latest rules`, count: updated });
  res.json({ updated });
});

// ── Inbox List & Filtering ───────────────────────────────────────────────────
app.get("/api/emails", async (req, res) => {
  const q = { inInbox: true };
  if (req.query.category && CATEGORIES.includes(String(req.query.category))) q.category = String(req.query.category);
  if (req.query.importance && IMPORTANCES.includes(String(req.query.importance))) q.importance = String(req.query.importance);
  if (req.query.kind && KINDS.includes(String(req.query.kind))) q.kind = String(req.query.kind);
  if (req.query.source) q.source = String(req.query.source);
  if (req.query.unread === "true") q.unread = true;
  if (req.query.needsAi === "true") q.needsAi = true;
  if (req.query.protected === "true") q.protected = true;
  if (req.query.hasAttachments === "true") q.hasAttachments = true;
  if (req.query.q) {
    const rx = new RegExp(escapeRx(req.query.q), "i");
    q.$or = [{ subject: rx }, { sender: rx }, { summary: rx }, { snippet: rx }, { brand: rx }];
  }

  const sortMap = {
    newest: { receivedAt: -1 },
    oldest: { receivedAt: 1 },
    confidence_asc: { confidence: 1, receivedAt: -1 },
    sender: { brand: 1, receivedAt: -1 },
  };
  const sort = sortMap[String(req.query.sort)] || sortMap.newest;
  const limit = Math.max(10, Math.min(100, Number(req.query.limit) || 50));
  const page = Math.max(0, Number(req.query.page) || 0);

  const [settings, rows, total] = await Promise.all([
    getSettings(),
    Email.find(q).sort(sort).skip(page * limit).limit(limit).lean(),
    Email.countDocuments(q),
  ]);

  const enriched = rows.map((m) => ({ ...m, suggestion: suggest(m, Date.now(), settings) }));
  res.json(req.query.envelope === "1" ? { items: enriched, total, page, limit } : enriched);
});

app.get("/api/emails/:id", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid email ID" });
  const m = await Email.findById(req.params.id).lean();
  if (!m) return res.status(404).json({ error: "Email not found" });
  const settings = await getSettings();
  res.json({ ...m, suggestion: suggest(m, Date.now(), settings) });
});

app.patch("/api/emails/:id", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid email ID" });
  const { category, importance, kind, keep, snoozeDays } = req.body || {};
  const set = {};

  if (CATEGORIES.includes(category)) {
    Object.assign(set, { category, source: "manual", needsAi: false, confidence: 1, reason: "Corrected by you" });
  }
  if (IMPORTANCES.includes(importance)) {
    Object.assign(set, { importance, source: "manual", needsAi: false });
    if (importance === "High") Object.assign(set, { protected: true, protectionReason: "High importance" });
  }
  if (KINDS.includes(kind)) {
    Object.assign(set, { kind, source: "manual", needsAi: false });
  }
  if (typeof keep === "boolean") {
    set.keep = keep;
    set.reviewStatus = keep ? "kept" : "pending";
    if (keep) {
      set.protected = true;
      set.protectionReason = "Marked Keep by you";
      set.snoozedUntil = null;
    } else {
      set.protected = false;
      set.protectionReason = "";
    }
  }
  if (Number.isFinite(Number(snoozeDays)) && Number(snoozeDays) > 0) {
    set.snoozedUntil = new Date(Date.now() + Number(snoozeDays) * 864e5);
    set.reviewStatus = "snoozed";
  }

  const updated = await Email.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
  if (!updated) return res.status(404).json({ error: "Email not found" });
  if (keep === true) {
    await Activity.create({ action: "keep", detail: updated.subject, emailId: String(updated._id), threadId: updated.threadId });
  } else if (snoozeDays) {
    await Activity.create({ action: "snooze", detail: `Snoozed ${snoozeDays}d: ${updated.subject}`, emailId: String(updated._id), threadId: updated.threadId });
  }
  const settings = await getSettings();
  res.json({ ...updated, suggestion: suggest(updated, Date.now(), settings) });
});

// ── Review & Cleanup Queue ───────────────────────────────────────────────────
app.get("/api/cleanup", async (req, res) => {
  const settings = await getSettings();
  const now = Date.now();
  const bucket = String(req.query.bucket || "all"); // all | safe_trash | needs_review | protected
  const kindFilter = String(req.query.kind || "");

  const all = await Email.find({ inInbox: true }).sort({ receivedAt: 1 }).lean();
  const out = [];

  for (const m of all) {
    if (kindFilter && m.kind !== kindFilter) continue;
    const isProtected = Boolean(m.keep || m.starred || m.importance === "High" || m.protected || ["statement", "tax", "warranty"].includes(m.kind));
    const s = suggest(m, now, settings);

    if (bucket === "protected") {
      if (isProtected) out.push({ ...m, suggestion: null });
      continue;
    }
    if (!s) continue;
    if (bucket === "safe_trash" && s.action !== "trash") continue;
    if (bucket === "needs_review" && s.action === "trash") continue;
    out.push({ ...m, suggestion: s });
  }

  out.sort((a, b) => (b.suggestion?.priorityScore || 0) - (a.suggestion?.priorityScore || 0));
  res.json(out);
});

// ── Dry-run Preview before any Permissioned Action ───────────────────────────
app.post("/api/actions/preview", async (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 200) {
    return res.status(400).json({ error: "Select 1 to 200 emails" });
  }
  const validIds = ids.filter(isValidId);
  const docs = await Email.find({ _id: { $in: validIds } }).lean();
  const byKind = {};
  let protectedCount = 0;
  let attachmentCount = 0;
  let multiMessageCount = 0;
  let oldest = null;
  let newest = null;

  for (const m of docs) {
    byKind[m.kind || "other"] = (byKind[m.kind || "other"] || 0) + 1;
    if (m.protected || m.keep || m.starred || m.importance === "High") protectedCount++;
    if (m.hasAttachments) attachmentCount++;
    if ((m.messageCount || 1) > 1) multiMessageCount++;
    const ts = new Date(m.receivedAt).getTime();
    if (!oldest || ts < oldest) oldest = ts;
    if (!newest || ts > newest) newest = ts;
  }

  res.json({
    action,
    count: docs.length,
    byKind,
    protectedCount,
    attachmentCount,
    multiMessageCount,
    oldestDate: oldest ? new Date(oldest).toISOString() : null,
    newestDate: newest ? new Date(newest).toISOString() : null,
    recoverable: action === "trash" || action === "archive" || action === "label",
    items: docs.slice(0, 15).map((m) => ({ _id: m._id, subject: m.subject, sender: m.sender, kind: m.kind, category: m.category, protected: Boolean(m.protected || m.starred || m.keep) })),
  });
});

// ── Permissioned Gmail Actions (recoverable Trash / Archive / Label Sort) ────
app.post("/api/actions", async (req, res) => {
  const { ids, action, confirmed } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !["trash", "archive", "label"].includes(action)) {
    return res.status(400).json({ error: "Invalid request" });
  }
  if (!confirmed) {
    return res.status(400).json({ error: "Explicit user permission (confirmed: true) is required before modifying Gmail." });
  }

  const settings = await getSettings();
  const prefix = (settings.labelPrefix || "MailPilot").trim();
  const g = await gmail.client();
  const batchId = crypto.randomBytes(6).toString("hex");
  const validIds = ids.filter(isValidId);
  const docs = await Email.find({ _id: { $in: validIds } });

  const result = { batchId, done: 0, skipped: 0, details: [] };

  for (const m of docs) {
    try {
      // Safety gate: never trash protected/kept/starred emails even if passed manually
      if (action === "trash" && (m.keep || m.starred || m.importance === "High" || m.protected || ["statement", "tax", "warranty"].includes(m.kind))) {
        result.skipped++;
        result.details.push({ id: m._id, subject: m.subject, status: "skipped", reason: "Protected record" });
        continue;
      }

      // Live verification against Gmail before mutating!
      const t = await gmail.call(40, () => g.users.threads.get({ userId: "me", id: m.threadId, format: "minimal" }));
      const latest = t.messages?.[t.messages.length - 1];
      const hasNewReply = latest && latest.id !== m.messageId;
      const isNowStarred = (t.messages || []).some((x) => x.labelIds?.includes("STARRED"));

      if (action !== "label" && (hasNewReply || isNowStarred)) {
        result.skipped++;
        result.details.push({ id: m._id, subject: m.subject, status: "skipped", reason: isNowStarred ? "Starred in Gmail" : "New reply arrived" });
        continue;
      }

      if (action === "trash") {
        await gmail.trashThread(g, m.threadId);
        await m.updateOne({ $set: { inInbox: false, lastAction: "trash", lastActionAt: new Date(), reviewStatus: "done" } });
        await Activity.create({ batchId, action: "trash", detail: m.subject, threadId: m.threadId, messageId: m.messageId, emailId: String(m._id), category: m.category, reversible: true });
      } else if (action === "archive") {
        await gmail.archiveThread(g, m.threadId);
        await m.updateOne({ $set: { inInbox: false, lastAction: "archive", lastActionAt: new Date(), reviewStatus: "done" } });
        await Activity.create({ batchId, action: "archive", detail: m.subject, threadId: m.threadId, messageId: m.messageId, emailId: String(m._id), category: m.category, reversible: true });
      } else if (action === "label") {
        const labelName = `${prefix}/${m.category || "Notifications"}`;
        await gmail.applyLabel(g, m.threadId, labelName);
        await m.updateOne({ $addToSet: { appliedLabels: labelName }, $set: { lastAction: "label", lastActionAt: new Date() } });
        await Activity.create({ batchId, action: "label", detail: `${labelName} → ${m.subject}`, threadId: m.threadId, emailId: String(m._id), category: m.category, reversible: false });
      }

      result.done++;
      result.details.push({ id: m._id, subject: m.subject, status: "ok" });
    } catch (e) {
      result.skipped++;
      result.details.push({ id: m._id, subject: m.subject, status: "failed", reason: e.message });
    }
  }

  res.json(result);
});

// ── Undo Trash / Archive from Activity Log ───────────────────────────────────
app.post("/api/activity/:id/undo", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid activity ID" });
  const act = await Activity.findById(req.params.id);
  if (!act) return res.status(404).json({ error: "Activity not found" });
  if (!act.reversible || act.reverted || !act.threadId) {
    return res.status(400).json({ error: "This action cannot be undone" });
  }

  const g = await gmail.client();
  if (act.action === "trash") {
    await gmail.untrashThread(g, act.threadId);
    await gmail.unarchiveThread(g, act.threadId);
  } else if (act.action === "archive") {
    await gmail.unarchiveThread(g, act.threadId);
  }

  if (act.emailId && isValidId(act.emailId)) {
    await Email.findByIdAndUpdate(act.emailId, { $set: { inInbox: true, lastAction: `undo_${act.action}`, lastActionAt: new Date(), reviewStatus: "pending" } });
  }
  act.reverted = true;
  act.status = "reverted";
  await act.save();

  await Activity.create({ action: `undo_${act.action}`, detail: `Restored: ${act.detail}`, threadId: act.threadId, emailId: act.emailId });
  res.json({ ok: true, action: act.action, detail: act.detail });
});

app.get("/api/activity", async (_req, res) => {
  res.json(await Activity.find().sort({ createdAt: -1 }).limit(150).lean());
});

// ── Rules CRUD ───────────────────────────────────────────────────────────────
app.get("/api/rules", async (_req, res) => {
  res.json(await Rule.find().sort({ priority: -1, createdAt: -1 }).lean());
});

app.post("/api/rules", async (req, res) => {
  const {
    label = "",
    senderContains = "",
    domainEquals = "",
    subjectContains = "",
    keywordContains = "",
    excludeContains = "",
    category,
    importance = "",
    kind = "",
    actionOverride = "",
    priority = 10,
    enabled = true,
  } = req.body || {};

  if (!(senderContains || domainEquals || subjectContains || keywordContains)) {
    return res.status(400).json({ error: "Add at least one match condition (sender, domain, subject, or keyword)." });
  }
  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Select a valid category." });
  }

  const created = await Rule.create({
    label: String(label).slice(0, 80),
    senderContains: String(senderContains).trim(),
    domainEquals: String(domainEquals).trim().replace(/^@/, ""),
    subjectContains: String(subjectContains).trim(),
    keywordContains: String(keywordContains).trim(),
    excludeContains: String(excludeContains).trim(),
    category,
    importance: IMPORTANCES.includes(importance) ? importance : "",
    kind: KINDS.includes(kind) ? kind : "",
    actionOverride: ["", "keep", "review", "archive", "trash"].includes(actionOverride) ? actionOverride : "",
    priority: Number.isFinite(Number(priority)) ? Number(priority) : 10,
    enabled: enabled !== false,
  });

  await Activity.create({ action: "rule", detail: `Created rule → ${category}` });
  res.json(created);
});

app.patch("/api/rules/:id", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid rule ID" });
  const allowed = {};
  if (typeof req.body?.enabled === "boolean") allowed.enabled = req.body.enabled;
  if (Number.isFinite(Number(req.body?.priority))) allowed.priority = Number(req.body.priority);
  if (CATEGORIES.includes(req.body?.category)) allowed.category = req.body.category;
  const updated = await Rule.findByIdAndUpdate(req.params.id, { $set: allowed }, { new: true });
  res.json(updated);
});

app.delete("/api/rules/:id", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid rule ID" });
  await Rule.findByIdAndDelete(req.params.id);
  res.json({ ok: true });
});

// ── Settings CRUD ────────────────────────────────────────────────────────────
app.get("/api/settings", async (_req, res) => {
  const s = await getSettings();
  res.json({
    ...s,
    policy: normalizePolicy(s.policy),
    ai: llm.getProviderInfo(s.aiProvider),
  });
});

app.put("/api/settings", async (req, res) => {
  const b = req.body || {};
  const update = {
    policy: normalizePolicy(b.policy),
    trashMinConfidence: Math.max(0.5, Math.min(0.99, Number(b.trashMinConfidence) || DEFAULT_SETTINGS.trashMinConfidence)),
    protectAttachmentsOnTrash: b.protectAttachmentsOnTrash !== false,
    protectMultiMessageOnTrash: b.protectMultiMessageOnTrash !== false,
    protectUnreadOnTrash: Boolean(b.protectUnreadOnTrash),
    autoLabelOnSync: Boolean(b.autoLabelOnSync),
    labelPrefix: String(b.labelPrefix || "MailPilot").trim().slice(0, 30) || "MailPilot",
    aiProvider: ["auto", "ollama", "gemini", "openai", "off"].includes(b.aiProvider) ? b.aiProvider : "auto",
    aiMaxPerSync: Math.max(10, Math.min(1000, Number(b.aiMaxPerSync) || 200)),
  };
  const saved = await Settings.findOneAndUpdate({ key: "global" }, { $set: update }, { new: true, upsert: true }).lean();
  await Activity.create({ action: "settings", detail: `Updated cleanup policy & AI provider (${update.aiProvider})` });
  res.json({ ...saved, ai: llm.getProviderInfo(saved.aiProvider) });
});

// ── Live Email Classifier Tester (zero-risk sandbox) ─────────────────────────
app.post("/api/test-classify", async (req, res) => {
  const { sender = "", subject = "", snippet = "", ageDays = 0, hasAttachments = false, messageCount = 1, starred = false, unread = false } = req.body || {};
  const ctx = await job.context().catch(() => ({ userRules: [], learned: new Map() }));
  const settings = await getSettings().catch(() => DEFAULT_SETTINGS);
  const receivedAt = new Date(Date.now() - Math.max(0, Number(ageDays) || 0) * 864e5);
  const sample = { sender, subject, snippet, labels: [], receivedAt, hasAttachments: Boolean(hasAttachments), messageCount: Math.max(1, Number(messageCount) || 1), starred: Boolean(starred), unread: Boolean(unread) };
  const verdict = classify(sample, ctx);
  const suggestion = suggest({ ...sample, ...verdict }, Date.now(), settings);
  res.json({ verdict, suggestion });
});

// ── Static frontend ──────────────────────────────────────────────────────────
const distDir = path.join(__dirname, "../client/dist");
app.use(express.static(distDir));
app.get("/{*splat}", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(distDir, "index.html"));
});

app.use((e, _req, res, _next) => {
  console.error("[MailPilot Error]", e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : "Request failed" });
});

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("Set MONGODB_URI in .env to your MongoDB connection string");
  process.exit(1);
}

mongoose
  .connect(uri, { serverSelectionTimeoutMS: 10000 })
  .then(() => {
    app.listen(PORT, "127.0.0.1", () => {
      console.log(`MailPilot v2 connected to MongoDB. Open http://127.0.0.1:${PORT}`);
    });
  })
  .catch((e) => {
    console.error(`MongoDB connection failed: ${e.message}\nCheck MONGODB_URI, IP access list, database user, and password.`);
    process.exit(1);
  });
