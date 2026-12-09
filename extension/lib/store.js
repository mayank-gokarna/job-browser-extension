// Storage + bridge client shared by the side panel and options page.

export const DEFAULT_SETTINGS = { bridgeUrl: 'http://127.0.0.1:8765', token: '' };

export const DEFAULT_PREFS = {
  ir35Filter: 'outside_or_unknown', // 'outside_only' | 'outside_or_unknown' | 'any'
  minDayRate: '',
  workingPattern: 'any',            // 'remote' | 'hybrid' | 'onsite' | 'any'
  location: 'United Kingdom',
  sites: ['linkedin', 'jobserve', 'cwjobs', 'totaljobs', 'reed', 'indeed'],
  overwriteFilled: false,
};

export const DEFAULT_PROFILE = {
  firstName: '', lastName: '', email: '', phone: '', location: '', postcode: '',
  linkedin: '', website: '', dayRate: '', minDayRate: '', availability: '', noticePeriod: '',
  rightToWork: '', securityClearance: '', ltdCompany: '', ltdCompanyName: '',
  willingToTravel: '', drivingLicence: '', eqDefault: 'Prefer not to say', extraNotes: '',
};

export async function get(key, def) {
  const r = await chrome.storage.local.get(key);
  if (r[key] === undefined) return structuredClone(def);
  if (def && typeof def === 'object' && !Array.isArray(def)) return { ...def, ...r[key] };
  return r[key];
}

export async function set(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export const getSettings = () => get('settings', DEFAULT_SETTINGS);
export const getPrefs = () => get('prefs', DEFAULT_PREFS);
export const getProfile = () => get('profile', DEFAULT_PROFILE);
export const getCvs = () => get('cvs', []);
export const getJobs = () => get('jobs', {});

export async function saveJob(job) {
  const jobs = await getJobs();
  jobs[job.key] = { ...(jobs[job.key] || {}), ...job, updatedAt: Date.now() };
  await set('jobs', jobs);
  return jobs[job.key];
}

/** Call the local VS Code bridge. */
export async function bridge(path, body) {
  const s = await getSettings();
  if (!s.token) throw new Error('Bridge token missing. Open Settings and paste the token from VS Code ("Job Bridge: Copy connection token").');
  let res;
  try {
    res = await fetch(s.bridgeUrl.replace(/\/$/, '') + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': s.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`Can't reach the bridge at ${s.bridgeUrl}. Make sure the bridge is running (Chromebook: keep the Linux terminal with "npm start -- --chromebook" open), then click "Save & test" in Settings.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Bridge error ${res.status}`);
  return data;
}

/** CV list for prompts: summaries only (cheap) or full text. */
export function cvsForPrompt(cvs, full) {
  return cvs.map(c => full
    ? { id: c.id, name: c.name, text: c.text }
    : { id: c.id, name: c.name, summary: c.summary || { summary: (c.text || '').slice(0, 2500) } });
}

export function prefsForPrompt(prefs, profile) {
  return {
    ir35: prefs.ir35Filter,
    minDayRate: prefs.minDayRate || profile.minDayRate || '',
    workingPattern: prefs.workingPattern,
    location: prefs.location,
    clearance: profile.securityClearance || '',
  };
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Stable key for a job URL so the same job is recognised across pages. */
export function jobKey(url) {
  try {
    const u = new URL(url);
    const h = u.hostname;
    if (h.includes('linkedin.')) {
      const id = u.searchParams.get('currentJobId') || (u.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/) || [])[1];
      if (id) return 'linkedin:' + id;
    }
    if (h.includes('indeed.')) {
      const id = u.searchParams.get('vjk') || u.searchParams.get('jk');
      if (id) return 'indeed:' + id;
    }
    if (h.includes('reed.co.uk')) {
      const id = (u.pathname.match(/\/jobs\/[^/]+\/(\d+)/) || [])[1];
      if (id) return 'reed:' + id;
    }
    if (h.includes('jobserve.')) {
      const id = u.searchParams.get('jid') || (u.pathname.match(/\/([A-F0-9]{16,})\.jsjob/i) || [])[1];
      if (id) return 'jobserve:' + id;
    }
    if (h.includes('cwjobs.') || h.includes('totaljobs.')) {
      const id = (u.pathname.match(/job(\d{6,})/) || [])[1];
      if (id) return 'stepstone:' + id;
    }
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}
