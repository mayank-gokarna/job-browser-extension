// Reads application-form fields and fills them with the answers you approve.
// It never clicks Submit / Apply / Next: you review and submit yourself.
(function () {
  if (window.__jhFiller) return;

  const SKIP_TYPES = ['hidden', 'submit', 'button', 'image', 'reset', 'search', 'password'];
  const visible = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const clean = s => String(s || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();
  let counter = 0;

  function textOf(el) { return el ? clean(el.innerText || el.textContent) : ''; }

  function labelFor(el) {
    const parts = [];
    if (el.labels && el.labels.length) parts.push([...el.labels].map(textOf).join(' '));
    const lb = el.getAttribute('aria-labelledby');
    if (lb) parts.push(lb.split(/\s+/).map(id => textOf(document.getElementById(id))).join(' '));
    if (el.getAttribute('aria-label')) parts.push(el.getAttribute('aria-label'));
    let label = clean(parts.join(' '));
    if (!label) {
      // Fall back to nearby text (e.g. a <div> question above the input).
      let p = el.parentElement;
      for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
        const t = textOf(p).replace(clean(el.value), '').trim();
        if (t && t.length < 300) { label = t; break; }
      }
    }
    return label.slice(0, 300);
  }

  function groupQuestion(el) {
    const fs = el.closest('fieldset');
    if (fs) {
      const lg = fs.querySelector('legend');
      if (lg) return textOf(lg);
    }
    const rg = el.closest('[role="radiogroup"], [role="group"]');
    if (rg) {
      const lb = rg.getAttribute('aria-labelledby');
      if (lb) return lb.split(/\s+/).map(id => textOf(document.getElementById(id))).join(' ');
      if (rg.getAttribute('aria-label')) return rg.getAttribute('aria-label');
    }
    // Text of the nearest container that holds the whole group.
    let p = el.parentElement;
    for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
      const radios = p.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`);
      if (radios.length > 1) {
        const clone = p.cloneNode(true);
        clone.querySelectorAll('label, input').forEach(n => n.remove());
        const t = textOf(clone);
        if (t) return t.slice(0, 300);
      }
    }
    return labelFor(el);
  }

  function idFor(el) {
    if (!el.dataset.jhId) el.dataset.jhId = 'f' + (++counter);
    return el.dataset.jhId;
  }

  /** List the form fields on this page/frame. */
  function collect() {
    const fields = [];
    const radioGroups = new Set();
    const els = document.querySelectorAll('input, select, textarea');
    for (const el of els) {
      const type = (el.type || el.tagName).toLowerCase();
      if (SKIP_TYPES.includes(type) || el.disabled) continue;
      if (type !== 'file' && (!visible(el) || el.readOnly)) continue;
      // Ignore the site's own search boxes.
      if (el.closest('header, nav, [role="search"]') && !el.closest('form[action*="apply"], [class*="apply"]')) continue;

      if (type === 'radio') {
        const key = el.name || idFor(el);
        if (radioGroups.has(key)) continue;
        radioGroups.add(key);
        const group = el.name ? [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)] : [el];
        const checked = group.find(r => r.checked);
        fields.push({
          id: idFor(el), kind: 'radio', label: groupQuestion(el),
          options: group.map(r => labelFor(r) || r.value),
          required: group.some(r => r.required),
          current: checked ? (labelFor(checked) || checked.value) : '',
        });
        continue;
      }
      const f = {
        id: idFor(el),
        kind: el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : type,
        label: labelFor(el),
        name: el.name || el.id || '',
        placeholder: el.placeholder || '',
        required: !!el.required || el.getAttribute('aria-required') === 'true',
      };
      if (el.maxLength > 0) f.maxLength = el.maxLength;
      if (f.kind === 'select') {
        f.options = [...el.options].map(o => clean(o.text)).filter(t => t && !/^(select|choose|please select|--)/i.test(t));
        f.current = el.selectedIndex > 0 ? clean(el.options[el.selectedIndex].text) : '';
      } else if (type === 'checkbox') {
        f.current = el.checked ? 'true' : 'false';
      } else if (type === 'file') {
        f.accept = el.accept || '';
        f.current = el.files && el.files.length ? el.files[0].name : '';
      } else {
        f.current = el.value || '';
      }
      fields.push(f);
    }
    return { url: location.href, title: document.title, fields };
  }

  // ---------- filling ----------
  function setNative(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  const norm = s => clean(s).toLowerCase();
  function bestMatch(options, wanted) {
    const w = norm(wanted);
    if (!w) return -1;
    let i = options.findIndex(o => norm(o) === w);
    if (i < 0) i = options.findIndex(o => norm(o).startsWith(w) || w.startsWith(norm(o)) && norm(o).length > 1);
    if (i < 0) i = options.findIndex(o => norm(o).includes(w) || w.includes(norm(o)) && norm(o).length > 2);
    return i;
  }

  function mark(el, color, note) {
    el.style.outline = `2px solid ${color}`;
    el.style.outlineOffset = '1px';
    if (note) el.title = note;
  }

  function b64ToFile(file) {
    const bin = atob(file.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], file.fileName, { type: file.mime || 'application/octet-stream' });
  }

  /**
   * answers: [{fieldId, value, confidence, note}]
   * opts: { overwrite: bool, cvFile: {base64, fileName, mime} | null }
   */
  function fill(answers, opts = {}) {
    const report = { filled: 0, skipped: [], attention: [] };
    const COLORS = { high: '#12b76a', medium: '#f79009', low: '#f04438' };
    for (const a of answers || []) {
      const el = document.querySelector(`[data-jh-id="${a.fieldId}"]`);
      if (!el) continue;
      const type = (el.type || '').toLowerCase();
      const color = COLORS[a.confidence] || COLORS.medium;
      try {
        if (type === 'file') {
          if (a.value === '__CV__' && opts.cvFile) {
            const dt = new DataTransfer();
            dt.items.add(b64ToFile(opts.cvFile));
            el.files = dt.files;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            report.filled++;
            mark(el.closest('label, div') || el, COLORS.high, 'CV attached');
          }
          continue;
        }
        if (a.value === '' || a.value == null) {
          report.attention.push({ fieldId: a.fieldId, note: a.note || 'Needs your answer' });
          mark(el, COLORS.low, a.note || 'Needs your answer');
          continue;
        }
        if (type === 'radio') {
          const group = el.name ? [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)] : [el];
          const i = bestMatch(group.map(r => labelFor(r) || r.value), a.value);
          if (i < 0) { report.attention.push({ fieldId: a.fieldId, note: `No option matches "${a.value}"` }); continue; }
          if (!group[i].checked) group[i].click();
          mark(group[i].closest('label') || group[i], color, a.note);
          report.filled++;
          continue;
        }
        if (type === 'checkbox') {
          const want = /^(true|yes|1|checked)$/i.test(a.value);
          if (el.checked !== want) el.click();
          mark(el, color, a.note);
          report.filled++;
          continue;
        }
        if (el.tagName === 'SELECT') {
          const opts2 = [...el.options];
          const i = bestMatch(opts2.map(o => o.text), a.value);
          if (i < 0) { report.attention.push({ fieldId: a.fieldId, note: `No option matches "${a.value}"` }); mark(el, COLORS.low); continue; }
          setNative(el, opts2[i].value);
          mark(el, color, a.note);
          report.filled++;
          continue;
        }
        if (el.value && !opts.overwrite) { report.skipped.push(a.fieldId); continue; }
        el.focus();
        setNative(el, a.value);
        mark(el, color, a.note);
        report.filled++;
        if (a.confidence !== 'high') report.attention.push({ fieldId: a.fieldId, note: a.note || 'Check this answer' });
      } catch (e) {
        report.attention.push({ fieldId: a.fieldId, note: 'Could not fill: ' + e.message });
      }
    }
    if (window === window.top) showBanner(report);
    return report;
  }

  function showBanner(report) {
    document.getElementById('jh-banner')?.remove();
    const d = document.createElement('div');
    d.id = 'jh-banner';
    d.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:340px;padding:12px 14px;border-radius:10px;background:#101828;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3)';
    d.innerHTML = `<b>Job Hunter</b> filled ${report.filled} field(s).<br>` +
      `<span style="color:#fec84b">${report.attention.length} need checking</span> (red/amber outlines).<br>` +
      'Review everything, then press Submit yourself. <a href="#" style="color:#84caff;margin-left:6px">Dismiss</a>';
    d.querySelector('a').onclick = e => { e.preventDefault(); d.remove(); };
    document.documentElement.append(d);
  }

  window.__jhFiller = { collect, fill };
})();
