const CATEGORIES = [
  "Personal",
  "Work",
  "Education",
  "Financial",
  "Shopping",
  "Bills and Payments",
  "Travel and Bookings",
  "Social",
  "Promotions",
  "Newsletters",
  "Notifications",
  "Spam or Suspicious",
];

const KINDS = [
  "otp",
  "promo",
  "newsletter",
  "social",
  "purchase",
  "delivery",
  "statement",
  "bill",
  "tax",
  "warranty",
  "booking",
  "security",
  "job",
  "personal",
  "other",
];

const IMPORTANCES = ["High", "Medium", "Low"];
const ACTIONS = ["trash", "archive", "review", "label", "keep"];
const REVIEW_STATUSES = ["pending", "kept", "snoozed", "done"];

// Age thresholds in days and default recommended actions.
// Nothing is ever deleted or moved automatically; every Gmail action requires explicit user permission.
const DEFAULT_POLICY = {
  otp:        { minAgeDays: 1,   action: "trash",  enabled: true,  label: "Expired one-time code" },
  promo:      { minAgeDays: 30,  action: "trash",  enabled: true,  label: "Old promotion or marketing offer" },
  social:     { minAgeDays: 30,  action: "trash",  enabled: true,  label: "Old social network notification" },
  newsletter: { minAgeDays: 30,  action: "review", enabled: true,  label: "Old newsletter or digest" },
  delivery:   { minAgeDays: 45,  action: "review", enabled: true,  label: "Old delivery/shipping update" },
  security:   { minAgeDays: 30,  action: "review", enabled: true,  label: "Old security notice (verify resolved)" },
  purchase:   { minAgeDays: 90,  action: "review", enabled: true,  label: "Old purchase receipt (check warranty/return/tax)" },
  bill:       { minAgeDays: 180, action: "review", enabled: true,  label: "Old bill or invoice (keep if needed for taxes)" },
  booking:    { minAgeDays: 60,  action: "review", enabled: true,  label: "Past booking or travel confirmation" },
};

// Kinds that are strictly protected from automatic trash suggestions.
const PROTECTED_KINDS = new Set(["statement", "tax", "warranty"]);

// Minimum confidence required before recommending "trash" directly;
// anything below this threshold is downgraded to "review" to eliminate mistakes.
const TRASH_MIN_CONFIDENCE = 0.78;

const DEFAULT_SETTINGS = {
  key: "global",
  policy: DEFAULT_POLICY,
  trashMinConfidence: TRASH_MIN_CONFIDENCE,
  protectAttachmentsOnTrash: true,
  protectMultiMessageOnTrash: true,
  protectUnreadOnTrash: false,
  autoLabelOnSync: false,
  labelPrefix: "MailPilot",
  aiProvider: "auto", // auto | ollama | gemini | openai | off
  aiMaxPerSync: 200,
};

module.exports = {
  CATEGORIES,
  KINDS,
  IMPORTANCES,
  ACTIONS,
  REVIEW_STATUSES,
  DEFAULT_POLICY,
  PROTECTED_KINDS,
  TRASH_MIN_CONFIDENCE,
  DEFAULT_SETTINGS,
};
