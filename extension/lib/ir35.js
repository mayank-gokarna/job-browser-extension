// Fast local IR35 detection (no AI). Shared by content scripts and extension pages.
(function (g) {
  if (g.JH_IR35) return;
  const IR = 'ir\\s?-?\\s?35';
  const OUTSIDE = [
    new RegExp(`\\boutside\\s+(?:of\\s+)?(?:the\\s+)?${IR}\\b`, 'i'),
    new RegExp(`\\b${IR}\\s*(?:status|determination|position)?\\s*[:\\-–(]?\\s*outside\\b`, 'i'),
    new RegExp(`\\bnot\\s+(?:caught\\s+by|within|subject\\s+to)\\s+${IR}\\b`, 'i'),
    new RegExp(`\\b${IR}\\s*-?\\s*exempt\\b`, 'i'),
  ];
  const INSIDE = [
    new RegExp(`\\binside\\s+(?:of\\s+)?(?:the\\s+)?${IR}\\b`, 'i'),
    new RegExp(`\\b${IR}\\s*(?:status|determination|position)?\\s*[:\\-–(]?\\s*inside\\b`, 'i'),
    new RegExp(`\\b(?:caught\\s+by|within)\\s+${IR}\\b`, 'i'),
    /\bdeemed\s+employment\b/i,
    /\bumbrella\s+(?:company\s+)?only\b/i,
    /\b(?:paye|payroll)\s+(?:via|through)\s+(?:an?\s+)?umbrella\b/i,
    /\bmust\s+(?:work|engage|be\s+paid)\s+(?:via|through)\s+(?:an?\s+)?umbrella\b/i,
  ];
  const UNCLEAR = [
    new RegExp(`\\b${IR}\\s*(?:status)?\\s*[:\\-–(]?\\s*(?:tbc|tbd|to\\s+be\\s+(?:confirmed|determined)|pending|undetermined)\\b`, 'i'),
    new RegExp(`\\b(?:inside\\s+(?:or|/)\\s+outside|outside\\s+(?:or|/)\\s+inside)\\s+(?:of\\s+)?${IR}\\b`, 'i'),
  ];

  function find(list, t) {
    for (const re of list) {
      const m = t.match(re);
      if (m) return m[0];
    }
    return null;
  }

  /** @returns {{status:'outside'|'inside'|'unclear'|'unknown', evidence:string}} */
  function detect(text) {
    const t = String(text || '').replace(/\s+/g, ' ');
    const u = find(UNCLEAR, t);
    if (u) return { status: 'unclear', evidence: u };
    const o = find(OUTSIDE, t);
    const i = find(INSIDE, t);
    if (o && i) return { status: 'unclear', evidence: `${o} / ${i}` };
    if (o) return { status: 'outside', evidence: o };
    if (i) return { status: 'inside', evidence: i };
    return { status: 'unknown', evidence: '' };
  }

  const LABEL = { outside: 'Outside IR35', inside: 'Inside IR35', unclear: 'IR35 unclear', unknown: 'IR35 not stated' };
  g.JH_IR35 = { detect, LABEL };
})(typeof window !== 'undefined' ? window : self);
