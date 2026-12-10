import { icons } from './utils/icons.js';

const PROFILE_KEY = 'examradar_profile_v1';

const defaultProfile = () => ({
  degree: 'btech',
  branch: 'cs',
  age: 23,
  category: 'gen',
  percentage: '72',
  sector: 'all',
});

function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? { ...defaultProfile(), ...JSON.parse(raw) } : defaultProfile();
  } catch {
    return defaultProfile();
  }
}

function saveProfile(p) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {}
}

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatChatMarkdown(text = '') {
  const safe = esc(text);
  return safe
    .replace(/^###\s+(.+)$/gm, '<strong style="display:block;font-size:0.9rem;margin-bottom:4px;">$1</strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:#1d4ed8;text-decoration:underline;">$1</a>')
    .replace(/\n/g, '<br/>');
}

const state = {
  tab: 'radar', // 'radar' | 'pipeline' | 'compare'
  profile: loadProfile(),
  meta: null,
  exams: [],
  totalTracked: 0,
  eligibleCount: 0,
  includeIneligible: false,
  searchQuery: '',
  selectedExam: null,
  compareIds: ['isro-icrb-scientist-cs', 'nic-scientist-b', 'ssc-cgl'],
  logs: { changelog: [], runs: [], masterMarkdown: '' },
  crawling: false,
  chatOpen: false,
  chatSending: false,
  chatHistory: [
    {
      role: 'assistant',
      content:
        'Hi! Main tumhare qualification profile aur ExamRadar Knowledge Base ko padh kar exact eligible government exams, age rules, salary, aur syllabus simple bullets mein samjha sakta hoon. Koi bhi sawal poocho!',
    },
  ],
  toast: '',
};

let toastTimer = null;
function showToast(msg) {
  state.toast = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 3600);
}

async function fetchMeta() {
  const res = await fetch('/api/meta');
  if (res.ok) state.meta = await res.json();
}

async function fetchExams() {
  const q = new URLSearchParams({
    degree: state.profile.degree,
    branch: state.profile.branch,
    age: String(state.profile.age || 23),
    category: state.profile.category,
    sector: state.profile.sector || 'all',
    percentage: String(state.profile.percentage ?? ''),
    includeIneligible: state.includeIneligible ? 'true' : 'false',
  });
  const res = await fetch(`/api/exams?${q.toString()}`);
  if (res.ok) {
    const data = await res.json();
    state.exams = data.exams || [];
    state.totalTracked = data.totalTracked || state.exams.length;
    state.eligibleCount = data.eligibleCount || 0;
  }
}

async function fetchLogs() {
  const res = await fetch('/api/knowledge/logs');
  if (res.ok) state.logs = await res.json();
}

async function triggerDailySync() {
  if (state.crawling) return;
  state.crawling = true;
  render();
  try {
    const res = await fetch('/api/crawl', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Sync failed');
    const r = data.report;
    await Promise.all([fetchExams(), fetchLogs()]);
    showToast(`Sync complete (${r.mode}): +${r.addedCount} added, ~${r.updatedCount} updated, =${r.skippedCount} skipped`);
  } catch (err) {
    showToast(`Sync note: ${err.message}`);
  } finally {
    state.crawling = false;
    render();
  }
}

async function sendChatMessage(text) {
  const msg = String(text || '').trim();
  if (!msg || state.chatSending) return;
  state.chatHistory.push({ role: 'user', content: msg });
  state.chatSending = true;
  render();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: msg,
        profile: state.profile,
        focusedExamId: state.selectedExam?.id || null,
        history: state.chatHistory.slice(-6),
      }),
    });
    const data = await res.json();
    state.chatHistory.push({
      role: 'assistant',
      content: data.reply || data.error || 'Unable to generate reply.',
    });
  } catch (err) {
    state.chatHistory.push({ role: 'assistant', content: `Error: ${err.message}` });
  } finally {
    state.chatSending = false;
    render();
    const box = document.getElementById('chat-messages');
    if (box) box.scrollTop = box.scrollHeight;
  }
}

function statusBadge(exam) {
  const st = exam.match?.computedStatus || exam.timeline?.status || 'upcoming';
  const days = exam.match?.daysRemaining;
  if (!exam.match?.eligible) {
    return `<span class="badge badge-blocked">${icons.alert} Not Eligible</span>`;
  }
  if (st === 'closing_soon' && days !== null) {
    return `<span class="badge badge-closing">${icons.calendar} Closes in ${days}d</span>`;
  }
  if (st === 'open') {
    return `<span class="badge badge-open">${icons.check} Apply Open${days !== null ? ` (${days}d left)` : ''}</span>`;
  }
  if (st === 'rolling') {
    return `<span class="badge badge-upcoming">${icons.sync} Rolling Drives</span>`;
  }
  return `<span class="badge badge-upcoming">${icons.calendar} Upcoming Cycle</span>`;
}

function getFilteredExams() {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return state.exams;
  return state.exams.filter(e =>
    `${e.title} ${e.shortName} ${e.organization} ${e.eligibility?.note || ''}`.toLowerCase().includes(q)
  );
}

function renderProfileBar() {
  const degrees = state.meta?.degrees || [];
  const branches = state.meta?.branches || [];
  const categories = state.meta?.categories || [];

  return `
    <section class="profile-panel" aria-label="Qualification Profile">
      <div class="profile-head">
        <h2>Your Qualification Profile (Instant Govt Exam Eligibility)</h2>
        <div class="preset-row">
          <button type="button" class="preset-pill" data-preset="btech_cs">B.Tech CS (23 yrs)</button>
          <button type="button" class="preset-pill" data-preset="bca">BCA (22 yrs)</button>
          <button type="button" class="preset-pill" data-preset="any_grad">Any Graduate (25 yrs)</button>
          <button type="button" class="preset-pill" data-preset="diploma">Engg Diploma (21 yrs)</button>
        </div>
      </div>
      <div class="profile-grid">
        <div class="field">
          <label for="prof-degree">Highest Degree</label>
          <select id="prof-degree">
            ${degrees.map(d => `<option value="${esc(d.id)}" ${state.profile.degree === d.id ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="prof-branch">Branch / Stream</label>
          <select id="prof-branch">
            ${branches.map(b => `<option value="${esc(b.id)}" ${state.profile.branch === b.id ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="prof-age">Your Age</label>
          <input id="prof-age" type="number" min="17" max="50" value="${esc(state.profile.age)}" />
        </div>
        <div class="field">
          <label for="prof-cat">Category</label>
          <select id="prof-cat">
            ${categories.map(c => `<option value="${esc(c.id)}" ${state.profile.category === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="prof-pct">Aggregate %</label>
          <input id="prof-pct" type="number" min="35" max="100" placeholder="e.g. 70" value="${esc(state.profile.percentage)}" />
        </div>
      </div>
    </section>
  `;
}

function renderRadarTab() {
  const sectors = state.meta?.sectors || [];
  const list = getFilteredExams();
  const openCount = state.exams.filter(e => e.match?.eligible && ['open', 'closing_soon'].includes(e.match?.computedStatus)).length;
  const topPay = state.exams.reduce((max, e) => (e.match?.eligible && (e.salary?.basicPayInr || 0) > max ? e.salary.basicPayInr : max), 0);
  const latestRun = state.logs.runs?.[0];

  return `
    ${renderProfileBar()}

    <section class="kpi-strip">
      <div class="kpi-card">
        <div class="kpi-label">Eligible Exams Found</div>
        <div class="kpi-value" style="color:var(--emerald);">${state.eligibleCount} / ${state.totalTracked}</div>
        <div class="kpi-sub">Matched deterministically to your degree &amp; age</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Active Forms / Rolling</div>
        <div class="kpi-value" style="color:var(--primary);">${openCount}</div>
        <div class="kpi-sub">Sorted by application urgency &amp; fit</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Top Matched Basic Pay</div>
        <div class="kpi-value">₹${topPay ? topPay.toLocaleString('en-IN') : '—'}</div>
        <div class="kpi-sub">Monthly govt basic (+ DA / HRA / perks extra)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Knowledge Sync Status</div>
        <div class="kpi-value" style="font-size:1.05rem;padding-top:6px;">${latestRun ? esc(latestRun.mode) : 'Verified Seed Ready'}</div>
        <div class="kpi-sub">${latestRun ? `${latestRun.itemsEvaluated} notices checked • +${latestRun.addedCount} new` : 'Click Daily Sync to crawl live feeds'}</div>
      </div>
    </section>

    <div class="filter-bar">
      <div class="sector-chips">
        ${sectors.map(s => `<button type="button" class="chip ${state.profile.sector === s.id ? 'active' : ''}" data-sector="${esc(s.id)}">${esc(s.label)}</button>`).join('')}
      </div>
      <div class="filter-right">
        <div class="search-wrap">
          ${icons.search}
          <input id="search-box" class="search-input" type="search" placeholder="Search ISRO, SSC, RPSC..." value="${esc(state.searchQuery)}" />
        </div>
        <label class="toggle-label">
          <input id="toggle-ineligible" type="checkbox" ${state.includeIneligible ? 'checked' : ''} />
          Show ineligible too
        </label>
      </div>
    </div>

    <section class="exams-grid" aria-label="Matched Government Exams">
      ${list.length === 0
        ? `<div class="panel-card" style="grid-column:1/-1;text-align:center;padding:36px;">No exams match these current filters. Try switching Sector to <strong>All Sectors</strong> or clear search.</div>`
        : list
            .map(exam => {
              const isOk = exam.match?.eligible;
              const compared = state.compareIds.includes(exam.id);
              return `
                <article class="exam-card ${isOk ? '' : 'ineligible'}">
                  <div class="card-top">
                    <span class="badge badge-sector">${esc(exam.level || exam.sector)}</span>
                    ${statusBadge(exam)}
                  </div>
                  <div>
                    <h3 class="card-title">${esc(exam.title)}</h3>
                    <div class="card-org">${esc(exam.organization)}</div>
                  </div>
                  <div class="eligibility-box ${isOk ? 'ok' : 'no'}">
                    ${isOk ? icons.check : icons.alert}
                    <span>${esc(isOk ? (exam.match.reasons[0] || exam.eligibility?.note) : (exam.match.blockers[0] || 'Criteria mismatch'))}</span>
                  </div>
                  <div class="meta-rows">
                    <div class="meta-item">
                      <strong>Pay Scale</strong>
                      <span>${esc(exam.salary?.inHandEstimate?.split('+')[0] || exam.salary?.payLevel || 'Per Notice')}</span>
                    </div>
                    <div class="meta-item">
                      <strong>Timeline / Cycle</strong>
                      <span>${esc(exam.timeline?.applyEnd || exam.timeline?.examDate || exam.timeline?.frequency)}</span>
                    </div>
                  </div>
                  <div class="card-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-open-exam="${esc(exam.id)}">${icons.book} Criteria &amp; Syllabus</button>
                    <button type="button" class="btn btn-sm" data-toggle-compare="${esc(exam.id)}">${compared ? 'In Compare' : '+ Compare'}</button>
                    ${exam.links?.applyUrl ? `<a class="btn btn-sm" href="${esc(exam.links.applyUrl)}" target="_blank" rel="noopener">Official ${icons.external}</a>` : ''}
                  </div>
                </article>
              `;
            })
            .join('')}
    </section>
  `;
}

function renderPipelineTab() {
  const runs = state.logs.runs || [];
  const changelog = state.logs.changelog || [];

  return `
    <section class="pipeline-hero">
      <div>
        <h2>Autonomous Daily Knowledge &amp; Deduplication Pipeline</h2>
        <p>
          Every day (or on click), ExamRadar fetches live Indian govt RSS feeds, extracts structured eligibility/dates using Gemini Free AI (with deterministic parser fallback), hashes each exam record, <strong>skips unchanged duplicates</strong>, and updates only new or modified notifications inside <code>knowledge/</code>.
        </p>
      </div>
      <button type="button" class="btn btn-emerald" id="btn-run-sync" ${state.crawling ? 'disabled' : ''}>
        ${icons.sync} ${state.crawling ? 'Crawling Live Feeds...' : 'Run Discovery Sync Now'}
      </button>
    </section>

    <div class="two-col">
      <div class="panel-card">
        <h3>${icons.database} Knowledge Changelog (Added vs Updated Only)</h3>
        <div class="log-list">
          ${changelog.slice(0, 25).map(c => `
            <div class="log-item">
              <div class="log-item-head">
                <span class="badge ${c.action === 'added' ? 'badge-open' : 'badge-upcoming'}">${esc(c.action.toUpperCase())}</span>
                <span class="mono">${esc((c.at || '').slice(0, 16).replace('T', ' '))}</span>
              </div>
              <div style="font-weight:700;">${esc(c.title)}</div>
              <div style="color:var(--text-muted);margin-top:2px;">${esc(c.summary)}</div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="panel-card">
        <h3>${icons.sync} Daily Automation Run Logs</h3>
        <div class="log-list">
          ${runs.length === 0
            ? '<div class="log-item">No manual or cron crawl runs recorded yet. Click <strong>Run Discovery Sync Now</strong> to crawl live govt RSS feeds!</div>'
            : runs.map(r => `
              <div class="log-item">
                <div class="log-item-head">
                  <span class="badge badge-sector">${esc(r.mode)}</span>
                  <span class="mono">${esc((r.ranAt || '').slice(0, 19).replace('T', ' '))} (${r.durationMs}ms)</span>
                </div>
                <div><strong>Evaluated:</strong> ${r.itemsEvaluated} unique notices from ${r.feedsScanned} live feeds</div>
                <div style="margin-top:4px;display:flex;gap:8px;flex-wrap:wrap;">
                  <span class="badge badge-open">+${r.addedCount} Added</span>
                  <span class="badge badge-upcoming">~${r.updatedCount} Updated</span>
                  <span class="badge badge-sector">=${r.skippedCount} Skipped Duplicates</span>
                </div>
              </div>
            `).join('')}
        </div>
      </div>
    </div>

    <div class="panel-card">
      <h3>${icons.book} Auto-Generated Master Knowledge Sheet (<code>knowledge/KNOWLEDGE_MASTER.md</code>)</h3>
      <pre class="md-preview">${esc(state.logs.masterMarkdown || 'Loading knowledge master file...')}</pre>
    </div>
  `;
}

function renderCompareTab() {
  const all = state.exams;
  const chosen = state.compareIds.map(id => all.find(e => e.id === id)).filter(Boolean);
  const rows = chosen.length ? chosen : all.slice(0, 3);

  return `
    <div class="panel-card">
      <h3>${icons.compare} Side-by-Side Eligibility, Pay &amp; Syllabus Comparison</h3>
      <p style="font-size:0.84rem;color:var(--text-muted);">
        Click <strong>+ Compare</strong> on any exam card in Eligible Radar to swap exams into this matrix (comparing ${rows.length} exams).
      </p>
    </div>
    <div class="table-wrap">
      <table class="compare-table">
        <thead>
          <tr>
            <th>Dimension</th>
            ${rows.map(e => `<th>${esc(e.shortName || e.title)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Organization</td>
            ${rows.map(e => `<td>${esc(e.organization)}</td>`).join('')}
          </tr>
          <tr>
            <td>Your Match</td>
            ${rows.map(e => `<td>${statusBadge(e)}</td>`).join('')}
          </tr>
          <tr>
            <td>Education Rule</td>
            ${rows.map(e => `<td>${esc(e.eligibility?.note || '')}</td>`).join('')}
          </tr>
          <tr>
            <td>Age Limit</td>
            ${rows.map(e => `<td>${e.eligibility?.minAge || 18}–${e.match?.effectiveMaxAge || e.eligibility?.maxAge} yrs (base max ${e.eligibility?.maxAge})</td>`).join('')}
          </tr>
          <tr>
            <td>Salary / Pay</td>
            ${rows.map(e => `<td><strong>${esc(e.salary?.payLevel || '')}</strong><br/>${esc(e.salary?.inHandEstimate || '')}</td>`).join('')}
          </tr>
          <tr>
            <td>Selection Stages</td>
            ${rows.map(e => `<td>${(e.selectionStages || []).map(s => `• ${esc(s)}`).join('<br/>')}</td>`).join('')}
          </tr>
          <tr>
            <td>Official Portal</td>
            ${rows.map(e => `<td><a class="btn btn-sm" href="${esc(e.links?.applyUrl || e.links?.officialSite)}" target="_blank" rel="noopener">Visit ${icons.external}</a></td>`).join('')}
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

function renderDrawer() {
  const e = state.selectedExam;
  if (!e) return '';
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <aside class="drawer-panel" role="dialog" aria-label="${esc(e.title)}">
        <div class="drawer-header">
          <div>
            <div style="margin-bottom:6px;">${statusBadge(e)}</div>
            <h2 style="font-size:1.15rem;font-weight:800;line-height:1.25;">${esc(e.title)}</h2>
            <div class="card-org">${esc(e.organization)} • ${esc(e.level || e.sector)}</div>
          </div>
          <button type="button" class="icon-btn" id="btn-close-drawer" aria-label="Close details">${icons.close}</button>
        </div>

        <div class="eligibility-box ${e.match?.eligible ? 'ok' : 'no'}">
          ${e.match?.eligible ? icons.check : icons.alert}
          <div>
            <strong>${e.match?.eligible ? 'Eligible for Your Profile' : 'Profile Check Warning'}</strong>
            <div>${(e.match?.eligible ? e.match.reasons : e.match?.blockers || []).map(esc).join(' • ')}</div>
          </div>
        </div>

        <div class="detail-section">
          <h4>Simplified Criteria &amp; Highlights</h4>
          <ul class="bullet-list">
            ${(e.simpleBullets || []).map(b => `<li>${esc(b)}</li>`).join('')}
            <li><strong>Qualification:</strong> ${esc(e.eligibility?.note || '')}</li>
            <li><strong>Fee:</strong> ${esc(e.applicationFee || 'Refer official notice')}</li>
          </ul>
        </div>

        <div class="detail-section">
          <h4>Timeline &amp; Salary</h4>
          <div class="meta-rows" style="border-top:none;padding-top:0;">
            <div class="meta-item"><strong>Notification / Start</strong><span>${esc(e.timeline?.notificationDate || 'Cycle-based')}</span></div>
            <div class="meta-item"><strong>Last Date / Exam</strong><span>${esc(e.timeline?.applyEnd || e.timeline?.examDate || 'Check portal')}</span></div>
            <div class="meta-item"><strong>Pay Level</strong><span>${esc(e.salary?.payLevel || 'Per notice')}</span></div>
            <div class="meta-item"><strong>Estimated In-Hand</strong><span>${esc(e.salary?.inHandEstimate || 'Per notice')}</span></div>
          </div>
        </div>

        <div class="detail-section">
          <h4>Selection Process</h4>
          <div class="topic-pills">
            ${(e.selectionStages || []).map((st, idx) => `<span class="topic-pill">${idx + 1}. ${esc(st)}</span>`).join('')}
          </div>
        </div>

        ${(e.syllabus?.subjects || []).length ? `
          <div class="detail-section">
            <h4>Structured Syllabus Topics</h4>
            ${e.syllabus.subjects.map(s => `
              <div class="syllabus-group">
                <strong>${esc(s.name)}</strong>
                <div class="topic-pills">${(s.topics || []).map(t => `<span class="topic-pill">${esc(t)}</span>`).join('')}</div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div style="display:flex;flex-wrap:wrap;gap:8px;padding-top:8px;border-top:1px solid var(--border);">
          <button type="button" class="btn btn-primary" id="btn-ask-about-exam">${icons.bot} Ask Groq AI About This Exam</button>
          ${e.links?.applyUrl ? `<a class="btn" href="${esc(e.links.applyUrl)}" target="_blank" rel="noopener">Official Portal ${icons.external}</a>` : ''}
          ${e.govPrepLink ? `<a class="btn btn-emerald" href="${esc(e.govPrepLink)}" target="_blank" rel="noopener">Practice in GovPrep AI ${icons.external}</a>` : ''}
        </div>
      </aside>
    </div>
  `;
}

function renderChatWidget() {
  if (!state.chatOpen) return '';
  return `
    <section class="chat-panel" role="dialog" aria-label="ExamRadar Groq AI Mentor">
      <div class="chat-header">
        <div style="display:flex;align-items:center;gap:8px;">
          ${icons.bot}
          <div>
            <div style="font-weight:700;font-size:0.92rem;">ExamRadar Mentor (Groq AI)</div>
            <div style="font-size:0.7rem;opacity:0.85;">Reads strictly verified Knowledge files + your degree</div>
          </div>
        </div>
        <button type="button" class="icon-btn" id="btn-close-chat" style="background:rgba(255,255,255,0.15);border-color:transparent;color:#fff;" aria-label="Close chat">${icons.close}</button>
      </div>
      <div class="chat-messages" id="chat-messages">
        ${state.chatHistory.map(m => `<div class="chat-msg ${m.role}">${formatChatMarkdown(m.content)}</div>`).join('')}
        ${state.chatSending ? '<div class="chat-msg assistant">Reading matched Knowledge files...</div>' : ''}
      </div>
      <div class="chat-prompts">
        <button type="button" class="preset-pill" data-quick-chat="Which government tech exams fit my profile?">Tech Govt Options</button>
        <button type="button" class="preset-pill" data-quick-chat="Compare ISRO ICRB vs NIC Scientist-B in bullets">ISRO vs NIC</button>
        <button type="button" class="preset-pill" data-quick-chat="Explain SSC CGL eligibility &amp; pattern simply">SSC CGL Guide</button>
      </div>
      <form class="chat-form" id="chat-form">
        <input id="chat-input" type="text" placeholder="Ask about eligibility, dates, syllabus..." autocomplete="off" />
        <button type="submit" class="btn btn-primary" aria-label="Send message">${icons.send}</button>
      </form>
    </section>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <div class="brand-mark">${icons.radar}</div>
          <div>
            <div class="brand-title">ExamRadar AI</div>
            <div class="brand-sub">Qualification → Govt Exam Knowledge &amp; Automation</div>
          </div>
        </div>

        <nav class="nav-tabs" aria-label="Primary Views">
          <button type="button" class="nav-btn ${state.tab === 'radar' ? 'active' : ''}" data-tab="radar">${icons.radar} Eligible Radar</button>
          <button type="button" class="nav-btn ${state.tab === 'pipeline' ? 'active' : ''}" data-tab="pipeline">${icons.layers} Automation &amp; Knowledge</button>
          <button type="button" class="nav-btn ${state.tab === 'compare' ? 'active' : ''}" data-tab="compare">${icons.compare} Compare (${state.compareIds.length})</button>
        </nav>

        <div class="topbar-actions">
          <button type="button" class="btn btn-primary" id="btn-toggle-chat">${icons.bot} Groq AI Mentor</button>
        </div>
      </div>
    </header>

    <main class="container">
      ${state.tab === 'radar' ? renderRadarTab() : state.tab === 'pipeline' ? renderPipelineTab() : renderCompareTab()}
    </main>

    ${renderDrawer()}
    ${renderChatWidget()}
    ${state.toast ? `<div class="toast" role="status">${esc(state.toast)}</div>` : ''}
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      if (state.tab === 'pipeline') fetchLogs().then(render);
      render();
    });
  });

  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const p = btn.dataset.preset;
      if (p === 'btech_cs') state.profile = { ...state.profile, degree: 'btech', branch: 'cs', age: 23, percentage: '72' };
      if (p === 'bca') state.profile = { ...state.profile, degree: 'bca', branch: 'cs', age: 22, percentage: '68' };
      if (p === 'any_grad') state.profile = { ...state.profile, degree: 'any_graduate', branch: 'all', age: 25, percentage: '60' };
      if (p === 'diploma') state.profile = { ...state.profile, degree: 'diploma', branch: 'ee', age: 21, percentage: '70' };
      saveProfile(state.profile);
      await fetchExams();
      render();
    });
  });

  const bindProfileField = (id, key, transform = v => v) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', async () => {
      state.profile[key] = transform(el.value);
      saveProfile(state.profile);
      await fetchExams();
      render();
    });
  };
  bindProfileField('prof-degree', 'degree');
  bindProfileField('prof-branch', 'branch');
  bindProfileField('prof-age', 'age', v => Math.max(17, Math.min(50, Number(v) || 23)));
  bindProfileField('prof-cat', 'category');
  bindProfileField('prof-pct', 'percentage');

  document.querySelectorAll('[data-sector]').forEach(btn => {
    btn.addEventListener('click', async () => {
      state.profile.sector = btn.dataset.sector;
      saveProfile(state.profile);
      await fetchExams();
      render();
    });
  });

  const searchBox = document.getElementById('search-box');
  if (searchBox) {
    searchBox.addEventListener('input', () => {
      state.searchQuery = searchBox.value;
      render();
      const restored = document.getElementById('search-box');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }

  const toggleInel = document.getElementById('toggle-ineligible');
  if (toggleInel) {
    toggleInel.addEventListener('change', async () => {
      state.includeIneligible = toggleInel.checked;
      await fetchExams();
      render();
    });
  }

  document.querySelectorAll('[data-open-exam]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedExam = state.exams.find(e => e.id === btn.dataset.openExam) || null;
      render();
    });
  });

  document.querySelectorAll('[data-toggle-compare]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleCompare;
      if (state.compareIds.includes(id)) {
        state.compareIds = state.compareIds.filter(x => x !== id);
      } else {
        if (state.compareIds.length >= 3) state.compareIds.shift();
        state.compareIds.push(id);
      }
      render();
    });
  });

  const closeDrawerBtn = document.getElementById('btn-close-drawer');
  if (closeDrawerBtn) closeDrawerBtn.addEventListener('click', () => { state.selectedExam = null; render(); });
  const backdrop = document.getElementById('drawer-backdrop');
  if (backdrop) backdrop.addEventListener('click', ev => { if (ev.target === backdrop) { state.selectedExam = null; render(); } });

  const askExamBtn = document.getElementById('btn-ask-about-exam');
  if (askExamBtn && state.selectedExam) {
    askExamBtn.addEventListener('click', () => {
      state.chatOpen = true;
      const targetName = state.selectedExam.shortName || state.selectedExam.title;
      sendChatMessage(`Explain eligibility, timeline, and key syllabus points for ${targetName} based on my profile.`);
    });
  }

  const syncBtn = document.getElementById('btn-run-sync');
  if (syncBtn) syncBtn.addEventListener('click', triggerDailySync);

  const toggleChat = document.getElementById('btn-toggle-chat');
  if (toggleChat) toggleChat.addEventListener('click', () => { state.chatOpen = !state.chatOpen; render(); });
  const closeChat = document.getElementById('btn-close-chat');
  if (closeChat) closeChat.addEventListener('click', () => { state.chatOpen = false; render(); });

  document.querySelectorAll('[data-quick-chat]').forEach(btn => {
    btn.addEventListener('click', () => sendChatMessage(btn.dataset.quickChat));
  });

  const chatForm = document.getElementById('chat-form');
  if (chatForm) {
    chatForm.addEventListener('submit', ev => {
      ev.preventDefault();
      const input = document.getElementById('chat-input');
      if (input?.value) sendChatMessage(input.value);
    });
  }
}

(async () => {
  await Promise.all([fetchMeta(), fetchExams(), fetchLogs()]);
  render();
})();
