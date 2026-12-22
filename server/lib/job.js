const { Email, Rule, Activity, getSettings } = require("./db");
const gmail = require("./gmail");
const rules = require("./rules");
const llm = require("./llm");

const state = {
  running: false,
  phase: "idle",
  total: 0,
  fetched: 0,
  classified: 0,
  aiTotal: 0,
  aiDone: 0,
  aiFailed: 0,
  aiProvider: null,
  labeled: 0,
  ruleSeconds: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  cancel: false,
};

const decode = (s = "") =>
  String(s)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

async function pool(items, size, fn) {
  let idx = 0;
  const workers = Math.max(1, Math.min(size, items.length || 1));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (idx < items.length && !state.cancel) {
        const item = items[idx++];
        await fn(item);
      }
    })
  );
}

async function context() {
  const learned = new Map();
  const manualDocs = await Email.find({ source: "manual" }, "from category importance kind").lean();
  for (const m of manualDocs) {
    if (m.from) learned.set(m.from, { category: m.category, importance: m.importance, kind: m.kind });
  }
  const userRules = await Rule.find({ enabled: { $ne: false } }).sort({ priority: -1 }).lean();
  return { userRules, learned };
}

async function reclassifyAll() {
  const ctx = await context();
  const docs = await Email.find({ inInbox: true, source: { $ne: "manual" } }).lean();
  if (!docs.length) return 0;
  const ops = docs.map((m) => {
    const v = rules.classify(m, ctx);
    return {
      updateOne: {
        filter: { _id: m._id },
        update: {
          $set: {
            domain: v.domain,
            brand: v.brand,
            category: v.category,
            importance: v.importance,
            kind: v.kind,
            confidence: v.confidence,
            reason: v.reason,
            signals: v.signals,
            source: v.source,
            needsAi: v.needsAi,
            summary: v.summary,
            extracted: v.extracted,
            protected: v.protected,
            protectionReason: v.protectionReason,
            matchedRuleId: v.matchedRuleId,
            actionOverride: v.actionOverride || "",
          },
        },
      },
    };
  });
  await Email.bulkWrite(ops, { ordered: false });
  return docs.length;
}

async function sync(ctx, settings) {
  const g = await gmail.client();
  const q = process.env.GMAIL_QUERY || "in:inbox";
  state.phase = "listing";

  const threads = new Map(); // newest first, so first hit per thread is latest message
  const listed = await gmail.list(g, q);
  for (const m of listed) {
    const t = threads.get(m.threadId);
    if (t) t.count++;
    else threads.set(m.threadId, { id: m.id, count: 1 });
  }

  const knownDocs = await Email.find({}, "threadId messageId source keep starred").lean();
  const known = new Map(knownDocs.map((e) => [e.threadId, e]));
  const fresh = [...threads].filter(([tid, t]) => known.get(tid)?.messageId !== t.id);

  state.total = fresh.length;
  state.phase = "syncing";

  await pool(fresh, 10, async ([threadId, t]) => {
    const d = await gmail.call(20, () =>
      g.users.messages.get({
        userId: "me",
        id: t.id,
        format: "metadata",
        metadataHeaders: ["From", "Subject", "Date"],
      })
    );
    const h = Object.fromEntries((d.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
    const prev = known.get(threadId);
    const baseEmail = {
      threadId,
      messageId: t.id,
      sender: h.from || "",
      from: rules.address(h.from),
      subject: h.subject || "(no subject)",
      snippet: decode(d.snippet),
      labels: d.labelIds || [],
      receivedAt: new Date(Number(d.internalDate) || Date.now()),
      messageCount: t.count,
      unread: (d.labelIds || []).includes("UNREAD"),
      starred: (d.labelIds || []).includes("STARRED"),
      keep: Boolean(prev?.keep), // FIX: preserve user's Keep flag across re-syncs!
      inInbox: true,
    };
    state.fetched++;

    const t0 = performance.now();
    const verdict = prev?.source === "manual" ? null : rules.classify(baseEmail, ctx);
    state.ruleSeconds += (performance.now() - t0) / 1000;

    const updateSet = verdict
      ? { ...baseEmail, ...verdict }
      : { ...baseEmail };

    await Email.updateOne(
      { threadId },
      { $set: updateSet },
      { upsert: true }
    );

    if (settings.autoLabelOnSync && verdict && !state.cancel) {
      const prefix = (settings.labelPrefix || "MailPilot").trim();
      const labelName = `${prefix}/${verdict.category}`;
      try {
        await gmail.applyLabel(g, threadId, labelName);
        await Email.updateOne({ threadId }, { $addToSet: { appliedLabels: labelName } });
        state.labeled++;
      } catch {
        // label sync is best-effort; never fail classification
      }
    }
    state.classified++;
  });

  if (state.cancel) return;

  // Mark threads no longer matching inbox query as not in inbox
  if (threads.size) {
    await Email.updateMany({ threadId: { $nin: [...threads.keys()] }, inInbox: true }, { $set: { inInbox: false } });
  } else {
    await Email.updateMany({ inInbox: true }, { $set: { inInbox: false } });
  }

  // Refresh dynamic flags ONLY for current inbox threads (fixes bug in original code)
  for (const [field, term] of [
    ["unread", "is:unread"],
    ["starred", "is:starred"],
    ["hasAttachments", "has:attachment"],
  ]) {
    const ids = (await gmail.list(g, `${q} ${term}`)).map((m) => m.threadId);
    await Email.updateMany({ inInbox: true }, { $set: { [field]: false } });
    if (ids.length) {
      await Email.updateMany({ threadId: { $in: ids } }, { $set: { [field]: true } });
    }
  }

  if (threads.size) {
    await Email.bulkWrite(
      [...threads].map(([threadId, t]) => ({
        updateOne: {
          filter: { threadId },
          update: { $set: { messageCount: t.count, inInbox: true } },
        },
      })),
      { ordered: false }
    );
  }
}

async function refine(settings) {
  const info = llm.resolveProvider(settings.aiProvider);
  state.aiProvider = info.provider;
  if (info.provider === "off") return;

  const limit = Math.max(10, Math.min(1000, Number(settings.aiMaxPerSync || 200)));
  const todo = await Email.find({ needsAi: true, inInbox: true, source: { $ne: "manual" } })
    .sort({ receivedAt: -1 })
    .limit(limit)
    .lean();

  state.phase = "model";
  state.aiTotal = todo.length;
  if (!todo.length) return;

  let consecutiveFailures = 0;
  const maxConsecutive = 5;

  await pool(todo, Number(process.env.LLM_CONCURRENCY || 4), async (m) => {
    if (consecutiveFailures >= maxConsecutive) {
      state.aiFailed++;
      return;
    }
    try {
      const r = await llm.classify(m, settings.aiProvider);
      consecutiveFailures = 0;
      const prot = rules.detectProtection(m, r);
      await Email.updateOne(
        { _id: m._id, source: { $ne: "manual" } },
        {
          $set: {
            category: r.category,
            importance: r.importance,
            kind: r.kind,
            confidence: r.confidence,
            summary: r.summary || m.summary,
            reason: r.reason || `Classified by ${r.provider} (${r.model})`,
            source: "ai",
            needsAi: false,
            protected: prot.protected,
            protectionReason: prot.protectionReason,
          },
        }
      );
      state.aiDone++;
    } catch {
      consecutiveFailures++;
      state.aiFailed++;
    }
  });
}

function start() {
  if (state.running) return state;
  Object.assign(state, {
    running: true,
    phase: "listing",
    total: 0,
    fetched: 0,
    classified: 0,
    aiTotal: 0,
    aiDone: 0,
    aiFailed: 0,
    aiProvider: null,
    labeled: 0,
    ruleSeconds: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    cancel: false,
  });

  (async () => {
    try {
      const settings = await getSettings();
      const ctx = await context();
      await sync(ctx, settings);
      if (!state.cancel) await refine(settings);
      await Activity.create({
        action: "sync",
        detail: `${state.classified} classified, ${state.aiDone} AI-refined, ${state.aiFailed} AI failed${state.labeled ? `, ${state.labeled} labeled` : ""}`,
        count: state.classified,
        status: state.cancel ? "skipped" : "ok",
      });
    } catch (e) {
      state.error = e.message;
      await Activity.create({ action: "sync", detail: `Sync failed: ${e.message}`, status: "failed" }).catch(() => {});
    } finally {
      state.running = false;
      state.phase = "idle";
      state.finishedAt = new Date().toISOString();
    }
  })();

  return state;
}

function startAiOnly() {
  if (state.running) return state;
  Object.assign(state, {
    running: true,
    phase: "model",
    total: 0,
    fetched: 0,
    classified: 0,
    aiTotal: 0,
    aiDone: 0,
    aiFailed: 0,
    aiProvider: null,
    labeled: 0,
    ruleSeconds: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    cancel: false,
  });

  (async () => {
    try {
      const settings = await getSettings();
      await refine(settings);
      await Activity.create({
        action: "ai_refine",
        detail: `${state.aiDone} AI-refined, ${state.aiFailed} failed (${state.aiProvider || "off"})`,
        count: state.aiDone,
        status: state.cancel ? "skipped" : "ok",
      });
    } catch (e) {
      state.error = e.message;
      await Activity.create({ action: "ai_refine", detail: `AI run failed: ${e.message}`, status: "failed" }).catch(() => {});
    } finally {
      state.running = false;
      state.phase = "idle";
      state.finishedAt = new Date().toISOString();
    }
  })();

  return state;
}

module.exports = { start, startAiOnly, state, context, reclassifyAll };
