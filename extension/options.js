import { getSettings, getPrefs, getProfile, getCvs, set, bridge, esc, DEFAULT_PREFS } from './lib/store.js';
import { cvSkills } from './lib/local.js';

const $ = s => document.querySelector(s);
const SITES = { linkedin: 'LinkedIn', jobserve: 'Jobserve', cwjobs: 'CWJobs', totaljobs: 'Totaljobs', reed: 'Reed', indeed: 'Indeed UK' };
const msg = (el, text, ok = true) => { el.textContent = text; el.style.color = ok ? 'var(--ok)' : 'var(--bad)'; };

// ---------- bridge ----------
async function loadBridge() {
  const s = await getSettings();
  $('#bridgeUrl').value = s.bridgeUrl;
  $('#token').value = s.token;
}
$('#useChromebook').onclick = () => { $('#bridgeUrl').value = 'http://penguin.linux.test:8765'; };
// Addresses where the bridge may be reachable (Chromebook Linux, port forwarding, desktop).
const CANDIDATE_URLS = ['http://penguin.linux.test:8765', 'http://localhost:8765', 'http://127.0.0.1:8765'];

async function probe(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/health', { signal: ctrl.signal });
    return { reachable: true, status: r.status };
  } catch (e) {
    return { reachable: false, error: e.name === 'AbortError' ? 'timed out' : e.message };
  } finally { clearTimeout(t); }
}

$('#saveBridge').onclick = async () => {
  const token = $('#token').value.trim();
  const typed = $('#bridgeUrl').value.trim().replace(/\/$/, '') || 'http://127.0.0.1:8765';
  const urls = [typed, ...CANDIDATE_URLS.filter(u => u !== typed)];
  msg($('#bridgeMsg'), 'Looking for the bridge…');
  const tried = [];
  let found = null;
  for (const u of urls) {
    const r = await probe(u);
    tried.push(`${u}: ${r.reachable ? 'reachable' : r.error}`);
    if (r.reachable) { found = u; break; }
  }
  if (!found) {
    await set('settings', { bridgeUrl: typed, token });
    msg($('#bridgeMsg'), 'Bridge not found. Check that the bridge terminal is still running. On a Chromebook, also add port 8765 under Settings > Developers > Linux > Port forwarding.\nTried:\n' + tried.join('\n'), false);
    return;
  }
  $('#bridgeUrl').value = found;
  await set('settings', { bridgeUrl: found, token });
  try {
    const h = await bridge('/health');
    msg($('#bridgeMsg'), (h.claude ? `Connected at ${found}. ${h.claude}` : `Bridge found at ${found}, but it cannot run Claude Code. In the Linux terminal run \`claude\` once to log in, then restart the bridge.`), !!h.claude);
  } catch (e) { msg($('#bridgeMsg'), `Found the bridge at ${found}, but: ${e.message}`, false); }
};

// ---------- CVs ----------
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

$('#cvFile').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) {
    const el = $('#cvMsg');
    msg(el, `Reading ${file.name}… (with Claude this takes about 20-40s)`);
    const base64 = await fileToBase64(file);
    const cv = {
      id: 'cv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: file.name.replace(/\.[^.]+$/, ''),
      fileName: file.name, mime: file.type || '', data: base64,
      text: '', summary: null, skills: [], addedAt: Date.now(),
    };
    try {
      const r = await bridge('/cv/parse', { base64, fileName: file.name, mime: file.type });
      cv.text = r.text;
      cv.summary = r.summary;
      cv.skills = r.summary?.skills || [];
      await prefillProfile(r.summary);
      msg(el, `Added ${file.name}.`);
    } catch (err) {
      if (/\.(txt|md)$/i.test(file.name)) cv.text = await file.text();
      msg(el, `Added ${file.name}, but it was not analysed (${err.message}). Paste the CV text and key skills below.`, false);
    }
    const cvs = await getCvs();
    cvs.push(cv);
    await set('cvs', cvs);
    renderCvs();
  }
};

async function prefillProfile(summary) {
  if (!summary) return;
  const p = await getProfile();
  const [first, ...rest] = (summary.name || '').trim().split(/\s+/);
  const fill = (k, v) => { if (!p[k] && v) p[k] = v; };
  fill('firstName', first);
  fill('lastName', rest.join(' '));
  fill('email', summary.email);
  fill('phone', summary.phone);
  fill('location', summary.location);
  fill('linkedin', summary.linkedin);
  fill('securityClearance', summary.securityClearance);
  await set('profile', p);
  loadProfile();
}

async function renderCvs() {
  const cvs = await getCvs();
  $('#cvList').innerHTML = cvs.map(cv => `
    <div class="card" data-id="${esc(cv.id)}">
      <div class="top">
        <input type="text" class="name" value="${esc(cv.name)}" style="font-weight:600;max-width:60%">
        <div class="small muted">${esc(cv.fileName || 'pasted text')} · ${cv.text ? Math.round(cv.text.length / 100) / 10 + 'k chars' : '<b style="color:var(--bad)">no text</b>'}</div>
      </div>
      ${cv.summary?.headline ? `<div class="small" style="margin-top:6px">${esc(cv.summary.headline)}</div>` : ''}
      <label class="field"><span>Key skills (comma separated, used for keyword matching)</span><input type="text" class="skills" value="${esc(cvSkills(cv).join(', '))}"></label>
      ${cv.summary?.searchKeywords?.length ? `<div class="small muted">Search ideas: ${cv.summary.searchKeywords.map(esc).join(' · ')}</div>` : ''}
      <details ${cv.text ? '' : 'open'}><summary class="small">CV text</summary><textarea class="text" style="min-height:160px">${esc(cv.text)}</textarea></details>
      <div class="row">
        <button class="btn save">Save</button>
        <button class="btn reanalyse">Re-analyse with Claude</button>
        <button class="btn del">Delete</button>
        <span class="small m"></span>
      </div>
    </div>`).join('') || '<div class="muted small">No CVs yet.</div>';

  $('#cvList').querySelectorAll('.card').forEach(card => {
    const id = card.dataset.id;
    const m = card.querySelector('.m');
    const update = async patch => {
      const all = await getCvs();
      const i = all.findIndex(c => c.id === id);
      all[i] = { ...all[i], ...patch };
      await set('cvs', all);
      return all[i];
    };
    card.querySelector('.save').onclick = async () => {
      await update({
        name: card.querySelector('.name').value.trim(),
        skills: card.querySelector('.skills').value.split(',').map(s => s.trim()).filter(Boolean),
        text: card.querySelector('.text').value,
      });
      msg(m, 'Saved');
    };
    card.querySelector('.reanalyse').onclick = async () => {
      msg(m, 'Analysing…');
      try {
        const text = card.querySelector('.text').value;
        const r = await bridge('/cv/parse', { base64: btoa(unescape(encodeURIComponent(text))), fileName: 'cv.txt', mime: 'text/plain' });
        await update({ text: r.text, summary: r.summary, skills: r.summary?.skills || [] });
        await prefillProfile(r.summary);
        renderCvs();
      } catch (e) { msg(m, e.message, false); }
    };
    card.querySelector('.del').onclick = async () => {
      if (!confirm('Delete this CV?')) return;
      await set('cvs', (await getCvs()).filter(c => c.id !== id));
      renderCvs();
    };
  });
}

// ---------- profile ----------
async function loadProfile() {
  const p = await getProfile();
  for (const el of $('#profileForm').elements) if (el.name) el.value = p[el.name] ?? '';
}
$('#saveProfile').onclick = async () => {
  const p = await getProfile();
  for (const el of $('#profileForm').elements) if (el.name) p[el.name] = el.value.trim();
  await set('profile', p);
  msg($('#profileMsg'), 'Saved');
};

// ---------- prefs ----------
async function loadPrefs() {
  const p = await getPrefs();
  $('#ir35Filter').value = p.ir35Filter;
  $('#workingPattern').value = p.workingPattern;
  $('#prefLocation').value = p.location;
  $('#prefMinRate').value = p.minDayRate;
  $('#siteBoxes').innerHTML = Object.entries(SITES).map(([k, v]) =>
    `<label class="small"><input type="checkbox" value="${k}" ${p.sites.includes(k) ? 'checked' : ''}> ${v}</label>`).join('');
}
$('#savePrefs').onclick = async () => {
  const p = { ...DEFAULT_PREFS, ...(await getPrefs()) };
  p.ir35Filter = $('#ir35Filter').value;
  p.workingPattern = $('#workingPattern').value;
  p.location = $('#prefLocation').value.trim();
  p.minDayRate = $('#prefMinRate').value.trim();
  p.sites = [...$('#siteBoxes').querySelectorAll('input:checked')].map(i => i.value);
  await set('prefs', p);
  msg($('#prefsMsg'), 'Saved');
};

$('#clearJobs').onclick = async () => {
  if (confirm('Remove all tracked jobs?')) { await set('jobs', {}); await set('currentJobKey', null); }
};

loadBridge();
renderCvs();
loadProfile();
loadPrefs();
