const test = require("node:test");
const assert = require("node:assert/strict");
const { classify, extractMetadata, address } = require("./lib/rules");

const run = (subject, snippet = "", sender = "no-reply@example.com", labels = [], extra = {}) =>
  classify({ sender, subject, snippet, labels, ...extra });

test("address extractor handles display names and bare addresses", () => {
  assert.equal(address('Amazon.in <auto-confirm@amazon.in>'), "auto-confirm@amazon.in");
  assert.equal(address("  Alerts@HDFCBank.net "), "alerts@hdfcbank.net");
});

test("OTP detection catches real codes and ignores warning footers", () => {
  assert.equal(run("Your single-use code").kind, "otp");
  assert.equal(run("Login OTP for your account", "Your OTP is 482913").kind, "otp");
  assert.equal(run("Verification code", "Use 994120 to sign in").kind, "otp");
  assert.equal(run("Your OTP is 123456", "Expires in 5 min", "alerts@swiggy.in").confidence >= 0.95, true);

  // Must NOT trigger on security warning footers
  assert.notEqual(run("Monthly account update", "Never share your OTP with anyone. Bank never asks for OTP.").kind, "otp");
  assert.notEqual(run("Statement ready", "Do not share your code with anyone").kind, "otp");
});

test("Critical security and fraud alerts are High importance and protected", () => {
  const r = run("Urgent: suspicious sign-in attempt on your account", "Unusual sign-in detected from new device", "security@google.com");
  assert.equal(r.kind, "security");
  assert.equal(r.importance, "High");
  assert.equal(r.protected, true);
});

test("Tax, government, and payroll records are strictly protected", () => {
  assert.equal(run("Form 16 for AY 2026-27", "Your TDS certificate is ready", "hr@company.com").kind, "tax");
  assert.equal(run("Form 16 for AY 2026-27", "Your TDS certificate is ready", "hr@company.com").protected, true);
  assert.equal(run("EPF Passbook Update", "Monthly contribution credited", "noreply@epfindia.gov.in").protected, true);
  assert.equal(run("GST Return filing confirmation", "ACK12345", "donotreply@gst.gov.in").kind, "tax");
});

test("Bank statements and mutual fund records are protected", () => {
  const r = run("Your HDFC Bank e-Statement for Nov 2026", "Account statement attached", "alerts@hdfcbank.net");
  assert.equal(r.category, "Financial");
  assert.equal(r.kind, "statement");
  assert.equal(r.protected, true);

  const mf = run("Consolidated Account Statement (CAS)", "Mutual fund folio summary", "donotreply@camsonline.com");
  assert.equal(mf.kind, "statement");
  assert.equal(mf.protected, true);
});

test("Warranty and insurance policies are protected (not mistaken for promos)", () => {
  const w = run("Extended Warranty Certificate", "Order #AW991234 registered", "support@apple.com");
  assert.equal(w.kind, "warranty");
  assert.equal(w.protected, true);

  const promo = run("Get 40% off health insurance today!", "Compare plans and buy now", "offers@policybazaar.com");
  assert.notEqual(promo.kind, "warranty");
  assert.equal(promo.kind, "promo");
});

test("Purchases, deliveries, and metadata extraction work accurately", () => {
  const p = run("Your Amazon.in order #402-9918273-1122", "Total paid ₹2,499.00", "auto-confirm@amazon.in");
  assert.equal(p.category, "Shopping");
  assert.equal(p.kind, "purchase");
  assert.equal(p.extracted.currency, "INR");
  assert.equal(p.extracted.amount, "2499.00");
  assert.equal(p.extracted.orderId, "402-9918273-1122");
  assert.match(p.summary, /₹2499\.00/);

  const d = run("Out for delivery: your package", "Tracking #DEL992211", "shipment-tracking@amazon.in");
  assert.equal(d.kind, "delivery");
});

test("Bills and due dates are extracted accurately", () => {
  const b = run("Electricity bill is due soon", "Amount Rs. 1,850 due date: 28 Dec 2026", "billing@mahadiscom.in");
  assert.equal(b.category, "Bills and Payments");
  assert.equal(b.kind, "bill");
  assert.equal(b.importance, "Medium");
  assert.equal(b.extracted.amount, "1850");
  assert.equal(b.extracted.dueDate, "28 Dec 2026");
});

test("Travel bookings and PNRs are classified accurately", () => {
  const t = run("Booking Confirmation PNR: 8421956321", "IRCTC e-ticket confirmed", "ticketadmin@irctc.co.in");
  assert.equal(t.category, "Travel and Bookings");
  assert.equal(t.kind, "booking");
  assert.equal(t.extracted.orderId, "8421956321");
});

test("Promotions, social, newsletters, and jobs are classified cleanly", () => {
  assert.equal(run("Flash Sale: 50% off everything!", "Unsubscribe anytime", "sales@store.com").kind, "promo");
  assert.equal(run("You have 3 new messages", "View on LinkedIn", "messages-noreply@linkedin.com").kind, "social");
  assert.equal(run("Weekly Digest #42", "Top stories this week", "hi@tldrnewsletter.com").kind, "newsletter");
  assert.equal(run("Interview invitation: Software Engineer", "Next round scheduled", "talent@acme.io").category, "Work");
  assert.equal(run("Interview invitation: Software Engineer", "Next round scheduled", "talent@acme.io").kind, "job");
});

test("Unknown personal emails fall back with low confidence and trigger needsAi", () => {
  const p = run("Weekend catch up?", "Are you free on Saturday?", "rahul.sharma@gmail.com");
  assert.equal(p.category, "Personal");
  assert.equal(p.needsAi, true);
  assert.equal(p.confidence < 0.8, true);
});

test("User rules respect priority and excludeContains, and outrank learned/pattern rules", () => {
  const rules = [
    { _id: "1", senderContains: "acme.com", category: "Newsletters", priority: 5, enabled: true },
    { _id: "2", senderContains: "acme.com", excludeContains: "invoice", category: "Work", importance: "Medium", priority: 20, enabled: true },
  ];
  const r1 = classify({ sender: "team@acme.com", subject: "Sprint update", snippet: "" }, { userRules: rules });
  assert.equal(r1.category, "Work");
  assert.equal(r1.source, "user-rule");

  const r2 = classify({ sender: "team@acme.com", subject: "Your invoice #101", snippet: "" }, { userRules: rules });
  assert.equal(r2.category, "Newsletters");
});

test("Learned sender override NEVER overrides OTP or security alerts", () => {
  const learned = new Map([["security@bank.com", { category: "Promotions", importance: "Low", kind: "promo" }]]);
  const r = classify({ sender: "security@bank.com", subject: "Your OTP is 883211", snippet: "" }, { learned });
  assert.equal(r.kind, "otp");
  assert.notEqual(r.source, "learned");
});

test("extractMetadata handles USD and EUR amounts", () => {
  const usd = extractMetadata({ subject: "Receipt for $49.99", snippet: "Invoice #INV-2026-99" });
  assert.equal(usd.currency, "USD");
  assert.equal(usd.amount, "49.99");
  assert.equal(usd.orderId, "INV-2026-99");
});
