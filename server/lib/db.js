const { Schema, model } = require("mongoose");
const { DEFAULT_SETTINGS } = require("./constants");

const emailSchema = new Schema(
  {
    threadId: { type: String, unique: true, required: true },
    messageId: { type: String, index: true },
    sender: String,
    from: { type: String, index: true },
    domain: { type: String, index: true },
    brand: String,
    subject: String,
    snippet: String,
    summary: String,
    labels: [String],
    appliedLabels: { type: [String], default: [] },
    receivedAt: { type: Date, index: true },
    messageCount: { type: Number, default: 1 },
    unread: { type: Boolean, default: false },
    starred: { type: Boolean, default: false },
    hasAttachments: { type: Boolean, default: false },
    inInbox: { type: Boolean, default: true, index: true },

    category: { type: String, index: true },
    importance: { type: String, index: true },
    kind: { type: String, index: true },
    confidence: { type: Number, default: 0.5 },
    reason: String,
    signals: { type: [String], default: [] },
    source: { type: String, default: "rule" }, // rule | user-rule | learned | ai | manual
    needsAi: { type: Boolean, default: false, index: true },

    protected: { type: Boolean, default: false },
    protectionReason: { type: String, default: "" },
    extracted: {
      amount: String,
      currency: String,
      orderId: String,
      dueDate: String,
      hasOtpCode: Boolean,
    },

    keep: { type: Boolean, default: false },
    reviewStatus: { type: String, default: "pending" }, // pending | kept | snoozed | done
    snoozedUntil: Date,
    lastAction: String,
    lastActionAt: Date,
    matchedRuleId: String,
    actionOverride: String,
  },
  { timestamps: true }
);

emailSchema.index({ inInbox: 1, receivedAt: -1 });
emailSchema.index({ inInbox: 1, category: 1, importance: 1 });
emailSchema.index({ inInbox: 1, kind: 1, receivedAt: 1 });

const tokenSchema = new Schema(
  {
    email: { type: String, required: true },
    refresh: { type: String, required: true },
  },
  { timestamps: true }
);

const ruleSchema = new Schema(
  {
    label: { type: String, default: "" },
    senderContains: { type: String, default: "" },
    domainEquals: { type: String, default: "" },
    subjectContains: { type: String, default: "" },
    keywordContains: { type: String, default: "" },
    excludeContains: { type: String, default: "" },
    category: { type: String, required: true },
    importance: { type: String, default: "" },
    kind: { type: String, default: "" },
    actionOverride: { type: String, default: "" }, // "" | keep | review | archive | trash
    priority: { type: Number, default: 10 },
    enabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const activitySchema = new Schema(
  {
    batchId: { type: String, index: true },
    action: { type: String, required: true }, // sync | trash | archive | label | untrash | unarchive | rule | settings | keep | snooze
    detail: String,
    threadId: String,
    messageId: String,
    emailId: String,
    category: String,
    count: { type: Number, default: 1 },
    status: { type: String, default: "ok" }, // ok | skipped | failed | reverted
    reversible: { type: Boolean, default: false },
    reverted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const settingsSchema = new Schema(
  {
    key: { type: String, unique: true, default: "global" },
    policy: { type: Schema.Types.Mixed, default: () => ({ ...DEFAULT_SETTINGS.policy }) },
    trashMinConfidence: { type: Number, default: DEFAULT_SETTINGS.trashMinConfidence },
    protectAttachmentsOnTrash: { type: Boolean, default: DEFAULT_SETTINGS.protectAttachmentsOnTrash },
    protectMultiMessageOnTrash: { type: Boolean, default: DEFAULT_SETTINGS.protectMultiMessageOnTrash },
    protectUnreadOnTrash: { type: Boolean, default: DEFAULT_SETTINGS.protectUnreadOnTrash },
    autoLabelOnSync: { type: Boolean, default: DEFAULT_SETTINGS.autoLabelOnSync },
    labelPrefix: { type: String, default: DEFAULT_SETTINGS.labelPrefix },
    aiProvider: { type: String, default: DEFAULT_SETTINGS.aiProvider },
    aiMaxPerSync: { type: Number, default: DEFAULT_SETTINGS.aiMaxPerSync },
  },
  { timestamps: true }
);

const Email = model("Email", emailSchema);
const Token = model("Token", tokenSchema);
const Rule = model("Rule", ruleSchema);
const Activity = model("Activity", activitySchema);
const Settings = model("Settings", settingsSchema);

async function getSettings() {
  let doc = await Settings.findOne({ key: "global" }).lean();
  if (!doc) {
    doc = (await Settings.create(DEFAULT_SETTINGS)).toObject();
  }
  return { ...DEFAULT_SETTINGS, ...doc };
}

module.exports = { Email, Token, Rule, Activity, Settings, getSettings };
