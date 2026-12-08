// Things that work without the Claude bridge: keyword scoring, simple form answers, search links.

const STOP = new Set('and or the a an of to in for with on at by from as is are be we you your our will this that senior junior lead contract contractor role job remote hybrid uk'.split(' '));

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function has(text, term) {
  const t = term.trim();
  if (!t) return false;
  return new RegExp(`(^|[^a-z0-9+#.])${esc(t.toLowerCase())}($|[^a-z0-9+#])`, 'i').test(text);
}

/** Skills for a CV: user-edited list, else Claude's summary, else nothing. */
export function cvSkills(cv) {
  if (cv.skills && cv.skills.length) return cv.skills;
  return (cv.summary && cv.summary.skills) || [];
}

export function cvTitles(cv) {
  return (cv.summary && cv.summary.primaryTitles) || cv.titles || [];
}

/** Score 0-100 by skill and title overlap. Returns {score, bestCvId, reason}. */
export function keywordScore(cvs, job) {
  const text = `${job.title || ''}\n${job.snippet || job.description || ''}`.toLowerCase();
  const title = (job.title || '').toLowerCase();
  let best = { score: 0, bestCvId: cvs[0]?.id || '', reason: 'No CV skills set' };
  for (const cv of cvs) {
    const skills = cvSkills(cv);
    const matched = skills.filter(s => has(text, s));
    const titleWords = new Set(cvTitles(cv).join(' ').toLowerCase().split(/[^a-z0-9+#.]+/).filter(w => w.length > 2 && !STOP.has(w)));
    const titleHits = [...titleWords].filter(w => has(title, w)).length;
    const score = Math.min(100, Math.min(30, titleHits * 15) + Math.min(70, matched.length * 10));
    if (score >= best.score) {
      best = {
        score,
        bestCvId: cv.id,
        reason: matched.length ? `Matches: ${matched.slice(0, 6).join(', ')}` : 'No listed skills found in the text',
      };
    }
  }
  return best;
}

/** Answers for common fields without AI. fields: from filler.collect(). */
export function localAnswers(fields, profile) {
  const full = `${profile.firstName} ${profile.lastName}`.trim();
  const rules = [
    [/first\s*name|given\s*name|forename/i, profile.firstName],
    [/last\s*name|surname|family\s*name/i, profile.lastName],
    [/full\s*name|^name$|your\s*name/i, full],
    [/e-?mail/i, profile.email],
    [/phone|mobile|telephone|tel\b/i, profile.phone],
    [/linked\s*in/i, profile.linkedin],
    [/website|portfolio|github|personal\s*url/i, profile.website],
    [/post\s*code|zip/i, profile.postcode],
    [/city|town|location|where.*(live|based)/i, profile.location],
    [/day\s*rate|daily\s*rate|rate\s*per\s*day|expected\s*rate/i, profile.dayRate],
    [/notice\s*period/i, profile.noticePeriod],
    [/availab|start\s*date|when\s*can\s*you\s*start/i, profile.availability],
  ];
  const out = [];
  for (const f of fields) {
    if (f.kind === 'file') {
      if (/cv|resume|résumé|curriculum/i.test(`${f.label} ${f.name}`) || fields.filter(x => x.kind === 'file').length === 1) {
        out.push({ fieldId: f.id, value: '__CV__', confidence: 'high', note: 'CV attached' });
      }
      continue;
    }
    if (!['text', 'email', 'tel', 'url', 'number', 'textarea'].includes(f.kind)) continue;
    const hay = `${f.label} ${f.name} ${f.placeholder}`;
    for (const [re, val] of rules) {
      if (re.test(hay) && val) {
        if (f.kind === 'textarea') break; // long answers are left to Claude / you
        out.push({ fieldId: f.id, value: String(val), confidence: 'high', note: 'From your profile' });
        break;
      }
    }
  }
  return out;
}

/** Job-board search URLs. Each item: {site, label, url, note}. */
export function searchLinks(keywords, prefs) {
  const kw = keywords.trim();
  const outsideOnly = prefs.ir35Filter === 'outside_only';
  const withIr = outsideOnly ? `"outside IR35" ${kw}` : kw;
  const loc = prefs.location || 'United Kingdom';
  const e = encodeURIComponent;
  const slug = s => s.toLowerCase().replace(/["']/g, '').replace(/[^a-z0-9+#]+/g, '-').replace(/^-|-$/g, '');
  const stepSlug = slug(outsideOnly ? `outside ir35 ${kw}` : kw);
  const all = {
    linkedin: { label: 'LinkedIn', url: `https://www.linkedin.com/jobs/search/?keywords=${e(withIr)}&location=${e(loc)}&f_JT=C&f_TPR=r604800${prefs.workingPattern === 'remote' ? '&f_WT=2' : ''}` },
    indeed: { label: 'Indeed UK', url: `https://uk.indeed.com/jobs?q=${e(withIr)}&l=${e(loc === 'United Kingdom' ? '' : loc)}&sc=0kf%3Ajt(contract)%3B&fromage=7` },
    reed: { label: 'Reed', url: `https://www.reed.co.uk/jobs/${stepSlug}-jobs?contract=True` },
    cwjobs: { label: 'CWJobs', url: `https://www.cwjobs.co.uk/jobs/contract/${stepSlug}` },
    totaljobs: { label: 'Totaljobs', url: `https://www.totaljobs.com/jobs/contract/${stepSlug}` },
    jobserve: { label: 'Jobserve', url: 'https://www.jobserve.com/gb/en/Job-Search/', note: 'Keywords copied: paste them into Jobserve\'s search box' },
  };
  return (prefs.sites || Object.keys(all)).filter(s => all[s]).map(s => ({ site: s, ...all[s] }));
}

export function ir35Allowed(status, filter) {
  if (filter === 'any') return true;
  if (filter === 'outside_only') return status === 'outside';
  return status !== 'inside'; // outside_or_unknown
}
