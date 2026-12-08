import {
  getSettings, getPrefs, set, getProfile, getCvs, getJobs, saveJob, bridge,
  cvsForPrompt, prefsForPrompt, esc, jobKey,
} from './lib/store.js';
import { keywordScore, localAnswers, searchLinks, ir35Allowed } from './lib/local.js';

const $ = s => document.querySelector(s);
const IR_LABEL = { outside: 'Outside IR35', inside: 'Inside IR35', unclear: 'IR35 unclear', unknown: 'IR35 not stated' };
const irBadge = s => `<span class="badge b-${esc(s || 'unknown')}">${esc(IR_LABEL[s] || 'IR35 ?')}</span>`;
const scoreCls = n => (n >= 75 ? 's-hi' : n >= 55 ? 's-mid' : 's-lo');

let bridgeOk = false;
let lastRanked = [];
let currentJob = null;   // last analysed job (stored)

// ---------- generic helpers ----------
function status(el, msg, kind = '') {
  el.innerHTML = msg ? `<div class="status ${kind}">${msg}</div>` : '';
}
const busy = msg => `<span class="spinner"></span>${esc(msg)}`;

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!t || !/^https?:/.test(t.url || '')) throw new Error('Switch to a job site tab first (this page cannot be read).');
  return t;
}

async function ensureScanner(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/ir35.js', 'content/scanner.js'] });
}

async function inTab(tabId, func, args = []) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return r?.result;
}

async function checkBridge() {
  const el = $('#bridgeState');
  try {
    const h = await bridge('/health');
    bridgeOk = true;
    el.innerHTML = `<span class="dot on"></span>Claude ${h.claude ? 'ready' : '(CLI not found)'}`;
    el.title = h.claude ? `Bridge connected: ${h.claude}` : 'Bridge is running but cannot find the Claude Code CLI';
    if (!h.claude) bridgeOk = false;
  } catch (e) {
    bridgeOk = false;
    el.innerHTML = '<span class="dot off"></span>keyword mode';
    el.title = e.message + '\nWithout the bridge, matching uses keywords only.';
  }
}

// ---------- tabs ----------
document.querySelectorAll('nav.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(name) {
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('section.pane').forEach(p => p.classList.toggle('on', p.id === 'tab-' + name));
  if (name === 'tracker') renderTracker();
  if (name === 'apply') renderApply();
}
$('#openSettings').onclick = () => chrome.runtime.openOptionsPage();
document.querySelectorAll('[data-open-settings]').forEach(b => (b.onclick = () => chrome.runtime.openOptionsPage()));

// ---------- FIND ----------
async function initFind() {
  const [cvs, prefs] = await Promise.all([getCvs(), getPrefs()]);
  $('#noCv').hidden = cvs.length > 0;
  $('#ir35Filter').value = prefs.ir35Filter;
  const kws = [...new Set(cvs.flatMap(c => c.summary?.searchKeywords || c.summary?.primaryTitles || []))].slice(0, 10);
  if (!$('#keywords').value && kws[0]) $('#keywords').value = kws[0];
  $('#kwChips').innerHTML = kws.map(k => `<span class="chip">${esc(k)}</span>`).join('');
  $('#kwChips').querySelectorAll('.chip').forEach(c => (c.onclick = () => ($('#keywords').value = c.textContent)));
}

$('#ir35Filter').onchange = async () => {
  const prefs = await getPrefs();
  prefs.ir35Filter = $('#ir35Filter').value;
  await set('prefs', prefs);
  if (lastRanked.length) renderScan(lastRanked);
};

$('#openSearches').onclick = async () => {
  const kw = $('#keywords').value.trim();
  if (!kw) return status($('#searchNote'), 'Enter keywords first.', 'err');
  const prefs = await getPrefs();
  const links = searchLinks(kw, prefs);
  for (const l of links) await chrome.tabs.create({ url: l.url, active: false });
  const notes = links.filter(l => l.note).map(l => `${l.label}: ${l.note}`);
  if (notes.length) await navigator.clipboard.writeText(kw).catch(() => {});
  $('#searchNote').textContent = `Opened ${links.length} searches in background tabs. ${notes.join(' ')} Go to each tab and press "Scan & rank this page".`;
};

$('#scanPage').onclick = async () => {
  const out = $('#scanStatus');
  try {
    const cvs = await getCvs();
    if (!cvs.length) throw new Error('Add at least one CV in Settings first.');
    const tab = await activeTab();
    status(out, busy('Reading job listings…'));
    await ensureScanner(tab.id);
    const page = await inTab(tab.id, () => window.__jhScanner.scan());
    if (!page?.jobs?.length) throw new Error('No job listings found on this page. Try a search results page, or open one advert and use "This job".');

    let ranked;
    if (bridgeOk) {
      status(out, busy(`Asking Claude to rank ${page.jobs.length} jobs… (about 20-60s)`));
      const [prefs, profile] = await Promise.all([getPrefs(), getProfile()]);
      const jobs = page.jobs.map((j, i) => ({ id: String(i), ...j }));
      try {
        const { results } = await bridge('/jobs/triage', { cvs: cvsForPrompt(cvs, false), jobs, prefs: prefsForPrompt(prefs, profile) });
        const byId = Object.fromEntries(results.map(r => [r.id, r]));
        ranked = jobs.map(j => {
          const r = byId[j.id] || keywordScore(cvs, j);
          // A clear local IR35 match beats the model's guess from a short snippet.
          const ir35 = j.ir35 !== 'unknown' ? j.ir35 : (r.ir35 || 'unknown');
          return { ...j, score: r.score, reason: r.reason, bestCvId: r.bestCvId, rate: j.rate || r.dayRate || '', ir35, by: r.ir35 !== undefined ? 'claude' : 'keywords' };
        });
      } catch (e) {
        status(out, `Claude ranking failed (${esc(e.message)}). Using keyword matching instead.`, 'err');
        ranked = page.jobs.map(j => ({ ...j, ...keywordScore(cvs, j), by: 'keywords' }));
      }
    } else {
      ranked = page.jobs.map(j => ({ ...j, ...keywordScore(cvs, j), by: 'keywords' }));
    }
    ranked.sort((a, b) => b.score - a.score);
    lastRanked = ranked;
    await inTab(tab.id, map => window.__jhScanner.annotate(map), [Object.fromEntries(ranked.map(r => [r.url, { score: r.score, ir35: r.ir35, reason: r.reason }]))]);
    if (!out.querySelector('.err')) status(out, '');
    renderScan(ranked);
  } catch (e) {
    status(out, esc(e.message), 'err');
  }
};

async function renderScan(ranked) {
  const [prefs, cvs] = await Promise.all([getPrefs(), getCvs()]);
  const cvName = id => cvs.find(c => c.id === id)?.name || '';
  const shown = ranked.filter(r => ir35Allowed(r.ir35, prefs.ir35Filter));
  const hidden = ranked.length - shown.length;
  $('#openTop').disabled = !shown.length;
  $('#scanResults').innerHTML =
    `<div class="small muted">${shown.length} shown${hidden ? `, ${hidden} hidden by IR35 filter` : ''} · ranked by ${ranked[0]?.by === 'claude' ? 'Claude' : 'keywords'}</div>` +
    shown.map((r, i) => `
      <div class="card">
        <div class="top">
          <div>
            <a class="title" href="${esc(r.url)}" data-i="${i}">${esc(r.title)}</a>
            <div class="small">${irBadge(r.ir35)} ${r.rate ? esc(r.rate) : ''}</div>
          </div>
          <div class="score ${scoreCls(r.score)}">${Math.round(r.score)}%</div>
        </div>
        <div class="small muted">${esc(r.reason || '')}${r.bestCvId && cvs.length > 1 ? ` · CV: ${esc(cvName(r.bestCvId))}` : ''}</div>
      </div>`).join('');
  $('#scanResults').querySelectorAll('a[data-i]').forEach(a => {
    a.onclick = e => { e.preventDefault(); chrome.tabs.create({ url: a.href }); };
  });
  $('#openTop').onclick = () => shown.slice(0, 5).forEach(r => chrome.tabs.create({ url: r.url, active: false }));
}

// ---------- THIS JOB ----------
$('#analyse').onclick = async () => {
  const out = $('#jobStatus');
  $('#coverBox').hidden = true;
  try {
    const cvs = await getCvs();
    if (!cvs.length) throw new Error('Add at least one CV in Settings first.');
    const tab = await activeTab();
    status(out, busy('Reading the job advert…'));
    await ensureScanner(tab.id);
    const job = await inTab(tab.id, () => window.__jhScanner.getJob());
    if (!job || (job.description || '').length < 200) throw new Error('Could not find a job description on this page.');
    job.key = jobKey(job.url);
    renderJobQuick(job);

    let analysis;
    if (bridgeOk) {
      status(out, busy('Claude is analysing the fit… (about 20-60s)'));
      const [prefs, profile] = await Promise.all([getPrefs(), getProfile()]);
      analysis = await bridge('/jobs/analyse', { cvs: cvsForPrompt(cvs, true), job, prefs: prefsForPrompt(prefs, profile) });
      analysis.by = 'claude';
      if (job.ir35 !== 'unknown' && analysis.ir35?.status === 'unknown') analysis.ir35 = { status: job.ir35, evidence: job.ir35Evidence };
    } else {
      const k = keywordScore(cvs, job);
      analysis = { by: 'keywords', score: k.score, bestCvId: k.bestCvId, summary: k.reason, ir35: { status: job.ir35, evidence: job.ir35Evidence || 'not stated' } };
    }
    const existing = (await getJobs())[job.key];
    currentJob = await saveJob({
      key: job.key, url: job.url, title: job.title, company: job.company || analysis.company || '',
      rate: job.rate || analysis.dayRate || '', description: job.description, site: job.site,
      ir35: analysis.ir35?.status || job.ir35, score: analysis.score, bestCvId: analysis.bestCvId,
      analysis, status: existing?.status || 'analysed', addedAt: existing?.addedAt || Date.now(),
    });
    await set('currentJobKey', currentJob.key);
    status(out, '');
    renderAnalysis(currentJob);
    $('#coverBtn').disabled = !bridgeOk;
  } catch (e) {
    status(out, esc(e.message), 'err');
  }
};

function renderJobQuick(job) {
  $('#jobResult').innerHTML = `<div class="card"><div class="title">${esc(job.title)}</div>
    <div class="small">${esc(job.company || '')} ${irBadge(job.ir35)} ${esc(job.rate || '')}</div>
    ${job.ir35Evidence ? `<div class="small muted">“${esc(job.ir35Evidence)}”</div>` : ''}</div>`;
}

async function renderAnalysis(job) {
  const a = job.analysis || {};
  const cvs = await getCvs();
  const cvName = cvs.find(c => c.id === a.bestCvId)?.name || '';
  const list = (title, arr) => (arr && arr.length ? `<h2>${title}</h2><ul class="tight">${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
  $('#jobResult').innerHTML = `
    <div class="card">
      <div class="top">
        <div><div class="title">${esc(job.title)}</div>
          <div class="small">${esc(job.company || '')} ${irBadge(job.ir35)} ${esc(job.rate || '')}</div></div>
        <div class="score ${scoreCls(a.score)}">${Math.round(a.score || 0)}%</div>
      </div>
      <div class="small muted">IR35 evidence: “${esc(a.ir35?.evidence || 'not stated')}”</div>
      ${a.isContract === false ? '<div class="small" style="color:var(--bad)">This looks like a permanent role, not a contract.</div>' : ''}
      ${[a.workingPattern, a.duration, a.location, a.clearanceRequired && 'Clearance: ' + a.clearanceRequired].filter(Boolean).map(esc).join(' · ')}
    </div>
    <div class="status">${esc(a.summary || '')}${cvName ? `\n\nBest CV: ${esc(cvName)}${a.bestCvReason ? ' (' + esc(a.bestCvReason) + ')' : ''}` : ''}</div>
    ${a.mustHaves?.length ? `<h2>Key requirements</h2><table>${a.mustHaves.map(m => `<tr><td class="met-${esc(m.met)}">${m.met === 'yes' ? '✓' : m.met === 'partly' ? '~' : '✗'}</td><td>${esc(m.requirement)}<div class="small muted">${esc(m.evidence)}</div></td></tr>`).join('')}</table>` : ''}
    ${list('Strengths', a.strengths)}${list('Gaps', a.gaps)}${list('Red flags', a.redFlags)}${list('Tailor your CV', a.tailoringTips)}
    ${a.by === 'keywords' ? '<div class="small muted">Keyword mode: start the Claude bridge for a full analysis.</div>' : ''}
    <div class="row"><button class="btn primary" id="goApply">Apply with this job →</button></div>`;
  $('#goApply').onclick = () => showTab('apply');
}

$('#coverBtn').onclick = async () => {
  const out = $('#jobStatus');
  if (!currentJob) return;
  try {
    status(out, busy('Writing a cover note…'));
    const [profile, cvs] = await Promise.all([getProfile(), getCvs()]);
    const cv = cvs.find(c => c.id === currentJob.bestCvId) || cvs[0];
    const r = await bridge('/cover-letter', { profile, cv: { text: cv.text }, job: currentJob });
    $('#coverText').value = (r.subject ? `Subject: ${r.subject}\n\n` : '') + r.text;
    $('#coverBox').hidden = false;
    await saveJob({ key: currentJob.key, coverNote: $('#coverText').value });
    status(out, '');
  } catch (e) { status(out, esc(e.message), 'err'); }
};
$('#copyCover').onclick = () => navigator.clipboard.writeText($('#coverText').value);

// ---------- APPLY ----------
async function renderApply() {
  const [cvs, jobs, key] = await Promise.all([getCvs(), getJobs(), chrome.storage.local.get('currentJobKey')]);
  currentJob = jobs[key.currentJobKey] || currentJob;
  $('#cvSelect').innerHTML = cvs.map(c => `<option value="${esc(c.id)}">${esc(c.name)}${c.data ? '' : ' (no file to attach)'}</option>`).join('');
  if (currentJob?.bestCvId && cvs.some(c => c.id === currentJob.bestCvId)) $('#cvSelect').value = currentJob.bestCvId;
  $('#overwrite').checked = (await getPrefs()).overwriteFilled;
  $('#applyingFor').innerHTML = currentJob
    ? `Applying for: <b>${esc(currentJob.title)}</b> ${esc(currentJob.company || '')} ${irBadge(currentJob.ir35)} <button class="link" id="clearJob">clear</button>`
    : 'No job selected. Analyse a job first so answers can be tailored to it (optional).';
  $('#clearJob')?.addEventListener('click', async () => { currentJob = null; await set('currentJobKey', null); renderApply(); });
}

$('#fillForm').onclick = async () => {
  const out = $('#fillStatus');
  $('#fillReport').innerHTML = '';
  try {
    const tab = await activeTab();
    const [cvs, profile, prefs] = await Promise.all([getCvs(), getProfile(), getPrefs()]);
    const cv = cvs.find(c => c.id === $('#cvSelect').value) || cvs[0];
    if (!cv) throw new Error('Add a CV in Settings first.');
    prefs.overwriteFilled = $('#overwrite').checked;
    await set('prefs', prefs);

    status(out, busy('Reading the form…'));
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content/filler.js'] });
    const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => window.__jhFiller ? window.__jhFiller.collect() : null });
    // Give every field a tab-wide id: "<frameId>:<fieldId>".
    const all = [];
    for (const f of frames) for (const fld of f.result?.fields || []) all.push({ ...fld, id: `${f.frameId}:${fld.id}` });
    if (!all.length) throw new Error('No form fields found. Open the application form (click Apply / Easy Apply) first.');

    const answers = localAnswers(all, profile);
    const done = new Set(answers.map(a => a.fieldId));
    const rest = all.filter(f => !done.has(f.id) && f.kind !== 'file' && (prefs.overwriteFilled || !f.current || f.kind === 'radio' || f.kind === 'checkbox' || f.kind === 'select'));

    if (rest.length && bridgeOk) {
      status(out, busy(`Claude is answering ${rest.length} question(s)…`));
      const r = await bridge('/form/answer', { profile, cv: { text: cv.text }, job: currentJob || null, fields: rest.map(({ current, ...f }) => ({ ...f, current })) });
      for (const a of r.answers || []) if (!done.has(a.fieldId)) answers.push(a);
    } else if (rest.length) {
      for (const f of rest) if (f.required) answers.push({ fieldId: f.id, value: '', confidence: 'low', note: 'Start the Claude bridge to answer this, or fill it yourself' });
    }

    status(out, busy('Filling…'));
    const cvFile = cv.data ? { base64: cv.data, fileName: cv.fileName, mime: cv.mime } : null;
    const byFrame = {};
    for (const a of answers) {
      const [fid, local] = a.fieldId.split(':');
      (byFrame[fid] ||= []).push({ ...a, fieldId: local });
    }
    let filled = 0;
    const attention = [];
    const labelOf = id => all.find(f => f.id === id)?.label || id;
    for (const [fid, list] of Object.entries(byFrame)) {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [Number(fid)] },
        func: (ans, opts) => window.__jhFiller.fill(ans, opts),
        args: [list, { overwrite: prefs.overwriteFilled, cvFile }],
      });
      filled += res?.result?.filled || 0;
      for (const a of res?.result?.attention || []) attention.push({ label: labelOf(`${fid}:${a.fieldId}`), note: a.note });
    }
    // Required fields nobody answered.
    for (const f of all) {
      if (f.required && !f.current && !answers.some(a => a.fieldId === f.id) && f.kind !== 'file') attention.push({ label: f.label || f.name, note: 'Required: not filled' });
    }
    status(out, `Filled ${filled} field(s). Check everything (green = from your profile/CV, amber = check, red = needs you), then press Submit yourself.`, 'ok');
    $('#fillReport').innerHTML = attention.length
      ? `<h2>Needs your attention (${attention.length})</h2><ul class="tight">${attention.map(a => `<li><b>${esc(a.label)}</b><div class="small muted">${esc(a.note)}</div></li>`).join('')}</ul>`
      : '';
    if (!cvFile && all.some(f => f.kind === 'file')) $('#fillReport').innerHTML += '<div class="status small">This CV has no file stored, so it could not be attached. Upload the file in Settings.</div>';
  } catch (e) {
    status(out, esc(e.message), 'err');
  }
};

$('#markApplied').onclick = async () => {
  const out = $('#fillStatus');
  let job = currentJob;
  if (!job) {
    try {
      const tab = await activeTab();
      job = { key: jobKey(tab.url), url: tab.url, title: tab.title, ir35: 'unknown', addedAt: Date.now() };
    } catch (e) { return status(out, esc(e.message), 'err'); }
  }
  const cvs = await getCvs();
  const cv = cvs.find(c => c.id === $('#cvSelect').value);
  currentJob = await saveJob({ ...job, status: 'applied', appliedAt: Date.now(), cvUsed: cv?.name || '' });
  status(out, `Marked “${esc(currentJob.title)}” as applied.`, 'ok');
};

// ---------- TRACKER ----------
async function renderTracker() {
  const jobs = Object.values(await getJobs()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const f = $('#trackFilter').value;
  const list = jobs.filter(j => !f || j.status === f);
  const opts = ['analysed', 'applied', 'interview', 'offer', 'rejected', 'skipped'];
  $('#trackerList').innerHTML = list.length ? list.map(j => `
    <div class="card" data-key="${esc(j.key)}">
      <div class="top">
        <div><a class="title" href="${esc(j.url)}" target="_blank">${esc(j.title)}</a>
          <div class="small">${esc(j.company || '')} ${irBadge(j.ir35)} ${esc(j.rate || '')}</div></div>
        <div class="score ${scoreCls(j.score || 0)}">${j.score != null ? Math.round(j.score) + '%' : ''}</div>
      </div>
      <div class="row small">
        <select class="st" style="width:auto">${opts.map(o => `<option ${o === j.status ? 'selected' : ''}>${o}</option>`).join('')}</select>
        ${j.appliedAt ? `<span class="muted">applied ${new Date(j.appliedAt).toLocaleDateString()}${j.cvUsed ? ' · ' + esc(j.cvUsed) : ''}</span>` : ''}
        <button class="link del">remove</button>
      </div>
    </div>`).join('') : '<div class="muted">Nothing here yet. Analyse a job to add it.</div>';
  $('#trackerList').querySelectorAll('.card').forEach(card => {
    const key = card.dataset.key;
    card.querySelector('.st').onchange = async e => { await saveJob({ key, status: e.target.value }); };
    card.querySelector('.del').onclick = async () => {
      const all = await getJobs();
      delete all[key];
      await set('jobs', all);
      renderTracker();
    };
  });
}
$('#trackFilter').onchange = renderTracker;

$('#exportCsv').onclick = async () => {
  const jobs = Object.values(await getJobs());
  const cols = ['title', 'company', 'url', 'ir35', 'rate', 'score', 'status', 'cvUsed', 'addedAt', 'appliedAt'];
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const fmt = (c, v) => (/At$/.test(c) && v ? new Date(v).toISOString().slice(0, 10) : v);
  const csv = [cols.join(','), ...jobs.map(j => cols.map(c => cell(fmt(c, j[c]))).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `job-applications-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ---------- init ----------
chrome.storage.onChanged.addListener(ch => {
  if (ch.cvs || ch.settings) { initFind(); checkBridge(); }
});
initFind();
checkBridge();
setInterval(checkBridge, 30000);
(async () => {
  const { currentJobKey } = await chrome.storage.local.get('currentJobKey');
  if (currentJobKey) {
    currentJob = (await getJobs())[currentJobKey] || null;
    if (currentJob?.analysis) { renderAnalysis(currentJob); $('#coverBtn').disabled = false; }
  }
})();
