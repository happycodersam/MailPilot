import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

async function api(url, method = "GET", body) {
  const r = await fetch(`/api${url}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d;
}

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—");
const fmtDateTime = (d) => (d ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

function App() {
  const [view, setView] = useState("review");
  const [bucket, setBucket] = useState("safe_trash");
  const [kindFilter, setKindFilter] = useState("");
  const [status, setStatus] = useState(null);
  const [rows, setRows] = useState([]);
  const [picked, setPicked] = useState(new Set());
  const [note, setNote] = useState("");
  const [drawerEmail, setDrawerEmail] = useState(null);
  const [modal, setModal] = useState(null);
  const [filter, setFilter] = useState({ q: "", category: "", importance: "", kind: "", sort: "newest", page: 0 });
  const [totalInbox, setTotalInbox] = useState(0);
  const [ruleForm, setRuleForm] = useState({ senderContains: "", domainEquals: "", subjectContains: "", keywordContains: "", excludeContains: "", category: "Work", priority: 20 });
  const [settings, setSettings] = useState(null);
  const [testInput, setTestInput] = useState({ sender: "noreply@swiggy.in", subject: "Your OTP is 482913", snippet: "Valid for 5 minutes.", ageDays: 3, messageCount: 1, hasAttachments: false });
  const [testResult, setTestResult] = useState(null);

  const poll = useCallback(() => api("/status").then(setStatus).catch((e) => setNote(e.message)), []);

  const loadView = useCallback(async () => {
    try {
      setPicked(new Set());
      if (view === "review") {
        setRows(await api(`/cleanup?bucket=${encodeURIComponent(bucket)}&kind=${encodeURIComponent(kindFilter)}`));
      } else if (view === "inbox") {
        const p = new URLSearchParams({ ...filter, page: String(filter.page), envelope: "1" });
        const d = await api(`/emails?${p}`);
        setRows(d.items || []);
        setTotalInbox(d.total || 0);
      } else if (view === "rules") {
        setRows(await api("/rules"));
      } else if (view === "activity") {
        setRows(await api("/activity"));
      } else if (view === "settings") {
        setSettings(await api("/settings"));
      }
    } catch (e) {
      setNote(e.message);
    }
  }, [view, bucket, kindFilter, filter]);

  useEffect(() => { poll(); const t = setInterval(poll, status?.job?.running ? 2500 : 25000); return () => clearInterval(t); }, [poll, status?.job?.running]);
  useEffect(() => { loadView(); }, [loadView]);

  const toggle = (id) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const requestAction = async (ids, action) => {
    if (!ids.length) return;
    try {
      const preview = await api("/actions/preview", "POST", { ids, action });
      setModal({ ids, action, preview });
    } catch (e) { setNote(e.message); }
  };

  const confirmAction = async () => {
    if (!modal) return;
    try {
      const r = await api("/actions", "POST", { ids: modal.ids, action: modal.action, confirmed: true });
      setNote(`${r.done} done, ${r.skipped} skipped (protected, changed, or failed)`);
      setModal(null);
      await Promise.all([poll(), loadView()]);
    } catch (e) { setNote(e.message); }
  };

  const keepEmail = async (id, val) => {
    await api(`/emails/${id}`, "PATCH", { keep: val });
    setNote(val ? "Marked Keep — permanently protected." : "Removed Keep mark.");
    await Promise.all([poll(), loadView()]);
  };

  const saveSettings = async () => {
    const saved = await api("/settings", "PUT", settings);
    setSettings(saved);
    setNote("Safety settings & policy saved.");
    poll();
  };

  if (!status) return <div style={{ padding: 32 }}>{note || "Loading MailPilot v2…"}</div>;
  const q = status.queue || {};

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">MP</div>
          <div><div className="brand-name">MailPilot</div><div className="brand-sub">Precision Triage v2</div></div>
        </div>
        <nav className="nav">
          {[["review", "Review Queue", status.cleanup], ["inbox", "All Inbox", status.total], ["rules", "Rules & Sorting"], ["tester", "Classifier Sandbox"], ["activity", "Activity & Undo"], ["settings", "Safety & Settings"]].map(([v, label, badge]) => (
            <button key={v} className={`nav-item ${view === v ? "active" : ""}`} onClick={() => setView(v)}>
              <span>{label}</span>
              {badge !== undefined && <span className={`badge ${v === "review" ? "danger" : ""}`}>{badge}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="account-box">
            <div className="account-label">Gmail Connection</div>
            <div className="account-email">{status.account || "Not connected"}</div>
            {!status.account && <a className="btn sm primary" href="/api/auth/google">Connect Gmail</a>}
          </div>
          <button className="btn ghost full" onClick={() => {
            const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
            document.documentElement.dataset.theme = next;
          }}>Toggle Light / Dark</button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h1>{view === "review" ? "Review Queue" : view === "inbox" ? "All Inbox" : view === "rules" ? "Rules & Sorting" : view === "tester" ? "Classifier Sandbox" : view === "activity" ? "Activity & Undo" : "Safety & Settings"}</h1>
            <p className="subtitle">Old OTPs, promos, and purchases triaged with summaries and strict safety guards.</p>
          </div>
          <div className="topbar-actions">
            <button className="btn" onClick={async () => { const r = await api("/reclassify", "POST"); setNote(`Re-evaluated ${r.updated} inbox emails.`); loadView(); poll(); }}>Re-run Rules</button>
            <button className="btn primary" disabled={status.job.running || !status.account} onClick={async () => { await api("/sync", "POST", {}); poll(); }}>Sync &amp; Classify</button>
            {status.job.running && <button className="btn danger" onClick={() => api("/cancel", "POST", {})}>Stop</button>}
          </div>
        </header>

        {note && <div className="banner">{note}</div>}
        {status.job.running && <div className="banner">{status.job.phase}: {status.job.fetched}/{status.job.total} fetched · {status.job.aiDone}/{status.job.aiTotal} AI-refined</div>}

        <section className="kpis">
          <div className="kpi"><div className="kpi-label">In Inbox</div><div className="kpi-val">{status.total}</div><div className="kpi-sub">{status.unread} unread</div></div>
          <div className="kpi"><div className="kpi-label">Safe to Trash</div><div className="kpi-val danger-text">{q.safeTrash ?? 0}</div><div className="kpi-sub">Expired high-conf</div></div>
          <div className="kpi"><div className="kpi-label">Needs Review</div><div className="kpi-val warn-text">{q.needsReview ?? 0}</div><div className="kpi-sub">Purchases, bills</div></div>
          <div className="kpi"><div className="kpi-label">Protected</div><div className="kpi-val ok-text">{q.protected ?? 0}</div><div className="kpi-sub">Tax, bank, starred</div></div>
          <div className="kpi"><div className="kpi-label">Awaiting AI</div><div className="kpi-val">{status.pending}</div><div className="kpi-sub">AI: {status.ai?.active}</div></div>
        </section>

        {(view === "review" || view === "inbox") && (
          <div className="card">
            {view === "review" ? (
              <div className="tabs">
                {[["safe_trash", `Safe to Trash (${q.safeTrash ?? 0})`], ["needs_review", `Needs Review (${q.needsReview ?? 0})`], ["protected", `Protected (${q.protected ?? 0})`]].map(([b, lbl]) => (
                  <button key={b} className={`tab ${bucket === b ? "active" : ""}`} onClick={() => setBucket(b)}>{lbl}</button>
                ))}
              </div>
            ) : (
              <div className="toolbar">
                <input className="grow" placeholder="Search sender, subject, summary…" value={filter.q} onChange={(e) => setFilter({ ...filter, page: 0, q: e.target.value })} />
                <select value={filter.category} onChange={(e) => setFilter({ ...filter, page: 0, category: e.target.value })}><option value="">All categories</option>{status.options.map((c) => <option key={c}>{c}</option>)}</select>
                <select value={filter.kind} onChange={(e) => setFilter({ ...filter, page: 0, kind: e.target.value })}><option value="">All types</option>{status.kindOptions.map((k) => <option key={k}>{k}</option>)}</select>
                <select value={filter.importance} onChange={(e) => setFilter({ ...filter, page: 0, importance: e.target.value })}><option value="">Any importance</option><option>High</option><option>Medium</option><option>Low</option></select>
              </div>
            )}
            <div className="toolbar">
              {view === "review" && (
                <>
                  <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}><option value="">All types</option>{status.kindOptions.map((k) => <option key={k}>{k}</option>)}</select>
                  <button className="btn sm" onClick={() => setPicked(new Set(rows.slice(0, 200).map((m) => m._id)))}>Select visible</button>
                </>
              )}
              <span className="grow" style={{ fontSize: 12, color: "var(--muted)" }}>{picked.size} selected{view === "inbox" ? ` · ${totalInbox} total` : ""}</span>
              <button className="btn sm" disabled={!picked.size} onClick={() => requestAction([...picked], "label")}>Label / Sort</button>
              <button className="btn sm" disabled={!picked.size} onClick={() => requestAction([...picked], "archive")}>Archive</button>
              <button className="btn sm danger" disabled={!picked.size || (view === "review" && bucket === "protected")} onClick={() => requestAction([...picked], "trash")}>Trash with permission…</button>
            </div>
            <div className="email-list">
              {!rows.length && <div className="empty"><h3>Nothing here yet</h3><p>Connect Gmail and run Sync &amp; Classify.</p></div>}
              {rows.map((m) => (
                <div className={`email-row ${picked.has(m._id) ? "selected" : ""}`} key={m._id}>
                  <div>{!(view === "review" && bucket === "protected") && <input type="checkbox" checked={picked.has(m._id)} onChange={() => toggle(m._id)} />}</div>
                  <div className="email-main" onClick={() => setDrawerEmail(m)}>
                    <div className="email-top">
                      <span className="email-subject">{m.subject}</span>
                      <span className="badge primary">{m.category}</span>
                      <span className="badge">{m.kind}</span>
                      {m.protected && <span className="badge ok">Protected</span>}
                      {m.extracted?.amount && <span className="badge ok">{m.extracted.currency} {m.extracted.amount}</span>}
                    </div>
                    <div className="email-summary">{m.summary || m.snippet}</div>
                    <div className="email-meta">{m.brand || m.sender} · {fmtDate(m.receivedAt)} · {Math.round((m.confidence ?? 0.5) * 100)}% conf</div>
                    {m.suggestion && <div className={`email-why ${m.suggestion.action}`}><strong>{m.suggestion.action.toUpperCase()}:</strong> {m.suggestion.why} · {m.suggestion.ageDays}d old</div>}
                  </div>
                  <div className="email-actions">
                    <div className="email-actions-row">
                      <button className={`btn sm ${m.keep ? "ok" : ""}`} onClick={() => keepEmail(m._id, !m.keep)}>{m.keep ? "Kept" : "Keep"}</button>
                      <button className="btn sm ghost" onClick={() => setDrawerEmail(m)}>Inspect</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {view === "rules" && (
          <>
            <div className="card card-pad" style={{ marginBottom: 14 }}>
              <div className="form-grid">
                <div className="field"><label>Sender contains</label><input value={ruleForm.senderContains} onChange={(e) => setRuleForm({ ...ruleForm, senderContains: e.target.value })} /></div>
                <div className="field"><label>Domain equals</label><input value={ruleForm.domainEquals} onChange={(e) => setRuleForm({ ...ruleForm, domainEquals: e.target.value })} /></div>
                <div className="field"><label>Exclude contains</label><input value={ruleForm.excludeContains} onChange={(e) => setRuleForm({ ...ruleForm, excludeContains: e.target.value })} /></div>
                <div className="field"><label>Category</label><select value={ruleForm.category} onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })}>{status.options.map((c) => <option key={c}>{c}</option>)}</select></div>
                <div className="field"><label>Priority</label><input type="number" value={ruleForm.priority} onChange={(e) => setRuleForm({ ...ruleForm, priority: Number(e.target.value) })} /></div>
              </div>
              <button className="btn primary" style={{ marginTop: 10 }} onClick={async () => { await api("/rules", "POST", ruleForm); setNote("Rule added."); loadView(); }}>Save Rule</button>
            </div>
            <div className="card"><table className="policy-table"><thead><tr><th>Priority</th><th>Match</th><th>Category</th><th></th></tr></thead><tbody>{rows.map((r) => <tr key={r._id}><td>{r.priority}</td><td>{r.senderContains || r.domainEquals || r.keywordContains}</td><td><span className="badge primary">{r.category}</span></td><td><button className="btn sm danger" onClick={async () => { await api(`/rules/${r._id}`, "DELETE"); loadView(); }}>Delete</button></td></tr>)}</tbody></table></div>
          </>
        )}

        {view === "tester" && (
          <div className="grid-2">
            <div className="card card-pad">
              <div className="field" style={{ marginBottom: 8 }}><label>Sender</label><input value={testInput.sender} onChange={(e) => setTestInput({ ...testInput, sender: e.target.value })} /></div>
              <div className="field" style={{ marginBottom: 8 }}><label>Subject</label><input value={testInput.subject} onChange={(e) => setTestInput({ ...testInput, subject: e.target.value })} /></div>
              <div className="field" style={{ marginBottom: 8 }}><label>Snippet</label><textarea rows={3} value={testInput.snippet} onChange={(e) => setTestInput({ ...testInput, snippet: e.target.value })} /></div>
              <div className="field" style={{ marginBottom: 8 }}><label>Age (days)</label><input type="number" value={testInput.ageDays} onChange={(e) => setTestInput({ ...testInput, ageDays: Number(e.target.value) })} /></div>
              <button className="btn primary" onClick={async () => setTestResult(await api("/test-classify", "POST", testInput))}>Classify &amp; Inspect</button>
            </div>
            <div className="card card-pad">
              {testResult ? (
                <>
                  <div className="email-top"><span className="badge primary">{testResult.verdict.category}</span><span className="badge">{testResult.verdict.kind}</span><span className="badge">{Math.round(testResult.verdict.confidence * 100)}% conf</span></div>
                  <p>{testResult.verdict.summary}</p>
                  <div className={`email-why ${testResult.suggestion?.action || "protected"}`}>{testResult.suggestion ? `${testResult.suggestion.action.toUpperCase()}: ${testResult.suggestion.why}` : testResult.verdict.protectionReason || "Keep in inbox"}</div>
                </>
              ) : <div className="empty">Click Classify &amp; Inspect to preview.</div>}
            </div>
          </div>
        )}

        {view === "activity" && (
          <div className="card">
            <table className="policy-table">
              <thead><tr><th>Time</th><th>Action</th><th>Detail</th><th>Status</th><th></th></tr></thead>
              <tbody>{rows.map((a) => (
                <tr key={a._id}>
                  <td>{fmtDateTime(a.createdAt)}</td><td><span className="badge primary">{a.action}</span></td><td>{a.detail}</td><td>{a.status}</td>
                  <td>{a.reversible && !a.reverted && <button className="btn sm" onClick={async () => { await api(`/activity/${a._id}/undo`, "POST"); setNote("Restored to Gmail Inbox."); loadView(); poll(); }}>Undo</button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}

        {view === "settings" && settings && (
          <div className="card card-pad">
            <div className="form-grid" style={{ marginBottom: 12 }}>
              <div className="field"><label>AI Provider</label><select value={settings.aiProvider} onChange={(e) => setSettings({ ...settings, aiProvider: e.target.value })}><option value="auto">auto</option><option value="ollama">ollama</option><option value="gemini">gemini</option><option value="openai">openai</option><option value="off">off</option></select></div>
              <div className="field"><label>Min Trash Confidence</label><input type="number" step="0.01" value={settings.trashMinConfidence} onChange={(e) => setSettings({ ...settings, trashMinConfidence: Number(e.target.value) })} /></div>
              <div className="field"><label>Gmail Label Prefix</label><input value={settings.labelPrefix} onChange={(e) => setSettings({ ...settings, labelPrefix: e.target.value })} /></div>
            </div>
            <label className="check-row"><input type="checkbox" checked={settings.protectAttachmentsOnTrash} onChange={(e) => setSettings({ ...settings, protectAttachmentsOnTrash: e.target.checked })} /> Protect emails with attachments</label>
            <label className="check-row"><input type="checkbox" checked={settings.protectMultiMessageOnTrash} onChange={(e) => setSettings({ ...settings, protectMultiMessageOnTrash: e.target.checked })} /> Protect multi-message threads</label>
            <button className="btn primary" style={{ marginTop: 12 }} onClick={saveSettings}>Save Settings</button>
          </div>
        )}
      </main>

      {drawerEmail && (
        <>
          <div className="backdrop" onClick={() => setDrawerEmail(null)} />
          <aside className="drawer">
            <div className="drawer-head"><h2>Email Summary &amp; Evidence</h2><button className="btn icon" onClick={() => setDrawerEmail(null)}>×</button></div>
            <div className="drawer-body">
              <div className="email-top"><span className="badge primary">{drawerEmail.category}</span><span className="badge">{drawerEmail.kind}</span></div>
              <h3 style={{ margin: 0 }}>{drawerEmail.subject}</h3>
              <div className="kv"><div className="kv-k">Summary</div><div className="kv-v">{drawerEmail.summary || drawerEmail.snippet}</div></div>
              <div className="kv"><div className="kv-k">Reason</div><div className="kv-v">{drawerEmail.reason}</div></div>
              <button className="btn ok" onClick={() => { keepEmail(drawerEmail._id, !drawerEmail.keep); setDrawerEmail(null); }}>{drawerEmail.keep ? "Unmark Keep" : "Always Keep"}</button>
            </div>
          </aside>
        </>
      )}

      {modal && (
        <>
          <div className="backdrop" onClick={() => setModal(null)} />
          <div className="modal">
            <div className="modal-head"><h2>Permission Required: {modal.action.toUpperCase()}</h2><button className="btn icon" onClick={() => setModal(null)}>×</button></div>
            <div className="modal-body">
              <p>Action: <strong>{modal.action}</strong> on <strong>{modal.preview.count}</strong> email(s). {modal.preview.protectedCount > 0 && `${modal.preview.protectedCount} protected item(s) will be skipped automatically.`}</p>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button className={`btn ${modal.action === "trash" ? "danger" : "primary"}`} onClick={confirmAction}>Confirm &amp; Execute</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
