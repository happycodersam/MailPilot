const test = require("node:test");
const assert = require("node:assert/strict");
const { suggest, normalizePolicy, summarizeQueue } = require("./lib/cleanup");

const daysAgo = (d) => new Date(Date.now() - d * 864e5);

const mk = (overrides = {}) => ({
  receivedAt: daysAgo(120),
  messageCount: 1,
  confidence: 0.95,
  hasAttachments: false,
  starred: false,
  keep: false,
  unread: false,
  protected: false,
  needsAi: false,
  ...overrides,
});

test("Old OTP (>1d) is safe_trash, fresh OTP (<1d) is untouched", () => {
  assert.equal(suggest(mk({ kind: "otp", receivedAt: daysAgo(2) })).action, "trash");
  assert.equal(suggest(mk({ kind: "otp", receivedAt: daysAgo(0) })), null);
});

test("Old purchases (>90d) go to review, never direct trash", () => {
  const s = suggest(mk({ kind: "purchase", receivedAt: daysAgo(95) }));
  assert.equal(s.action, "review");
  assert.equal(s.bucket, "needs_review");
  assert.equal(suggest(mk({ kind: "purchase", receivedAt: daysAgo(30) })), null);
});

test("Protected records (statement, tax, warranty, starred, keep, High) NEVER appear in cleanup", () => {
  assert.equal(suggest(mk({ kind: "statement" })), null);
  assert.equal(suggest(mk({ kind: "tax" })), null);
  assert.equal(suggest(mk({ kind: "warranty" })), null);
  assert.equal(suggest(mk({ kind: "otp", starred: true })), null);
  assert.equal(suggest(mk({ kind: "promo", keep: true })), null);
  assert.equal(suggest(mk({ kind: "promo", importance: "High" })), null);
  assert.equal(suggest(mk({ kind: "promo", protected: true })), null);
});

test("Confidence gate & attachment/multi-message guards downgrade trash to review", () => {
  const lowConf = suggest(mk({ kind: "promo", confidence: 0.55 }));
  assert.equal(lowConf.action, "review");
  assert.equal(lowConf.downgraded, true);

  const attached = suggest(mk({ kind: "promo", hasAttachments: true }));
  assert.equal(attached.action, "review");
  assert.equal(attached.downgraded, true);

  const multi = suggest(mk({ kind: "otp", messageCount: 3 }));
  assert.equal(multi.action, "review");
  assert.equal(multi.downgraded, true);

  const pendingAi = suggest(mk({ kind: "promo", needsAi: true }));
  assert.equal(pendingAi.action, "review");
  assert.equal(pendingAi.downgraded, true);
});

test("Snoozed emails are hidden from cleanup until snooze expires", () => {
  assert.equal(suggest(mk({ kind: "promo", snoozedUntil: new Date(Date.now() + 864e5) })), null);
  assert.equal(suggest(mk({ kind: "promo", snoozedUntil: new Date(Date.now() - 864e5) })).action, "trash");
});

test("Custom policy overrides thresholds and can disable a kind", () => {
  const custom = { policy: { otp: { minAgeDays: 7, action: "trash", enabled: true }, promo: { minAgeDays: 30, action: "trash", enabled: false } } };
  assert.equal(suggest(mk({ kind: "otp", receivedAt: daysAgo(3) }), Date.now(), custom), null);
  assert.equal(suggest(mk({ kind: "otp", receivedAt: daysAgo(10) }), Date.now(), custom).action, "trash");
  assert.equal(suggest(mk({ kind: "promo", receivedAt: daysAgo(200) }), Date.now(), custom), null);
});

test("normalizePolicy handles legacy tuple format safely", () => {
  const p = normalizePolicy({ otp: [2, "review", "Old code"] });
  assert.equal(p.otp.minAgeDays, 2);
  assert.equal(p.otp.action, "review");
});

test("summarizeQueue produces accurate counts", () => {
  const summary = summarizeQueue([
    mk({ kind: "otp", receivedAt: daysAgo(3) }),
    mk({ kind: "purchase", receivedAt: daysAgo(120) }),
    mk({ kind: "statement", receivedAt: daysAgo(200) }),
    mk({ kind: "promo", starred: true }),
  ]);
  assert.equal(summary.safeTrash, 1);
  assert.equal(summary.needsReview, 1);
  assert.equal(summary.protected, 2);
  assert.equal(summary.total, 2);
});
