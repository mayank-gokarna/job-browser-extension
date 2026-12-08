// Reads job cards and job descriptions from job-board pages and shows IR35 / match badges.
// Runs automatically on the supported boards and is injected on demand on any other site.
(function () {
  if (window.__jhScanner) return;
  const IR35 = window.JH_IR35;

  const SITES = [
    {
      id: 'linkedin', host: /(^|\.)linkedin\.com$/,
      link: 'a[href*="/jobs/view/"]',
      card: 'li, .job-card-container, [data-job-id], .base-card',
      header: ['.job-details-jobs-unified-top-card__container--two-pane', '.jobs-unified-top-card', '.job-details-jobs-unified-top-card__primary-description-container', '.top-card-layout'],
      detail: ['.jobs-description__content', '#job-details', '.jobs-description', '.description__text', '.jobs-search__job-details--container'],
      title: ['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
      company: ['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
    },
    {
      id: 'indeed', host: /indeed\./,
      link: 'a[data-jk], a[href*="/rc/clk"], a[href*="viewjob"], a[href*="/pagead/clk"]',
      card: '.job_seen_beacon, .cardOutline, li',
      header: ['.jobsearch-HeaderContainer', '.jobsearch-InfoHeaderContainer'],
      detail: ['#jobDescriptionText', '.jobsearch-JobComponent-description'],
      title: ['[data-testid="jobsearch-JobInfoHeader-title"]', '.jobsearch-JobInfoHeader-title', 'h1'],
      company: ['[data-testid="inlineHeader-companyName"]', '[data-company-name]'],
    },
    {
      id: 'reed', host: /reed\.co\.uk$/,
      link: 'a[href*="/jobs/"]', linkTest: /\/jobs\/[^/?#]+\/\d+/,
      card: 'article, [data-qa="job-card"], [class*="job-card"]',
      header: ['[data-qa="job-details-header"]', 'header'],
      detail: ['[itemprop="description"]', '[data-qa="job-description"]', '[class*="job-description"]', '.description'],
      title: ['h1'],
      company: ['[itemprop="hiringOrganization"] [itemprop="name"]', '[data-qa="recruiter-name"]'],
    },
    {
      id: 'stepstone', host: /(cwjobs\.co\.uk|totaljobs\.com)$/,
      link: 'a[href*="/job/"]', linkTest: /\/job\/.*job\d{5,}/,
      card: 'article, [data-at="job-item"]',
      header: ['[data-at="job-ad-header"]', '[class*="job-ad-header"]'],
      detail: ['[data-at="job-ad-content"]', '[data-at="section-text-jobDescription-content"]', '[class*="job-ad-display"]', '[class*="JobDescription"]'],
      title: ['[data-at="header-job-title"]', 'h1'],
      company: ['[data-at="metadata-company-name"]', '[data-at="header-company-name"]'],
    },
    {
      id: 'jobserve', host: /jobserve\.com$/,
      link: '.jobItem a, a[href*=".jsjob"], a[href*="jid="], a[href*="/job/"]',
      card: '.jobItem, .newjobsum, li, article',
      header: ['#JobDetailHeader', '.jd_header'],
      detail: ['#md_skills', '#JobDetailPanel', '#jobdetail', '.jd_container', '[id*="JobDetail"]', '[class*="jobDetail"]'],
      title: ['#td_jobpositionlink', '#positiontitle', 'h1'],
      company: ['#td_posted_by', '.jd_company'],
    },
  ];

  const site = SITES.find(s => s.host.test(location.hostname)) || null;
  const cardsByUrl = new Map();

  // ---------- helpers ----------
  const txt = el => (el ? (el.innerText || el.textContent || '') : '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const firstLine = s => (s || '').split('\n').map(x => x.trim()).find(Boolean) || '';
  const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  function first(selectors) {
    for (const s of selectors || []) {
      const el = document.querySelector(s);
      if (el && txt(el).length > 0) return el;
    }
    return null;
  }

  const RATE_RE = /£\s?\d{2,4}(?:\.\d{2})?(?:\s?(?:-|–|to)\s?£?\s?\d{2,4}(?:\.\d{2})?)?\s*(?:per\s+day|\/\s?day|p\/?d\b|pd\b|a\s+day|daily|per\s+diem)/i;

  function canonical(href, a) {
    try {
      const u = new URL(href, location.href);
      if (/linkedin\./.test(u.hostname)) {
        const m = u.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/);
        const id = (m && m[1]) || u.searchParams.get('currentJobId');
        if (id) return `https://www.linkedin.com/jobs/view/${id}/`;
      }
      if (/indeed\./.test(u.hostname)) {
        const jk = u.searchParams.get('jk') || u.searchParams.get('vjk') || (a && a.dataset && a.dataset.jk);
        if (jk) return `${u.origin}/viewjob?jk=${jk}`;
      }
      u.hash = '';
      return u.href;
    } catch { return href; }
  }

  function findCard(a) {
    if (site) {
      const c = a.closest(site.card);
      if (c && txt(c).length < 3000) return c;
    }
    // Generic: climb until the block looks like a job card.
    let el = a;
    const linkHost = a.href.split('?')[0];
    for (let i = 0; i < 6 && el.parentElement; i++) {
      const p = el.parentElement;
      if (txt(p).length > 1500) break;
      // Stop before reaching a block that holds other jobs' links too.
      const others = [...p.querySelectorAll('a[href]')].some(x => x.href && x.href.split('?')[0] !== linkHost && /job|vacanc|position|career|contract|role/i.test(x.href));
      if (others) break;
      el = p;
      if (txt(el).length > 120) break;
    }
    return el;
  }

  // ---------- scanning ----------
  function scan() {
    cardsByUrl.clear();
    const sel = site ? site.link : 'a[href]';
    const anchors = [...document.querySelectorAll(sel)].filter(a => {
      if (!visible(a) || !a.href || a.href.startsWith('javascript')) return false;
      if (site) return !site.linkTest || site.linkTest.test(a.href);
      const t = txt(a);
      return t.length >= 8 && t.length <= 140 && /job|vacanc|position|career|contract|role/i.test(a.href);
    });
    const jobs = [];
    const seenCards = new Set();
    for (const a of anchors) {
      const url = canonical(a.href, a);
      if (cardsByUrl.has(url)) continue;
      const card = findCard(a);
      if (seenCards.has(card)) continue;
      seenCards.add(card);
      cardsByUrl.set(url, card);
      const text = txt(card);
      const title = firstLine(txt(a)) || firstLine(text);
      const ir = IR35.detect(text);
      jobs.push({
        url,
        title: title.slice(0, 160),
        snippet: text.slice(0, 1200),
        rate: (text.match(RATE_RE) || [''])[0],
        ir35: ir.status,
        ir35Evidence: ir.evidence,
      });
      if (jobs.length >= 60) break;
    }
    return { site: site ? site.id : 'generic', pageUrl: location.href, jobs };
  }

  function mainText() {
    const candidates = [...document.querySelectorAll('main, article, [role="main"], #content, .content')];
    let best = null;
    let len = 0;
    for (const c of candidates) {
      const l = txt(c).length;
      if (l > len) { best = c; len = l; }
    }
    return txt(best && len > 400 ? best : document.body);
  }

  function getJob() {
    const detailEl = site && first(site.detail);
    const headerEl = site && first(site.header);
    let description = detailEl ? txt(detailEl) : mainText();
    if (headerEl && !description.includes(txt(headerEl).slice(0, 60))) description = txt(headerEl) + '\n\n' + description;
    const titleEl = site && first(site.title);
    const companyEl = site && first(site.company);
    const ir = IR35.detect(description);
    return {
      url: canonical(location.href),
      pageUrl: location.href,
      site: site ? site.id : 'generic',
      title: firstLine(txt(titleEl)) || document.title,
      company: firstLine(txt(companyEl)),
      rate: (description.match(RATE_RE) || [''])[0],
      description: description.slice(0, 30000),
      ir35: ir.status,
      ir35Evidence: ir.evidence,
    };
  }

  // ---------- badges ----------
  const COLORS = { outside: '#0a7d3b', inside: '#b42318', unclear: '#b54708', unknown: '#667085' };

  function badge(text, color, title) {
    const s = document.createElement('span');
    s.textContent = text;
    if (title) s.title = title;
    s.style.cssText = `display:inline-block;margin:2px 4px 2px 0;padding:1px 7px;border-radius:10px;font:600 11px/16px system-ui,sans-serif;color:#fff;background:${color};`;
    return s;
  }

  function badgeBox(card) {
    let box = card.querySelector(':scope > .jh-badges');
    if (!box) {
      box = document.createElement('div');
      box.className = 'jh-badges';
      box.style.cssText = 'margin:4px 0;pointer-events:auto;';
      card.prepend(box);
    }
    return box;
  }

  function autoBadges() {
    if (!site) return;
    const { jobs } = scan();
    for (const j of jobs) {
      const card = cardsByUrl.get(j.url);
      if (!card || card.querySelector(':scope > .jh-badges [data-jh="ir35"]')) continue;
      const b = badge(IR35.LABEL[j.ir35], COLORS[j.ir35], j.ir35Evidence || 'No IR35 wording found in the card');
      b.dataset.jh = 'ir35';
      badgeBox(card).append(b);
      if (j.ir35 === 'inside') card.style.opacity = '0.5';
    }
  }

  /** results: { [url]: { score, ir35, reason } } */
  function annotate(results) {
    let n = 0;
    for (const [url, r] of Object.entries(results || {})) {
      const card = cardsByUrl.get(url);
      if (!card) continue;
      const box = badgeBox(card);
      box.querySelectorAll('[data-jh="score"]').forEach(e => e.remove());
      const color = r.score >= 75 ? '#0a7d3b' : r.score >= 55 ? '#b54708' : '#667085';
      const b = badge(`Match ${Math.round(r.score)}%`, color, r.reason || '');
      b.dataset.jh = 'score';
      box.prepend(b);
      if (r.ir35 && !box.querySelector('[data-jh="ir35"]')) {
        const i = badge(IR35.LABEL[r.ir35] || r.ir35, COLORS[r.ir35] || '#667085');
        i.dataset.jh = 'ir35';
        box.append(i);
      }
      n++;
    }
    return n;
  }

  window.__jhScanner = { scan, getJob, annotate };

  if (site) {
    let timer = null;
    const run = () => { clearTimeout(timer); timer = setTimeout(() => { try { autoBadges(); } catch (e) { /* page changed under us */ } }, 900); };
    run();
    new MutationObserver(muts => {
      // Ignore our own badge insertions.
      if (muts.every(m => [...m.addedNodes].every(n => n.nodeType === 1 && n.classList.contains('jh-badges')))) return;
      run();
    }).observe(document.body, { childList: true, subtree: true });
  }
})();
