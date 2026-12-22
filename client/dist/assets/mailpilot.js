// MailPilot v2 — Zero-build production UI (runs directly via `npm start`)
// All user/email strings are strictly HTML-escaped to prevent XSS.

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—");
const fmtDateTime = (d) => (d ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

const state = {
  view: "review",
  reviewBucket: "safe_trash",
  reviewKind: "",
  inboxFilter: { q: "", category: "", importance: "", kind: "", sort: "newest", unread: false, protected: false, page: 0 },
  status: null,
  health: null,
  rows: [],
  picked: new Set(),
  rules: [],
  activity: [],
  settings: null,
  pollTimer: null,
};

async function api(url, method = "GET", body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(`/api${url}`, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

function toast(msg, kind = "info") {
  const wrap = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function gmailUrl(threadId) {
  const authuser = state.status?.account ? `?authuser=${encodeURIComponent(state.status.account)}` : "";
  return `https://mail.google.com/mail/u/${authuser}#all/${encodeURIComponent(threadId)}`;
}

// ── Theme ────────────────────────────────────────────────────────────────────
const savedTheme = localStorage.getItem("mp-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
document.getElementById("theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme;
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("mp-theme", next);
});

// ── Modal & Drawer helpers ───────────────────────────────────────────────────
let modalConfirmHandler = null;
function openModal(title, html, confirmLabel, onConfirm, confirmClass = "primary") {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").innerHTML = html;
  const btn = document.getElementById("modal-confirm");
  btn.textContent = confirmLabel || "Confirm";
  btn.className = `btn ${confirmClass}`;
  modalConfirmHandler = onConfirm;
  document.getElementById("modal-backdrop").classList.remove("hidden");
  document.getElementById("modal").classList.remove("hidden");
}
function closeModal() {
  modalConfirmHandler = null;
  document.getElementById("modal-backdrop").classList.add("hidden");
  document.getElementById("modal").classList.add("hidden");
}
document.getElementById("modal-close").onclick = closeModal;
document.getElementById("modal-cancel").onclick = closeModal;
document.getElementById("modal-backdrop").onclick = closeModal;
document.getElementById("modal-confirm").onclick = async () => {
  const fn = modalConfirmHandler;
  if (!fn) return closeModal();
  const btn = document.getElementById("modal-confirm");
  btn.disabled = true;
  try { await fn(); closeModal(); }
  catch (e) { toast(e.message, "danger"); }
  finally { btn.disabled = false; }
};

function closeDrawer() {
  document.getElementById("drawer-backdrop").classList.add("hidden");
  document.getElementById("drawer").classList.add("hidden");
}
document.getElementById("drawer-close").onclick = closeDrawer;
document.getElementById("drawer-backdrop").onclick = closeDrawer;

async function openEmailDrawer(id) {
  try {
    const m = await api(`/emails/${id}`);
    const body = document.getElementById("drawer-body");
    const catOpts = (state.status?.options || []).map((c) => `<option value="${esc(c)}" ${m.category === c ? "selected" : ""}>${esc(c)}</option>`).join("");
    const impOpts = ["High", "Medium", "Low"].map((i) => `<option value="${esc(i)}" ${m.importance === i ? "selected" : ""}>${esc(i)}</option>`).join("");
    const ex = m.extracted || {};
    body.innerHTML = `
      <div>
        <div class="email-top">
          <span class="badge primary">${esc(m.category)}</span>
          <span class="badge">${esc(m.kind)}</span>
          <span class="badge ${m.importance === "High" ? "danger" : m.importance === "Medium" ? "warn" : ""}">${esc(m.importance)}</span>
          <span class="badge">${Math.round((m.confidence ?? 0.5) * 100)}% conf</span>
          ${m.protected ? `<span class="badge ok">Protected</span>` : ""}
        </div>
        <h3 style="margin:8px 0 4px">${esc(m.subject)}</h3>
        <div class="email-meta">${esc(m.sender)} · ${fmtDateTime(m.receivedAt)}</div>
      </div>

      <div class="kv">
        <div class="kv-k">Executive Summary</div>
        <div class="kv-v" style="font-weight:500">${esc(m.summary || m.snippet || "No summary available.")}</div>
      </div>

      ${m.snippet ? `<div class="kv"><div class="kv-k">Gmail Snippet</div><div class="kv-v" style="font-weight:400;font-size:12px">${esc(m.snippet)}</div></div>` : ""}

      <div class="kv-grid">
        <div class="kv"><div class="kv-k">Reason</div><div class="kv-v">${esc(m.reason || "—")}</div></div>
        <div class="kv"><div class="kv-k">Source</div><div class="kv-v">${esc(m.source || "rule")}</div></div>
        <div class="kv"><div class="kv-k">Extracted Amount</div><div class="kv-v">${ex.amount ? esc(`${ex.currency || ""} ${ex.amount}`) : "—"}</div></div>
        <div class="kv"><div class="kv-k">Order / Ref / PNR</div><div class="kv-v">${esc(ex.orderId || "—")}</div></div>
        <div class="kv"><div class="kv-k">Due Date</div><div class="kv-v">${esc(ex.dueDate || "—")}</div></div>
        <div class="kv"><div class="kv-k">Thread / Files</div><div class="kv-v">${m.messageCount || 1} msg · ${m.hasAttachments ? "Has attachment" : "No attachments"}</div></div>
      </div>

      ${(m.signals || []).length ? `<div><div class="kv-k" style="margin-bottom:4px">Matched Signals</div><div style="display:flex;gap:6px;flex-wrap:wrap">${m.signals.map((s) => `<span class="badge">${esc(s)}</span>`).join("")}</div></div>` : ""}

      ${m.protected ? `<div class="email-why protected">Protected: ${esc(m.protectionReason || "Safety rule")}</div>` : ""}
      ${m.suggestion ? `<div class="email-why ${esc(m.suggestion.action)}"><strong>${esc(m.suggestion.action.toUpperCase())}:</strong> ${esc(m.suggestion.why)} (${m.suggestion.ageDays}d old)</div>` : ""}

      <div class="grid-2">
        <div class="field"><label>Override Category</label><select id="dr-cat">${catOpts}</select></div>
        <div class="field"><label>Override Importance</label><select id="dr-imp">${impOpts}</select></div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary sm" id="dr-save">Save Override</button>
        <button class="btn ok sm" id="dr-keep">${m.keep ? "Unmark Keep" : "Always Keep"}</button>
        <button class="btn sm" id="dr-snooze">Snooze 30d</button>
        <a class="btn sm" href="${gmailUrl(m.threadId)}" target="_blank" rel="noreferrer">Open in Gmail ↗</a>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:12px">
        <button class="btn sm" id="dr-label">Apply Gmail Label</button>
        <button class="btn sm" id="dr-archive">Archive</button>
        ${!m.protected ? `<button class="btn danger sm" id="dr-trash">Move to Trash…</button>` : ""}
      </div>
    `;

    document.getElementById("dr-save").onclick = async () => {
      await api(`/emails/${m._id}`, "PATCH", { category: document.getElementById("dr-cat").value, importance: document.getElementById("dr-imp").value });
      toast("Classification saved (locked as manual)", "ok");
      closeDrawer(); await refreshAll();
    };
    document.getElementById("dr-keep").onclick = async () => {
      await api(`/emails/${m._id}`, "PATCH", { keep: !m.keep });
      toast(m.keep ? "Removed Keep protection" : "Marked as Keep — permanently protected", "ok");
      closeDrawer(); await refreshAll();
    };
    document.getElementById("dr-snooze").onclick = async () => {
      await api(`/emails/${m._id}`, "PATCH", { snoozeDays: 30 });
      toast("Snoozed from Review Queue for 30 days", "ok");
      closeDrawer(); await refreshAll();
    };
    document.getElementById("dr-label").onclick = () => { closeDrawer(); requestAction([m._id], "label"); };
    document.getElementById("dr-archive").onclick = () => { closeDrawer(); requestAction([m._id], "archive"); };
    const trashBtn = document.getElementById("dr-trash");
    if (trashBtn) trashBtn.onclick = () => { closeDrawer(); requestAction([m._id], "trash"); };

    document.getElementById("drawer-backdrop").classList.remove("hidden");
    document.getElementById("drawer").classList.remove("hidden");
  } catch (e) {
    toast(e.message, "danger");
  }
}

// ── Permissioned Action Workflow (Dry-run preview + Explicit Confirm) ────────
async function requestAction(ids, action) {
  if (!ids.length) return;
  try {
    const p = await api("/actions/preview", "POST", { ids, action });
    const kindList = Object.entries(p.byKind).map(([k, v]) => `<span class="badge">${esc(k)}: ${v}</span>`).join(" ");
    const actionLabel = action === "trash" ? "Move to Gmail Trash (recoverable)" : action === "archive" ? "Archive (remove from Inbox)" : "Apply MailPilot Gmail Label";
    const warnHtml = [
      p.protectedCount ? `<div class="email-why protected">${p.protectedCount} protected item(s) will be automatically skipped for safety.</div>` : "",
      p.attachmentCount ? `<div class="email-why review">${p.attachmentCount} email(s) contain attachments.</div>` : "",
      p.multiMessageCount ? `<div class="email-why review">${p.multiMessageCount} multi-message thread(s) selected.</div>` : "",
    ].join("");

    const html = `
      <p style="margin-top:0">You are about to <strong>${esc(actionLabel)}</strong> for <strong>${p.count}</strong> conversation(s).</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${kindList}</div>
      ${p.oldestDate ? `<p style="font-size:12px;color:var(--muted);margin:4px 0 8px">Date range: ${fmtDate(p.oldestDate)} → ${fmtDate(p.newestDate)}</p>` : ""}
      ${warnHtml}
      <p style="font-size:12px;color:var(--muted);margin:10px 0 4px">Live check: MailPilot re-verifies every thread in Gmail right before acting and skips any thread that received a new reply or star.</p>
      <ul class="preview-list">
        ${p.items.map((x) => `<li><span>${esc(x.subject)}</span><span class="badge">${esc(x.kind)}</span></li>`).join("")}
        ${p.count > p.items.length ? `<li style="color:var(--muted)"><span>…and ${p.count - p.items.length} more</span></li>` : ""}
      </ul>
    `;

    openModal(
      action === "trash" ? "Permission Required: Move to Trash" : action === "archive" ? "Permission Required: Archive" : "Permission Required: Sort & Label",
      html,
      action === "trash" ? `Move ${p.count} to Trash` : action === "archive" ? `Archive ${p.count}` : `Label ${p.count}`,
      async () => {
        const r = await api("/actions", "POST", { ids, action, confirmed: true });
        toast(`${r.done} completed, ${r.skipped} skipped (protected, changed, or failed)`, r.done ? "ok" : "warn");
        state.picked.clear();
        await refreshAll();
      },
      action === "trash" ? "danger" : "primary"
    );
  } catch (e) {
    toast(e.message, "danger");
  }
}

// ── Header / Status / KPI updates ────────────────────────────────────────────
async function loadStatus() {
  const [status, health] = await Promise.all([api("/status"), api("/health").catch(() => null)]);
  state.status = status;
  state.health = health;

  document.getElementById("kpi-total").textContent = status.total;
  document.getElementById("kpi-unread").textContent = `${status.unread} unread`;
  document.getElementById("kpi-trash").textContent = status.queue?.safeTrash ?? 0;
  document.getElementById("kpi-review").textContent = status.queue?.needsReview ?? 0;
  document.getElementById("kpi-protected").textContent = status.queue?.protected ?? 0;
  document.getElementById("kpi-ai").textContent = status.pending;
  document.getElementById("kpi-ai-provider").textContent = `AI: ${status.ai?.active || "off"}${status.ai?.model ? ` (${status.ai.model})` : ""}`;

  document.getElementById("nav-badge-review").textContent = status.cleanup;
  document.getElementById("nav-badge-inbox").textContent = status.total;

  const emailEl = document.getElementById("account-email");
  const actEl = document.getElementById("account-actions");
  if (status.account) {
    emailEl.textContent = status.account;
    actEl.innerHTML = `<button class="btn sm ghost" id="btn-disconnect">Disconnect</button>`;
    document.getElementById("btn-disconnect").onclick = () =>
      openModal("Disconnect Gmail?", "<p>This removes the stored encrypted token from MailPilot. Your emails in Gmail remain untouched.</p>", "Disconnect", async () => {
        await api("/auth/disconnect", "POST");
        toast("Gmail disconnected", "ok");
        await refreshAll();
      }, "danger");
  } else {
    emailEl.textContent = "Not connected";
    actEl.innerHTML = `<a class="btn sm primary" href="/api/auth/google">Connect Gmail</a>`;
  }

  const j = status.job;
  const syncBtn = document.getElementById("btn-sync");
  const stopBtn = document.getElementById("btn-stop");
  const banner = document.getElementById("job-banner");
  syncBtn.disabled = j.running || !status.account;
  stopBtn.classList.toggle("hidden", !j.running);

  if (j.running) {
    banner.classList.remove("hidden");
    banner.textContent = `Job running (${j.phase}): ${j.fetched}/${j.total} fetched · ${j.classified} classified · ${j.aiDone}/${j.aiTotal} AI-refined${j.aiFailed ? ` · ${j.aiFailed} AI failed` : ""}`;
  } else if (j.error) {
    banner.classList.remove("hidden");
    banner.textContent = `Last sync error: ${j.error}`;
  } else {
    banner.classList.add("hidden");
  }

  const hb = document.getElementById("health-banner");
  if (health && (!health.env.googleClientId || !health.env.encryptionKeyValid)) {
    hb.classList.remove("hidden");
    hb.innerHTML = `<strong>Setup note:</strong> Replace placeholder keys in <code>.env</code> (missing: ${!health.env.googleClientId ? "GOOGLE_CLIENT_ID " : ""}${!health.env.encryptionKeyValid ? "valid 64-hex TOKEN_ENCRYPTION_KEY" : ""}). You can still test classification right now in <strong>Classifier Sandbox</strong>.`;
  } else {
    hb.classList.add("hidden");
  }

  schedulePoll(j.running ? 2500 : 25000);
}

function schedulePoll(ms) {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(() => loadStatus().catch(() => {}), ms);
}

// ── Views ────────────────────────────────────────────────────────────────────
function renderEmailRow(m, { checkbox = true, showWhy = true } = {}) {
  const checked = state.picked.has(m._id) ? "checked" : "";
  const s = m.suggestion;
  const ex = m.extracted || {};
  const badges = [
    `<span class="badge primary">${esc(m.category)}</span>`,
    `<span class="badge">${esc(m.kind)}</span>`,
    m.importance === "High" ? `<span class="badge danger">High</span>` : m.importance === "Medium" ? `<span class="badge warn">Medium</span>` : "",
    m.protected ? `<span class="badge ok">Protected</span>` : "",
    m.hasAttachments ? `<span class="badge">📎 Attachment</span>` : "",
    (m.messageCount || 1) > 1 ? `<span class="badge">${m.messageCount} msgs</span>` : "",
    ex.amount ? `<span class="badge ok">${esc(`${ex.currency || ""} ${ex.amount}`)}</span>` : "",
    ex.orderId ? `<span class="badge">#${esc(ex.orderId)}</span>` : "",
  ].filter(Boolean).join(" ");

  const whyHtml = showWhy && s
    ? `<div class="email-why ${esc(s.action)}"><strong>${esc(s.action.toUpperCase())}:</strong> ${esc(s.why)} · ${s.ageDays}d old</div>`
    : (showWhy && m.protected ? `<div class="email-why protected">${esc(m.protectionReason || "Protected record")}</div>` : "");

  return `
    <div class="email-row ${checked ? "selected" : ""} ${m.unread ? "unread" : ""}" data-id="${esc(m._id)}">
      <div>${checkbox ? `<input type="checkbox" class="pick-cb" data-id="${esc(m._id)}" ${checked} aria-label="Select email" />` : ""}</div>
      <div class="email-main" data-open="${esc(m._id)}">
        <div class="email-top">
          <span class="email-subject">${esc(m.subject)}</span>
          ${badges}
        </div>
        <div class="email-summary">${esc(m.summary || m.snippet || "")}</div>
        <div class="email-meta">
          <span>${esc(m.brand || m.sender)}</span>
          <span>·</span>
          <span>${fmtDate(m.receivedAt)}</span>
          <span>·</span>
          <span>${Math.round((m.confidence ?? 0.5) * 100)}% conf (${esc(m.source || "rule")})</span>
        </div>
        ${whyHtml}
      </div>
      <div class="email-actions">
        <div class="email-actions-row">
          ${m.keep ? `<button class="btn sm ok" data-keep="${esc(m._id)}" data-val="false">Kept</button>` : `<button class="btn sm" data-keep="${esc(m._id)}" data-val="true">Keep</button>`}
          <button class="btn sm ghost" data-open="${esc(m._id)}">Inspect</button>
        </div>
      </div>
    </div>
  `;
}

function bindRowEvents(container) {
  container.querySelectorAll(".pick-cb").forEach((cb) => {
    cb.onchange = () => {
      const id = cb.dataset.id;
      if (cb.checked) state.picked.add(id); else state.picked.delete(id);
      renderView();
    };
  });
  container.querySelectorAll("[data-open]").forEach((el) => {
    el.onclick = () => openEmailDrawer(el.dataset.open);
  });
  container.querySelectorAll("[data-keep]").forEach((btn) => {
    btn.onclick = async () => {
      const val = btn.dataset.val === "true";
      await api(`/emails/${btn.dataset.keep}`, "PATCH", { keep: val });
      toast(val ? "Marked Keep (protected forever)" : "Removed Keep mark", "ok");
      await refreshAll();
    };
  });
}

async function renderReviewView(el) {
  document.getElementById("page-title").textContent = "Review Queue";
  document.getElementById("page-subtitle").textContent = "Sorted by priority with one-line summaries. Nothing is deleted without your explicit permission.";

  const rows = state.reviewBucket === "awaiting_ai"
    ? await api(`/emails?needsAi=true&sort=confidence_asc&limit=100${state.reviewKind ? `&kind=${encodeURIComponent(state.reviewKind)}` : ""}`)
    : await api(`/cleanup?bucket=${encodeURIComponent(state.reviewBucket)}&kind=${encodeURIComponent(state.reviewKind)}`);
  state.rows = rows;

  const q = state.status?.queue || {};
  el.innerHTML = `
    <div class="card">
      <div class="tabs">
        <button class="tab ${state.reviewBucket === "safe_trash" ? "active" : ""}" data-bucket="safe_trash">Safe to Trash (${q.safeTrash ?? 0})</button>
        <button class="tab ${state.reviewBucket === "needs_review" ? "active" : ""}" data-bucket="needs_review">Needs Review (${q.needsReview ?? 0})</button>
        <button class="tab ${state.reviewBucket === "protected" ? "active" : ""}" data-bucket="protected">Protected (${q.protected ?? 0})</button>
        <button class="tab ${state.reviewBucket === "awaiting_ai" ? "active" : ""}" data-bucket="awaiting_ai">Awaiting AI (${state.status?.pending ?? 0})</button>
      </div>
      <div class="toolbar">
        <select id="rv-kind">
          <option value="">All types</option>
          ${(state.status?.kindOptions || []).map((k) => `<option value="${esc(k)}" ${state.reviewKind === k ? "selected" : ""}>${esc(k)}</option>`).join("")}
        </select>
        <button class="btn sm" id="rv-select-all">Select visible (max 200)</button>
        <button class="btn sm" id="rv-clear">Clear</button>
        ${state.reviewBucket === "awaiting_ai" ? `<button class="btn sm primary" id="rv-run-ai" ${state.status?.job?.running || !state.status?.pending ? "disabled" : ""}>Run AI on Pending</button>` : ""}
        <span class="grow" style="font-size:12px;color:var(--muted)">${state.picked.size} selected</span>
        <button class="btn sm" id="rv-label" ${!state.picked.size ? "disabled" : ""}>Label / Sort</button>
        <button class="btn sm" id="rv-archive" ${!state.picked.size ? "disabled" : ""}>Archive</button>
        <button class="btn sm danger" id="rv-trash" ${!state.picked.size || state.reviewBucket === "protected" ? "disabled" : ""}>Trash with permission…</button>
      </div>
      <div class="email-list">
        ${rows.length ? rows.map((m) => renderEmailRow(m, { checkbox: state.reviewBucket !== "protected" })).join("") : `
          <div class="empty">
            <h3>Nothing in this bucket right now</h3>
            <p>${state.status?.account ? "Your inbox is clean for this filter." : "Connect Gmail and click Sync & Classify to populate your Review Queue."}</p>
          </div>`}
      </div>
    </div>
  `;

  el.querySelectorAll("[data-bucket]").forEach((t) => {
    t.onclick = () => { state.reviewBucket = t.dataset.bucket; state.picked.clear(); renderView(); };
  });
  document.getElementById("rv-kind").onchange = (e) => { state.reviewKind = e.target.value; state.picked.clear(); renderView(); };
  document.getElementById("rv-select-all").onclick = () => {
    rows.slice(0, 200).forEach((m) => state.picked.add(m._id));
    renderView();
  };
  document.getElementById("rv-clear").onclick = () => { state.picked.clear(); renderView(); };
  document.getElementById("rv-label").onclick = () => requestAction([...state.picked], "label");
  document.getElementById("rv-archive").onclick = () => requestAction([...state.picked], "archive");
  document.getElementById("rv-trash").onclick = () => requestAction([...state.picked], "trash");
  const runAiBtn = document.getElementById("rv-run-ai");
  if (runAiBtn) runAiBtn.onclick = async () => {
    try { await api("/ai/run", "POST", {}); toast("AI classification started for pending emails!", "ok"); await loadStatus(); }
    catch (e) { toast(e.message, "danger"); }
  };
  bindRowEvents(el);
}

async function renderInboxView(el) {
  document.getElementById("page-title").textContent = "All Inbox";
  document.getElementById("page-subtitle").textContent = "Search, filter, sort, and apply Gmail labels across your classified inbox.";

  const f = state.inboxFilter;
  const params = new URLSearchParams({
    q: f.q, category: f.category, importance: f.importance, kind: f.kind,
    sort: f.sort, unread: String(f.unread), protected: String(f.protected), page: String(f.page), envelope: "1",
  });
  const data = await api(`/emails?${params}`);
  const rows = data.items || [];
  state.rows = rows;

  el.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <input class="grow" id="in-q" placeholder="Search sender, subject, summary, brand…" value="${esc(f.q)}" />
        <select id="in-cat"><option value="">All categories</option>${(state.status?.options || []).map((c) => `<option ${f.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <select id="in-kind"><option value="">All types</option>${(state.status?.kindOptions || []).map((k) => `<option ${f.kind === k ? "selected" : ""}>${esc(k)}</option>`).join("")}</select>
        <select id="in-imp"><option value="">Any importance</option>${["High", "Medium", "Low"].map((i) => `<option ${f.importance === i ? "selected" : ""}>${i}</option>`).join("")}</select>
        <select id="in-sort">
          <option value="newest" ${f.sort === "newest" ? "selected" : ""}>Newest first</option>
          <option value="oldest" ${f.sort === "oldest" ? "selected" : ""}>Oldest first</option>
          <option value="confidence_asc" ${f.sort === "confidence_asc" ? "selected" : ""}>Lowest confidence</option>
          <option value="sender" ${f.sort === "sender" ? "selected" : ""}>By brand</option>
        </select>
        <button class="btn sm" id="in-apply">Filter</button>
      </div>
      <div class="toolbar" style="background:var(--surface)">
        <span style="font-size:12px;color:var(--muted)">Showing ${rows.length} of ${data.total} · ${state.picked.size} selected</span>
        <span class="grow"></span>
        <button class="btn sm" id="in-label" ${!state.picked.size ? "disabled" : ""}>Label / Sort</button>
        <button class="btn sm" id="in-archive" ${!state.picked.size ? "disabled" : ""}>Archive</button>
        <button class="btn sm danger" id="in-trash" ${!state.picked.size ? "disabled" : ""}>Trash…</button>
        <button class="btn sm" id="in-prev" ${!f.page ? "disabled" : ""}>Prev</button>
        <button class="btn sm" id="in-next" ${(f.page + 1) * 50 >= data.total ? "disabled" : ""}>Next</button>
      </div>
      <div class="email-list">
        ${rows.length ? rows.map((m) => renderEmailRow(m)).join("") : `<div class="empty"><h3>No matching emails</h3><p>Try clearing filters or running Sync &amp; Classify.</p></div>`}
      </div>
    </div>
  `;

  const applyFilter = () => {
    f.q = document.getElementById("in-q").value.trim();
    f.category = document.getElementById("in-cat").value;
    f.kind = document.getElementById("in-kind").value;
    f.importance = document.getElementById("in-imp").value;
    f.sort = document.getElementById("in-sort").value;
    f.page = 0;
    renderView();
  };
  document.getElementById("in-apply").onclick = applyFilter;
  document.getElementById("in-q").onkeydown = (e) => { if (e.key === "Enter") applyFilter(); };
  document.getElementById("in-prev").onclick = () => { f.page = Math.max(0, f.page - 1); renderView(); };
  document.getElementById("in-next").onclick = () => { f.page++; renderView(); };
  document.getElementById("in-label").onclick = () => requestAction([...state.picked], "label");
  document.getElementById("in-archive").onclick = () => requestAction([...state.picked], "archive");
  document.getElementById("in-trash").onclick = () => requestAction([...state.picked], "trash");
  bindRowEvents(el);
}

async function renderRulesView(el) {
  document.getElementById("page-title").textContent = "Rules & Sorting";
  document.getElementById("page-subtitle").textContent = "Custom high-priority rules always outrank built-in patterns and AI.";
  const rules = await api("/rules");
  const catOpts = (state.status?.options || []).map((c) => `<option>${esc(c)}</option>`).join("");
  const kindOpts = `<option value="">(keep detected)</option>` + (state.status?.kindOptions || []).map((k) => `<option>${esc(k)}</option>`).join("");

  el.innerHTML = `
    <div class="card card-pad" style="margin-bottom:14px">
      <h3 style="margin:0 0 10px">Add Classification Rule</h3>
      <div class="form-grid">
        <div class="field"><label>Sender contains</label><input id="rl-sender" placeholder="e.g. amazon.in" /></div>
        <div class="field"><label>Domain equals</label><input id="rl-domain" placeholder="e.g. hdfcbank.net" /></div>
        <div class="field"><label>Subject contains</label><input id="rl-subject" placeholder="e.g. invoice" /></div>
        <div class="field"><label>Keyword anywhere</label><input id="rl-keyword" placeholder="e.g. newsletter" /></div>
        <div class="field"><label>Exclude if contains</label><input id="rl-exclude" placeholder="e.g. OTP" /></div>
        <div class="field"><label>Priority (higher wins)</label><input id="rl-prio" type="number" value="20" /></div>
        <div class="field"><label>Target Category</label><select id="rl-cat">${catOpts}</select></div>
        <div class="field"><label>Target Kind</label><select id="rl-kind">${kindOpts}</select></div>
        <div class="field"><label>Target Importance</label><select id="rl-imp"><option value="">(keep detected)</option><option>High</option><option>Medium</option><option>Low</option></select></div>
      </div>
      <div style="margin-top:12px;display:flex;gap:8px">
        <button class="btn primary" id="rl-add">Save Rule</button>
        <button class="btn" id="rl-reapply">Re-apply All Rules Now</button>
      </div>
    </div>

    <div class="card">
      <table class="policy-table">
        <thead><tr><th>Priority</th><th>Conditions</th><th>Assigns</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${rules.length ? rules.map((r) => `
            <tr>
              <td><strong>${r.priority ?? 10}</strong></td>
              <td>${[r.senderContains && `sender:"${esc(r.senderContains)}"`, r.domainEquals && `domain:"${esc(r.domainEquals)}"`, r.subjectContains && `subject:"${esc(r.subjectContains)}"`, r.keywordContains && `keyword:"${esc(r.keywordContains)}"`, r.excludeContains && `exclude:"${esc(r.excludeContains)}"`].filter(Boolean).join(" · ")}</td>
              <td><span class="badge primary">${esc(r.category)}</span> ${r.kind ? `<span class="badge">${esc(r.kind)}</span>` : ""} ${r.importance ? `<span class="badge">${esc(r.importance)}</span>` : ""}</td>
              <td><button class="btn sm" data-toggle-rule="${esc(r._id)}" data-en="${r.enabled === false ? "true" : "false"}">${r.enabled === false ? "Paused" : "Active"}</button></td>
              <td><button class="btn sm danger" data-del-rule="${esc(r._id)}">Delete</button></td>
            </tr>`).join("") : `<tr><td colspan="5" class="empty">No custom rules yet. Built-in precision rules are active.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById("rl-add").onclick = async () => {
    try {
      await api("/rules", "POST", {
        senderContains: document.getElementById("rl-sender").value,
        domainEquals: document.getElementById("rl-domain").value,
        subjectContains: document.getElementById("rl-subject").value,
        keywordContains: document.getElementById("rl-keyword").value,
        excludeContains: document.getElementById("rl-exclude").value,
        priority: Number(document.getElementById("rl-prio").value) || 10,
        category: document.getElementById("rl-cat").value,
        kind: document.getElementById("rl-kind").value,
        importance: document.getElementById("rl-imp").value,
      });
      toast("Rule saved!", "ok");
      renderView();
    } catch (e) { toast(e.message, "danger"); }
  };
  document.getElementById("rl-reapply").onclick = async () => {
    const r = await api("/reclassify", "POST");
    toast(`Re-evaluated ${r.updated} inbox emails`, "ok");
    await refreshAll();
  };
  el.querySelectorAll("[data-toggle-rule]").forEach((b) => {
    b.onclick = async () => {
      await api(`/rules/${b.dataset.toggleRule}`, "PATCH", { enabled: b.dataset.en === "true" });
      renderView();
    };
  });
  el.querySelectorAll("[data-del-rule]").forEach((b) => {
    b.onclick = async () => {
      await api(`/rules/${b.dataset.delRule}`, "DELETE");
      toast("Rule deleted", "ok");
      renderView();
    };
  });
}

async function renderTesterView(el) {
  document.getElementById("page-title").textContent = "Classifier Sandbox";
  document.getElementById("page-subtitle").textContent = "Paste any email to preview classification, summary, extraction, and safety decision with zero risk.";

  el.innerHTML = `
    <div class="grid-2">
      <div class="card card-pad">
        <div class="field" style="margin-bottom:10px"><label>Sample Presets</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn sm" data-preset="otp">Old OTP</button>
            <button class="btn sm" data-preset="purchase">Amazon Order</button>
            <button class="btn sm" data-preset="bank">Bank Statement</button>
            <button class="btn sm" data-preset="footer">OTP Footer Trap</button>
            <button class="btn sm" data-preset="promo">Old Promo</button>
          </div>
        </div>
        <div class="field" style="margin-bottom:10px"><label>From / Sender</label><input id="t-sender" placeholder="alerts@amazon.in" /></div>
        <div class="field" style="margin-bottom:10px"><label>Subject</label><input id="t-subject" placeholder="Your Amazon.in order #402-1234567" /></div>
        <div class="field" style="margin-bottom:10px"><label>Preview / Snippet</label><textarea id="t-snippet" rows="3" placeholder="Total paid ₹2,499.00. Delivered on…"></textarea></div>
        <div class="form-grid" style="margin-bottom:10px">
          <div class="field"><label>Age (days)</label><input id="t-age" type="number" value="120" /></div>
          <div class="field"><label>Messages</label><input id="t-msgs" type="number" value="1" min="1" /></div>
          <div class="field"><label>Options</label><label class="check-row"><input id="t-att" type="checkbox" /> Attachment</label></div>
        </div>
        <button class="btn primary" id="t-run">Classify &amp; Inspect</button>
      </div>
      <div class="card card-pad" id="t-out">
        <div class="empty"><h3>Ready to test</h3><p>Click a preset or enter any email on the left.</p></div>
      </div>
    </div>
  `;

  const presets = {
    otp: { sender: "noreply@swiggy.in", subject: "Your OTP is 482913", snippet: "Use 482913 to log in. Valid for 5 minutes.", age: 3, msgs: 1, att: false },
    purchase: { sender: "Amazon.in <auto-confirm@amazon.in>", subject: "Your Amazon.in order #402-9918273-1122", snippet: "Order total ₹2,499.00. Thank you for shopping with us.", age: 120, msgs: 1, att: false },
    bank: { sender: "alerts@hdfcbank.net", subject: "HDFC Bank Monthly e-Statement", snippet: "Your account statement for November 2026 is ready.", age: 180, msgs: 1, att: true },
    footer: { sender: "updates@hdfcbank.net", subject: "Important account update", snippet: "Never share your OTP or password with anyone. Bank never asks for OTP.", age: 10, msgs: 1, att: false },
    promo: { sender: "sales@myntra.com", subject: "Flash Sale: 60% off ends tonight!", snippet: "Limited time offer. Unsubscribe anytime.", age: 45, msgs: 1, att: false },
  };

  el.querySelectorAll("[data-preset]").forEach((b) => {
    b.onclick = () => {
      const p = presets[b.dataset.preset];
      document.getElementById("t-sender").value = p.sender;
      document.getElementById("t-subject").value = p.subject;
      document.getElementById("t-snippet").value = p.snippet;
      document.getElementById("t-age").value = p.age;
      document.getElementById("t-msgs").value = p.msgs;
      document.getElementById("t-att").checked = p.att;
      document.getElementById("t-run").click();
    };
  });

  document.getElementById("t-run").onclick = async () => {
    const res = await api("/test-classify", "POST", {
      sender: document.getElementById("t-sender").value,
      subject: document.getElementById("t-subject").value,
      snippet: document.getElementById("t-snippet").value,
      ageDays: Number(document.getElementById("t-age").value) || 0,
      messageCount: Number(document.getElementById("t-msgs").value) || 1,
      hasAttachments: document.getElementById("t-att").checked,
    });
    const v = res.verdict;
    const s = res.suggestion;
    const ex = v.extracted || {};
    document.getElementById("t-out").innerHTML = `
      <div class="email-top" style="margin-bottom:10px">
        <span class="badge primary">${esc(v.category)}</span>
        <span class="badge">${esc(v.kind)}</span>
        <span class="badge ${v.importance === "High" ? "danger" : v.importance === "Medium" ? "warn" : ""}">${esc(v.importance)}</span>
        <span class="badge">${Math.round((v.confidence ?? 0) * 100)}% conf</span>
        ${v.protected ? `<span class="badge ok">PROTECTED</span>` : ""}
      </div>
      <div class="kv" style="margin-bottom:10px"><div class="kv-k">Generated Summary</div><div class="kv-v" style="font-weight:500">${esc(v.summary)}</div></div>
      <div class="kv-grid" style="margin-bottom:10px">
        <div class="kv"><div class="kv-k">Decision</div><div class="kv-v">${s ? esc(`${s.action.toUpperCase()} (${s.bucket})`) : v.protected ? "NEVER TOUCH" : "KEEP IN INBOX"}</div></div>
        <div class="kv"><div class="kv-k">Source / Needs AI</div><div class="kv-v">${esc(v.source)} · ${v.needsAi ? "Yes" : "No"}</div></div>
        <div class="kv"><div class="kv-k">Amount</div><div class="kv-v">${ex.amount ? esc(`${ex.currency || ""} ${ex.amount}`) : "—"}</div></div>
        <div class="kv"><div class="kv-k">Order / Ref</div><div class="kv-v">${esc(ex.orderId || "—")}</div></div>
      </div>
      <div class="email-why ${s ? esc(s.action) : v.protected ? "protected" : "review"}">
        ${s ? esc(s.why) : v.protected ? esc(v.protectionReason) : esc(v.reason)}
      </div>
      <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">
        ${(v.signals || []).map((sig) => `<span class="badge">${esc(sig)}</span>`).join("")}
      </div>
    `;
  };
}

async function renderActivityView(el) {
  document.getElementById("page-title").textContent = "Activity & Undo";
  document.getElementById("page-subtitle").textContent = "Full audit trail of every sync, classification, rule change, and permissioned Gmail action.";
  const items = await api("/activity");

  el.innerHTML = `
    <div class="card">
      <table class="policy-table">
        <thead><tr><th>Time</th><th>Action</th><th>Detail</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${items.length ? items.map((a) => `
            <tr>
              <td style="white-space:nowrap;color:var(--muted)">${fmtDateTime(a.createdAt)}</td>
              <td><span class="badge primary">${esc(a.action)}</span></td>
              <td>${esc(a.detail || "")}</td>
              <td><span class="badge ${a.status === "failed" ? "danger" : a.status === "reverted" ? "warn" : "ok"}">${esc(a.status || "ok")}</span></td>
              <td>${a.reversible && !a.reverted ? `<button class="btn sm" data-undo="${esc(a._id)}">Undo</button>` : ""}</td>
            </tr>`).join("") : `<tr><td colspan="5" class="empty">No activity logged yet.</td></tr>`}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll("[data-undo]").forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/activity/${b.dataset.undo}/undo`, "POST");
        toast("Restored email back to Gmail Inbox!", "ok");
        await refreshAll();
      } catch (e) { toast(e.message, "danger"); }
    };
  });
}

async function renderSettingsView(el) {
  document.getElementById("page-title").textContent = "Safety & Settings";
  document.getElementById("page-subtitle").textContent = "Control exact retention ages, safety downgrades, Gmail label sorting, and AI provider.";
  const s = await api("/settings");
  const policyRows = Object.entries(s.policy || {});

  el.innerHTML = `
    <div class="card card-pad" style="margin-bottom:14px">
      <h3 style="margin:0 0 10px">AI Provider &amp; Safety Gates</h3>
      <div class="form-grid" style="margin-bottom:10px">
        <div class="field">
          <label>AI Provider</label>
          <select id="st-ai">
            ${["auto", "ollama", "gemini", "openai", "off"].map((p) => `<option value="${p}" ${s.aiProvider === p ? "selected" : ""}>${p}</option>`).join("")}
          </select>
        </div>
        <div class="field"><label>Trash min confidence (0.50–0.99)</label><input id="st-conf" type="number" step="0.01" min="0.5" max="0.99" value="${s.trashMinConfidence}" /></div>
        <div class="field"><label>Gmail Label Prefix</label><input id="st-prefix" value="${esc(s.labelPrefix || "MailPilot")}" /></div>
      </div>
      <div style="font-size:12px;color:var(--muted);margin-bottom:8px">
        Detected keys: Ollama (local) · Gemini (${s.ai?.available?.gemini ? "configured ✓" : "missing GEMINI_API_KEY"}) · OpenAI (${s.ai?.available?.openai ? "configured ✓" : "missing OPENAI_API_KEY"})
      </div>
      <label class="check-row"><input id="st-att" type="checkbox" ${s.protectAttachmentsOnTrash ? "checked" : ""} /> Always move emails with attachments to Review instead of Trash</label>
      <label class="check-row"><input id="st-multi" type="checkbox" ${s.protectMultiMessageOnTrash ? "checked" : ""} /> Always move multi-message threads to Review instead of Trash</label>
      <label class="check-row"><input id="st-unread" type="checkbox" ${s.protectUnreadOnTrash ? "checked" : ""} /> Always move unread emails to Review instead of Trash</label>
      <label class="check-row"><input id="st-autolabel" type="checkbox" ${s.autoLabelOnSync ? "checked" : ""} /> Auto-apply MailPilot/&lt;Category&gt; Gmail label during sync</label>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="card-pad" style="border-bottom:1px solid var(--border)"><h3 style="margin:0">Age &amp; Cleanup Policy (per email type)</h3></div>
      <table class="policy-table">
        <thead><tr><th>Enabled</th><th>Type</th><th>Description</th><th>Min Age (days)</th><th>Suggested Action</th></tr></thead>
        <tbody>
          ${policyRows.map(([k, v]) => `
            <tr data-kind="${esc(k)}">
              <td><input type="checkbox" class="pol-en" ${v.enabled ? "checked" : ""} /></td>
              <td><span class="badge primary">${esc(k)}</span></td>
              <td>${esc(v.label || k)}</td>
              <td><input type="number" class="pol-days" min="0" value="${v.minAgeDays}" style="width:90px" /></td>
              <td>
                <select class="pol-act">
                  <option value="trash" ${v.action === "trash" ? "selected" : ""}>Trash (with permission)</option>
                  <option value="archive" ${v.action === "archive" ? "selected" : ""}>Archive (with permission)</option>
                  <option value="review" ${v.action === "review" ? "selected" : ""}>Review Queue</option>
                </select>
              </td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <button class="btn primary" id="st-save">Save All Settings</button>
  `;

  document.getElementById("st-save").onclick = async () => {
    const policy = {};
    el.querySelectorAll("tr[data-kind]").forEach((tr) => {
      const k = tr.dataset.kind;
      policy[k] = {
        enabled: tr.querySelector(".pol-en").checked,
        minAgeDays: Number(tr.querySelector(".pol-days").value) || 0,
        action: tr.querySelector(".pol-act").value,
      };
    });
    await api("/settings", "PUT", {
      policy,
      aiProvider: document.getElementById("st-ai").value,
      trashMinConfidence: Number(document.getElementById("st-conf").value),
      labelPrefix: document.getElementById("st-prefix").value,
      protectAttachmentsOnTrash: document.getElementById("st-att").checked,
      protectMultiMessageOnTrash: document.getElementById("st-multi").checked,
      protectUnreadOnTrash: document.getElementById("st-unread").checked,
      autoLabelOnSync: document.getElementById("st-autolabel").checked,
    });
    toast("Safety settings & policy saved!", "ok");
    await refreshAll();
  };
}

async function renderView() {
  const el = document.getElementById("view-content");
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));
  try {
    if (state.view === "review") await renderReviewView(el);
    else if (state.view === "inbox") await renderInboxView(el);
    else if (state.view === "rules") await renderRulesView(el);
    else if (state.view === "tester") await renderTesterView(el);
    else if (state.view === "activity") await renderActivityView(el);
    else if (state.view === "settings") await renderSettingsView(el);
  } catch (e) {
    el.innerHTML = `<div class="card card-pad"><div class="empty"><h3>Could not load view</h3><p>${esc(e.message)}</p></div></div>`;
  }
}

async function refreshAll() {
  await loadStatus();
  await renderView();
}

// ── Wire top-level controls ──────────────────────────────────────────────────
document.getElementById("nav").querySelectorAll(".nav-item").forEach((btn) => {
  btn.onclick = () => { state.view = btn.dataset.view; state.picked.clear(); renderView(); };
});
document.getElementById("btn-sync").onclick = async () => {
  try {
    await api("/sync", "POST", {});
    toast("Sync & classification started!", "ok");
    await loadStatus();
  } catch (e) { toast(e.message, "danger"); }
};
document.getElementById("btn-stop").onclick = async () => {
  await api("/cancel", "POST", {});
  toast("Stopping sync after current batch…");
};
document.getElementById("btn-reclassify").onclick = async () => {
  try {
    const r = await api("/reclassify", "POST", {});
    toast(`Re-evaluated ${r.updated} inbox emails with latest rules`, "ok");
    await refreshAll();
  } catch (e) { toast(e.message, "danger"); }
};

document.getElementById("kpi-ai")?.closest(".kpi")?.addEventListener("click", () => {
  state.view = "review";
  state.reviewBucket = "awaiting_ai";
  state.picked.clear();
  renderView();
});
const kpiAiCard = document.getElementById("kpi-ai")?.closest(".kpi");
if (kpiAiCard) { kpiAiCard.style.cursor = "pointer"; kpiAiCard.title = "Click to open Awaiting AI queue"; }

refreshAll().catch((e) => toast(e.message, "danger"));
