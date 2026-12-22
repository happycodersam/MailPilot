const { DEFAULT_POLICY, PROTECTED_KINDS, TRASH_MIN_CONFIDENCE } = require("./constants");

function normalizePolicy(customPolicy = {}) {
  const out = {};
  for (const [kind, def] of Object.entries(DEFAULT_POLICY)) {
    const c = customPolicy?.[kind];
    if (Array.isArray(c)) {
      out[kind] = { minAgeDays: Number(c[0]) || def.minAgeDays, action: c[1] || def.action, enabled: true, label: c[2] || def.label };
    } else if (c && typeof c === "object") {
      out[kind] = {
        minAgeDays: Number.isFinite(Number(c.minAgeDays)) ? Math.max(0, Math.floor(Number(c.minAgeDays))) : def.minAgeDays,
        action: ["trash", "archive", "review"].includes(c.action) ? c.action : def.action,
        enabled: c.enabled !== undefined ? Boolean(c.enabled) : def.enabled,
        label: def.label,
      };
    } else {
      out[kind] = { ...def };
    }
  }
  return out;
}

/**
 * Evaluates a single email against safety protections and age thresholds.
 * Computed dynamically at read time so emails age accurately after classification.
 * Never performs any mutation on its own.
 */
function suggest(m, now = Date.now(), settings = {}) {
  if (!m || !m.receivedAt) return null;
  if (m.keep || m.starred || m.importance === "High" || m.protected || PROTECTED_KINDS.has(m.kind)) {
    return null;
  }
  if (m.snoozedUntil && new Date(m.snoozedUntil).getTime() > now) {
    return null;
  }

  const policy = normalizePolicy(settings.policy);
  const p = policy[m.kind];
  if (!p || !p.enabled) return null;

  const receivedMs = new Date(m.receivedAt).getTime();
  if (!Number.isFinite(receivedMs)) return null;
  const ageDays = Math.floor((now - receivedMs) / 864e5);
  if (ageDays < p.minAgeDays) return null;

  const minConf = Number.isFinite(Number(settings.trashMinConfidence))
    ? Number(settings.trashMinConfidence)
    : TRASH_MIN_CONFIDENCE;

  const protectAttach = settings.protectAttachmentsOnTrash !== false;
  const protectMulti = settings.protectMultiMessageOnTrash !== false;
  const protectUnread = settings.protectUnreadOnTrash === true;

  const safetyReasons = [];
  if (m.needsAi) safetyReasons.push("still awaiting AI check");
  if ((m.confidence ?? 1) < minConf) safetyReasons.push(`confidence ${Math.round((m.confidence ?? 0) * 100)}% < ${Math.round(minConf * 100)}%`);
  if (protectMulti && (m.messageCount || 1) > 1) safetyReasons.push(`multi-message thread (${m.messageCount})`);
  if (protectAttach && m.hasAttachments) safetyReasons.push("has attachments");
  if (protectUnread && m.unread) safetyReasons.push("unread");

  let action = p.action;
  let downgraded = false;
  if (action === "trash" && safetyReasons.length > 0) {
    action = "review";
    downgraded = true;
  }

  const why = downgraded
    ? `${p.label} — moved to review for safety (${safetyReasons.join(", ")})`
    : p.label;

  const priorityScore =
    (m.kind === "otp" ? 100 : m.kind === "promo" ? 80 : m.kind === "social" ? 75 : m.kind === "security" ? 70 : m.kind === "purchase" ? 60 : 50) +
    Math.min(40, Math.floor(ageDays / 10)) +
    (action === "trash" ? 20 : 0);

  return {
    action,
    originalPolicyAction: p.action,
    why,
    ageDays,
    thresholdDays: p.minAgeDays,
    downgraded,
    safetyReasons,
    bucket: action === "trash" ? "safe_trash" : "needs_review",
    priorityScore,
    confidence: m.confidence ?? 0.5,
  };
}

function summarizeQueue(emails, now = Date.now(), settings = {}) {
  const counts = { total: 0, safeTrash: 0, needsReview: 0, protected: 0, byKind: {}, byCategory: {} };
  for (const m of emails) {
    if (m.keep || m.starred || m.importance === "High" || m.protected || PROTECTED_KINDS.has(m.kind)) {
      counts.protected++;
      continue;
    }
    const s = suggest(m, now, settings);
    if (!s) continue;
    counts.total++;
    if (s.action === "trash") counts.safeTrash++;
    else counts.needsReview++;
    counts.byKind[m.kind || "other"] = (counts.byKind[m.kind || "other"] || 0) + 1;
    counts.byCategory[m.category || "Notifications"] = (counts.byCategory[m.category || "Notifications"] || 0) + 1;
  }
  return counts;
}

module.exports = { suggest, normalizePolicy, summarizeQueue, DEFAULT_POLICY };
