const { CATEGORIES, KINDS, IMPORTANCES, PROTECTED_KINDS } = require("./constants");

const address = (from = "") => (String(from).match(/<([^>]+)>/)?.[1] || String(from)).trim().toLowerCase();

const displayName = (from = "") => {
  const raw = String(from).trim();
  const match = raw.match(/^"?([^"<]+)"?\s*<[^>]+>/);
  if (match && match[1].trim()) return match[1].trim();
  const addr = address(raw);
  const local = addr.split("@")[0] || "";
  const domain = addr.split("@")[1] || "";
  if (domain) {
    const core = domain.replace(/^(mail|noreply|no-reply|alerts?|notifications?|info|updates?|support|orders?|billing|news|sales|offers?|deals|marketing)\./i, "").split(".")[0];
    return core ? core.charAt(0).toUpperCase() + core.slice(1) : local;
  }
  return local || "Unknown sender";
};

const domainOf = (from = "") => (address(from).split("@")[1] || "").toLowerCase();

function extractMetadata(m) {
  const subject = String(m.subject || "");
  const snippet = String(m.snippet || "");
  const text = `${subject} ${snippet}`;

  // Currency & amount (supports INR, USD, EUR, GBP)
  const amtMatch = text.match(/(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  let amount = null;
  let currency = null;
  if (amtMatch) {
    const raw = amtMatch[0].toLowerCase();
    currency = raw.includes("₹") || raw.includes("rs") || raw.includes("inr") ? "INR"
      : raw.includes("$") || raw.includes("usd") ? "USD"
      : raw.includes("€") || raw.includes("eur") ? "EUR" : "GBP";
    amount = amtMatch[1].replace(/,/g, "");
  }

  // Order / Invoice / Booking / PNR / Transaction ID
  const idMatch = text.match(/(?:order(?:\s*id|\s*no\.?|\s*#)?|invoice(?:\s*id|\s*no\.?|\s*#)?|booking\s*(?:id|ref|no\.?)|pnr|ref(?:erence)?(?:\s*id|\s*no\.?)?|ticket\s*(?:id|no\.?)|txn(?:\s*id)?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{4,24})/i);
  const orderId = idMatch ? idMatch[1] : null;

  // Due date hint
  const dueMatch = text.match(/due\s+(?:date|by|on)?\s*[:\-]?\s*(\d{1,2}\s+[A-Za-z]{3,9}(?:\s+\d{2,4})?|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2}(?:,?\s*\d{4})?)/i);
  const dueDate = dueMatch ? dueMatch[1].trim() : null;

  // True OTP code presence (avoids matching years or warning footers)
  const hasOtpCode = /(\botp\b|one[- ]time (?:password|passcode|code)|verification code|login code|passcode|security code)\D{0,25}\b(\d{4,8})\b|\b(\d{4,8})\b\s+is your\s+(?:otp|code|verification|passcode|pin)/i.test(text);

  return {
    amount: amount || undefined,
    currency: currency || undefined,
    orderId: orderId || undefined,
    dueDate: dueDate || undefined,
    hasOtpCode,
  };
}

function buildSummary(m, verdict, meta) {
  const brand = displayName(m.sender);
  const subject = String(m.subject || "(no subject)").trim();
  const amtStr = meta.amount && meta.currency
    ? (meta.currency === "INR" ? `₹${meta.amount}` : `${meta.currency} ${meta.amount}`)
    : null;
  const idStr = meta.orderId ? ` (Ref: ${meta.orderId})` : "";

  switch (verdict.kind) {
    case "otp":
      return `One-time login/verification code from ${brand}. Safe to trash once expired.`;
    case "promo":
      return `Promotional offer from ${brand}: "${truncate(subject, 80)}".`;
    case "social":
      return `Social activity alert from ${brand}: "${truncate(subject, 80)}".`;
    case "newsletter":
      return `Newsletter or digest from ${brand}: "${truncate(subject, 80)}".`;
    case "purchase":
      return `Purchase/payment receipt from ${brand}${amtStr ? ` for ${amtStr}` : ""}${idStr}. Check warranty/returns before removing.`;
    case "delivery":
      return `Delivery/shipping update from ${brand}${idStr}: "${truncate(subject, 70)}".`;
    case "booking":
      return `Travel/event booking from ${brand}${idStr}${amtStr ? ` (${amtStr})` : ""}. Keep until trip/event completes.`;
    case "bill":
      return `Bill or invoice from ${brand}${amtStr ? ` for ${amtStr}` : ""}${meta.dueDate ? `, due ${meta.dueDate}` : ""}${idStr}.`;
    case "tax":
      return `Tax/government/compliance record from ${brand}: "${truncate(subject, 75)}". Protected from trash.`;
    case "warranty":
      return `Warranty or policy record from ${brand}${idStr}: "${truncate(subject, 75)}". Protected from trash.`;
    case "statement":
      return `Financial/account statement from ${brand}${amtStr ? ` (${amtStr})` : ""}. Protected record.`;
    case "security":
      return verdict.importance === "High"
        ? `URGENT security alert from ${brand}: "${truncate(subject, 75)}". Review immediately.`
        : `Security notice from ${brand}: "${truncate(subject, 75)}". Verify before archiving/deleting.`;
    case "job":
      return `Career/application update from ${brand}: "${truncate(subject, 80)}".`;
    default:
      return `${brand}: "${truncate(subject, 95)}".`;
  }
}

function truncate(s, n) {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

const makeResult = (category, kind, reason, importance = "Low", confidence = 0.9, signals = []) => ({
  category,
  kind,
  reason,
  importance,
  confidence,
  signals,
});

function detectProtection(m, verdict) {
  if (m.keep) return { protected: true, protectionReason: "Marked Keep by you" };
  if (m.starred) return { protected: true, protectionReason: "Starred in Gmail" };
  if (verdict.importance === "High") return { protected: true, protectionReason: "High importance" };
  if (PROTECTED_KINDS.has(verdict.kind)) return { protected: true, protectionReason: `Protected record type (${verdict.kind})` };
  if (m.source === "manual" && verdict.category === "Financial") return { protected: true, protectionReason: "Manually classified as Financial" };
  return { protected: false, protectionReason: "" };
}

function byPattern(m) {
  const from = address(m.sender);
  const domain = domainOf(m.sender);
  const subject = String(m.subject || "").toLowerCase();
  const snippet = String(m.snippet || "").toLowerCase();
  const text = `${subject} ${snippet}`;
  const labels = Array.isArray(m.labels) ? m.labels : [];
  const meta = extractMetadata(m);

  // 1. CRITICAL SECURITY / COMPROMISE (highest priority, never miss)
  if (/(account|password|card).{0,30}(compromised|hacked|breached|blocked|frozen|suspended)|unauthori[sz]ed (transaction|access|login|debit|charge)|suspicious (transaction|activity|sign.?in|login|attempt)|unusual sign.?in|fraud alert|dispute (opened|received)/.test(text)) {
    return makeResult("Notifications", "security", "Critical security or fraud warning", "High", 0.96, ["security_critical"]);
  }

  // 2. TAX / GOVERNMENT / LEGAL RECORDS (strictly protected)
  if (/\b(itr|income tax|form ?16|form ?26as|ais\b|tds certificate|tax return|gst return|tax invoice|assessment year|epfo|pf passbook|aadhaar|pan card|passport|visa (approval|granted|application)|court notice|legal notice|salary slip|payslip)\b/.test(text) ||
      /(incometax\.gov\.in|gst\.gov\.in|epfindia\.gov\.in|digilocker\.gov\.in|uidai\.gov\.in|nsdl\.co\.in|parivahan\.gov\.in)/.test(domain)) {
    return makeResult("Financial", "tax", "Tax, government, payroll, or legal record", "Medium", 0.95, ["tax_or_gov_record"]);
  }

  // 3. SPAM / PHISHING (high-confidence scam signals only; never normal OTP/security)
  if (labels.includes("SPAM") ||
      /(you(?:'ve| have) won|claim your (?:prize|reward|lottery)|urgent wire transfer|verify your bank.{0,20}suspend|act now.{0,20}account (?:closed|terminated)|crypto giveaway|double your money|inheritance fund)/.test(text)) {
    return makeResult("Spam or Suspicious", "other", "Strong spam or phishing indicator", "Low", 0.88, ["spam_signal"]);
  }

  // 4. WARRANTY / INSURANCE / POLICY
  if (/\b(warranty (registration|certificate|card|confirmation)|extended warranty|insurance policy|policy (document|schedule|renewal|bond)|vehicle insurance|health insurance|term plan)\b/.test(text) &&
      !/(% off|flash sale|limited time|buy now|get quote|compare plans)/.test(text)) {
    return makeResult("Financial", "warranty", "Warranty or insurance policy document", "Medium", 0.91, ["warranty_or_policy"]);
  }

  // 5. OTP / ONE-TIME LOGIN CODES (false-positive guarded against warning footers!)
  const footerWarningOnly = /never share your (?:otp|pin|password|code)|do not share (?:this |your )?(?:otp|code|password)|bank never asks for (?:otp|pin)/.test(snippet) && !meta.hasOtpCode;
  const otpInSubject = /\botp\b|one[- ]time (?:password|passcode|code)|single[- ]use (?:code|passcode)|verification code|login (?:code|link)|sign[- ]?in (?:code|link)|2fa code|mfa code|auth(?:entication)? code|passcode/.test(subject);
  const otpInBody = meta.hasOtpCode && !footerWarningOnly;
  if ((otpInSubject && !/statement|invoice|order #|receipt/.test(subject)) || otpInBody) {
    return makeResult(
      "Notifications",
      "otp",
      "One-time code or sign-in link",
      "Low",
      otpInSubject && meta.hasOtpCode ? 0.98 : otpInSubject ? 0.93 : 0.88,
      [otpInSubject ? "otp_subject" : "otp_code_nearby"]
    );
  }

  // 6. STANDARD ACCOUNT SECURITY NOTICES (password reset, new login, email verify)
  if (/security alert|new (?:login|sign.?in)|login alert|verify your .*email|confirm your email|password reset|reset your password|two[- ]step verification|recovery email|app password/.test(subject)) {
    return makeResult("Notifications", "security", "Account security notice", "Medium", 0.92, ["security_notice"]);
  }

  // 7. BANK / INVESTMENT / MUTUAL FUND / UPI STATEMENTS (strictly protected)
  const isFinancialDomain = /(bank|sbi|hdfc|icici|axis|kotak|yesbank|indusind|bob|pnb|canara|unionbank|idfc|camsonline|kfintech|mfcentral|njindia|njmutual|mutual|fund|\bmf\b|zerodha|groww|upstox|angelone|kuvera|coin|cdsl|nsdl|amex|citi|hsbc|stripe|razorpay|paytm|phonepe|bharatpe|cred\.club)/.test(domain);
  const isStatementText = /(account statement|e-?statement|monthly statement|consolidated account|cas statement|contract note|portfolio|folio|\bsip\b|fixed deposit|\bfd\b advice|recurring deposit|mutual fund|demat|dividend|transaction (?:confirmation|alert)|\bdebited\b|\bcredited\b|cbssbi alert|upi.{0,15}(?:paid|received|debited|credited))/.test(text);
  if (isStatementText && (isFinancialDomain || /(e-?statement|account statement|contract note|consolidated account|cas statement|folio)/.test(subject))) {
    return makeResult("Financial", "statement", "Bank, UPI, or investment record", "Low", 0.95, ["financial_statement", isFinancialDomain ? "financial_domain" : "statement_subject"]);
  }

  // 8. BILLS, INVOICES, DUES, SUBSCRIPTION RENEWALS
  if (/(gst )?invoice|electricity bill|water bill|gas bill|broadband bill|mobile bill|postpaid bill|credit card bill|bill (?:is )?(?:due|generated|available)|payment (?:due|reminder)|minimum amount due|subscription .{0,20}renew|auto[- ]?(?:pay|debit|renew)|emi (?:due|reminder|alert)|rent receipt/.test(subject)) {
    const isDue = /(due|reminder|overdue|expir|tomorrow|today)/.test(subject);
    return makeResult("Bills and Payments", "bill", isDue ? "Bill due or payment reminder" : "Invoice, bill, or renewal", isDue ? "Medium" : "Low", 0.92, ["bill_or_invoice", isDue ? "due_urgency" : "invoice_record"]);
  }

  // 9. TRAVEL & BOOKINGS (flights, trains, buses, hotels, movies, events)
  if (/booking (?:id|confirmation|confirmed|reminder)|ticket (?:confirmation|confirmed|booked)|\bpnr\b|e-?ticket|flight .{0,25}(?:check.?in|open|confirm|delay|cancel)|itinerary|boarding pass|hotel reservation|irctc|check-in reminder|movie ticket|seat confirmed/.test(subject) ||
      (/(irctc|makemytrip|goibibo|cleartrip|yatra|indigo|airindia|akasa|spicejet|vistara|booking\.com|agoda|airbnb|oyo|redbus|bookmyshow|uber|olacabs)/.test(domain) && /(booking|ticket|trip|ride|receipt|confirm|pnr|itinerary)/.test(text))) {
    return makeResult("Travel and Bookings", "booking", "Booking, ticket, or itinerary", "Medium", 0.92, ["travel_booking"]);
  }

  // 10. DELIVERY / SHIPPING STATUS UPDATES (distinct from purchase receipts!)
  if (/(out for delivery|has been delivered|delivered today|package delivered|shipment .{0,25}(?:dispatched|shipped|picked up|in transit|arriving|delayed)|tracking number|track your (?:package|order)|arriving (?:today|tomorrow))/.test(subject)) {
    return makeResult("Shopping", "delivery", "Shipping or delivery update", "Low", 0.9, ["delivery_status"]);
  }

  // 11. PURCHASES, ORDERS, PAYMENTS, REFUNDS
  const isShoppingDomain = /(amazon|flipkart|myntra|ajio|nykaa|meesho|swiggy|zomato|bigbasket|blinkit|zepto|apple|googleplay|play\.google|steam|steampowered|shopify|etsy|ebay|walmart|target|reliance|croma|tatacliq|decathlon|ikea)/.test(domain);
  if (/\b(order|purchase)\b.{0,40}(#|no\.?|id|confirm|placed|processed|receipt|summary|thank you)|your .{0,25}order|payment (?:successful|confirmed|received)|order confirmation|receipt for your|refund (?:approved|processed|initiated|credited)|return (?:approved|confirmed|picked up)/.test(subject) ||
      (isShoppingDomain && /(order|receipt|refund|thank you for shopping|payment|purchased)/.test(text) && !/(% off|sale|deal|offer|wishlist|back in stock|recommended)/.test(subject))) {
    return makeResult("Shopping", "purchase", "Order, purchase, or refund receipt", "Low", 0.91, ["purchase_receipt", ...(isShoppingDomain ? ["shopping_domain"] : [])]);
  }

  // 12. SOCIAL NETWORKS
  if (/(linkedin|pinterest|snapchat|facebookmail|facebook\.com|instagram|discord|twitter\.com|x\.com|redditmail|reddit\.com|quora|threads\.net|tiktok|youtube|mastodon|slack\.com)/.test(domain) &&
      !/(invoice|receipt|payment|order|security alert|password reset|verification code|otp)/.test(subject)) {
    return makeResult("Social", "social", "Social network notification", "Low", 0.9, ["social_domain"]);
  }

  // 13. PROMOTIONS / MARKETING
  const hasUnsubAndPromo = /(unsubscribe|opt out)/.test(snippet) && /(save|off|sale|deal|offer|shop|buy|discount|exclusive|hurry|limited)/.test(text);
  if (labels.includes("CATEGORY_PROMOTIONS") ||
      /\b\d{1,2}%\s*off\b|flat\s*(?:₹|rs\.?|\$)?\s*\d+|flash sale|mega sale|festive sale|clearance|limited (?:stock|time offer|period)|special offers?|exclusive deal|coupon|promo code|cashback offer|\bnfo\b|bond offerings|grab now|don't miss out|last chance/.test(text) ||
      /^(sales|offers?|deals?|marketing|promo|promotions|campaigns?)\./.test(domain) ||
      hasUnsubAndPromo) {
    return makeResult("Promotions", "promo", "Marketing or promotional offer", "Low", labels.includes("CATEGORY_PROMOTIONS") ? 0.93 : 0.87, [
      ...(labels.includes("CATEGORY_PROMOTIONS") ? ["gmail_promotions_label"] : []),
      "promo_pattern",
    ]);
  }

  // 14. NEWSLETTERS / DIGESTS
  if (/(newsletter|technews|factsheet|weekly digest|monthly digest|daily digest|daily brief|morning brief|roundup|substack|beehiiv|medium\.com|tldrnewsletter|morningbrew|theken)/.test(`${from} ${subject}`) ||
      labels.includes("CATEGORY_UPDATES") && /(digest|edition|issue #|vol\.)/.test(subject)) {
    return makeResult("Newsletters", "newsletter", "Newsletter or recurring digest", "Low", 0.88, ["newsletter_pattern"]);
  }

  // 15. WORK / EDUCATION / JOBS
  if (/(test invitation|test result|online assessment|coding challenge|your application|application (?:acknowledg|submitted|received|update)|interview (?:invite|invitation|scheduled|confirmation|round)|offer letter|internship|shortlisted|recruitment|recruiter|hiring)/.test(subject)) {
    const isEdu = /(testgrad|edu|exam|unstop|hackerrank|leetcode|codility|nptel)/.test(domain);
    return makeResult(isEdu ? "Education" : "Work", "job", "Application, test, or interview update", "Medium", 0.86, ["career_or_exam"]);
  }

  if (/(^|\.)(edu|ac)(\.|$)|edx\.org|coursera|udemy|nptel|spoken-tutorial|geeksforgeeks|isquareit|khanacademy|classroom\.google|canvas|blackboard/.test(domain)) {
    return makeResult("Education", "other", "Education platform or institution", "Low", 0.84, ["edu_domain"]);
  }

  // 16. DEVELOPER / CLOUD SERVICES
  if (/(github\.com|gitlab\.com|render\.com|vercel\.com|netlify\.com|docker\.com|amazonaws\.com|cloud\.google|azure\.com|mongodb\.com|heroku\.com|lovable|supabase|sentry\.io|cloudflare)/.test(domain)) {
    const isAlert = /(fail|failed|error|alert|down|quota|exceeded|limit|suspend|billing|action required)/.test(subject);
    return makeResult("Notifications", isAlert ? "security" : "other", isAlert ? "Developer service alert" : "Developer service notice", isAlert ? "Medium" : "Low", 0.85, ["dev_service"]);
  }

  // 17. LOW-CONFIDENCE FALLBACK (will be re-checked by AI if available, and NEVER auto-trashed)
  const isPersonalDomain = /(gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|live\.com|yahoo\.|icloud\.com|proton\.me|protonmail\.com)/.test(domain);
  return makeResult(
    isPersonalDomain ? "Personal" : "Notifications",
    isPersonalDomain ? "personal" : "other",
    "Provisional rule match — awaiting AI review",
    "Low",
    0.42,
    [isPersonalDomain ? "personal_domain_fallback" : "generic_fallback"]
  );
}

function matchUserRule(m, userRules = []) {
  const from = address(m.sender);
  const domain = domainOf(m.sender);
  const subject = String(m.subject || "").toLowerCase();
  const text = `${subject} ${String(m.snippet || "").toLowerCase()}`;

  const sorted = [...userRules]
    .filter((u) => u && u.enabled !== false)
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));

  for (const r of sorted) {
    const hasCond = Boolean(r.senderContains || r.domainEquals || r.subjectContains || r.keywordContains);
    if (!hasCond) continue;
    if (r.senderContains && !from.includes(String(r.senderContains).toLowerCase())) continue;
    if (r.domainEquals && domain !== String(r.domainEquals).toLowerCase().replace(/^@/, "")) continue;
    if (r.subjectContains && !subject.includes(String(r.subjectContains).toLowerCase())) continue;
    if (r.keywordContains && !text.includes(String(r.keywordContains).toLowerCase())) continue;
    if (r.excludeContains && text.includes(String(r.excludeContains).toLowerCase())) continue;
    return r;
  }
  return null;
}

/**
 * Priority:
 * 1. Explicit enabled User Rule (sorted by priority desc)
 * 2. Pattern classifier for critical types (otp, security, tax, statement, warranty)
 * 3. Learned manual sender correction (never overrides otp/security/tax/statement/warranty)
 * 4. Pattern classifier default
 */
function classify(m, { userRules = [], learned = new Map() } = {}) {
  const from = address(m.sender);
  const domain = domainOf(m.sender);
  const brand = displayName(m.sender);
  const meta = extractMetadata(m);
  const base = byPattern(m);

  let verdict = { ...base, source: "rule", matchedRuleId: null };

  const matchedRule = matchUserRule(m, userRules);
  if (matchedRule) {
    verdict = {
      ...base,
      category: CATEGORIES.includes(matchedRule.category) ? matchedRule.category : base.category,
      importance: IMPORTANCES.includes(matchedRule.importance) ? matchedRule.importance : base.importance,
      kind: KINDS.includes(matchedRule.kind) ? matchedRule.kind : base.kind,
      confidence: 1,
      reason: matchedRule.label ? `Your rule: ${matchedRule.label}` : "Matched your saved rule",
      source: "user-rule",
      signals: ["user_rule", ...base.signals],
      matchedRuleId: matchedRule._id ? String(matchedRule._id) : null,
      actionOverride: matchedRule.actionOverride || "",
    };
  } else {
    const learnedMatch = learned instanceof Map ? learned.get(from) : null;
    const isCriticalKind = ["otp", "security", "tax", "statement", "warranty"].includes(base.kind);
    if (learnedMatch && !isCriticalKind) {
      verdict = {
        ...base,
        category: CATEGORIES.includes(learnedMatch.category) ? learnedMatch.category : base.category,
        importance: IMPORTANCES.includes(learnedMatch.importance) ? learnedMatch.importance : base.importance,
        kind: KINDS.includes(learnedMatch.kind) ? learnedMatch.kind : base.kind,
        confidence: 0.99,
        reason: "Matches your previous correction for this sender",
        source: "learned",
        signals: ["learned_sender", ...base.signals],
      };
    }
  }

  const protection = detectProtection(m, verdict);
  const summary = buildSummary(m, verdict, meta);

  return {
    ...verdict,
    domain,
    brand,
    extracted: meta,
    summary,
    protected: protection.protected,
    protectionReason: protection.protectionReason,
    needsAi: verdict.confidence < 0.8 && verdict.source === "rule",
  };
}

module.exports = {
  classify,
  address,
  displayName,
  domainOf,
  extractMetadata,
  buildSummary,
  detectProtection,
  matchUserRule,
  CATEGORIES,
  KINDS,
  IMPORTANCES,
};
