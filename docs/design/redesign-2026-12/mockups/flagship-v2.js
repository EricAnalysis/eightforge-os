(function () {
  // Finding-specific typed dispositions — NEVER generic financial options on unrelated findings!
  const FINDINGS = [
    {
      id: '409', badge: 'Blocker', bCls: 'pill-crit', dot: 'dot-crit',
      metric: '$3,905.00', mColor: 'var(--crit-fg)',
      title: 'Conditional Amendment Rate Unsubstantiated', sub: 'Invoice #2026-002 · Line 6A', right: 'Open',
      rule: 'RULE: CROSS_DOC_CONDITIONAL_RATE_04',
      headline: 'Line 6A bills conditional $21.25/CYD rate without mandatory GPS haul-distance evidence',
      deltaK: 'EXPOSURE DELTA', deltaV: '$3,905.00',
      cols: [
        { k: 'BASE MSA RATE', v: '$18.50 / CYD', s: 'Unconditional · $26,270.00', c: 'var(--ok-fg)' },
        { k: 'AMENDMENT 02 RATE', v: '$21.25 / CYD', s: 'Mandatory Haul > 15 mi (§2.2)', c: 'var(--warn-fg)' },
        { k: 'INVOICE #2026-002 L6A', v: '$30,175.00', s: '1,420.0 CYD billed @ $21.25', c: 'var(--crit-fg)' }
      ],
      chain: [
        { role: 'MSA p.12', name: '$18.50 Base', cls: '', peek: 'msa' },
        { edge: 'cond.', eCls: 'warn' },
        { role: 'Amend 02 §2.1', name: '$21.25 (>15mi)', cls: 'warn', peek: 'amend' },
        { edge: 'missing', eCls: 'crit' },
        { role: 'Tickets.xlsx', name: 'No GPS Miles', cls: 'crit focus', peek: 'tickets' }
      ],
      fw: 'Because <strong>Amendment 02 §2.2</strong> mandates per-ticket GPS mileage and defaults unsubstantiated loads to <span class="mono">$18.50/CYD</span>, human approval alone cannot bypass missing evidence to release the <span class="mono">$3,905.00</span> premium. Recommended authorized action: approve verified base <span class="mono">$26,270.00</span> and hold <span class="mono">$3,905.00</span> pending GPS export.',
      actionTitle: 'Conditional Rate Dispositions',
      actionNote: 'Only finding-specific typed actions are offered. Mandatory §2.2 evidence cannot be bypassed silently.',
      options: [
        { t: 'Hold $3,905.00 Delta & Request GPS Haul Log', d: 'Approve verified base $26,270.00; create tracked contractor evidence request.' },
        { t: 'Return Line 6A Billing to Contractor', d: 'Reject unsupported long-haul tier pending revised invoice or mileage export.' }
      ],
      cta: 'Record Hold Disposition',
      previewMsg: 'Persists finding-specific hold disposition on DEC-2026-0409 and creates an execution follow-up. Production revalidation status updates only after server validation completes.'
    },
    {
      id: '412', badge: 'Blocker', bCls: 'pill-crit', dot: 'dot-crit',
      metric: 'Authority', mColor: 'var(--crit-fg)',
      title: 'Conflicting Amendment Effective Date', sub: 'Amendment 02 · p.1 vs. p.3', right: 'Open',
      rule: 'RULE: CONTRACT_TEMPORAL_PRECEDENCE_02',
      headline: 'Amendment 02 states June 1, 2026 on page 1 vs. May 15, 2026 in signature block',
      deltaK: 'WINDOW IMPACT', deltaV: '17 Days',
      cols: [
        { k: 'CLAUSE §2.1 DATE', v: '2026-06-01', s: 'Printed body clause', c: 'var(--text-primary)' },
        { k: 'SIGNATURE BLOCK', v: '2026-05-15', s: 'Counter-signed date', c: 'var(--warn-fg)' },
        { k: 'AFFECTED LOADS', v: '112 Tickets', s: 'May 15–31 haul window', c: 'var(--crit-fg)' }
      ],
      chain: [
        { role: 'Amend 02 p.1', name: '2026-06-01', cls: 'warn', peek: 'amend' },
        { edge: 'conflicts', eCls: 'crit' },
        { role: 'Amend 02 p.3', name: '2026-05-15', cls: 'crit focus', peek: 'amend' }
      ],
      fw: 'Two source anchors inside <strong>Amendment 02</strong> disagree on commencement date. Financial approval options are intentionally unavailable for date-authority conflicts—resolve via source-bound fact correction.',
      actionTitle: 'Temporal Authority Resolution',
      actionNote: 'Date conflicts resolve exclusively through source-bound document fact correction—never a financial hold.',
      options: [
        { t: 'Confirm 2026-06-01 (Clause §2.1 Governs)', d: 'Records source-bound confirmation on Amendment 02 p.1 effective_date.' },
        { t: 'Correct Effective Date to 2026-05-15 (p.3)', d: 'Records source-bound override citing signature block on page 3.' }
      ],
      cta: 'Record Date Authority',
      previewMsg: 'Writes source-bound effective_date resolution to document_fact_overrides and triggers authoritative server revalidation.'
    },
    {
      id: '415', badge: 'Needs Review', bCls: 'pill-warn', dot: 'dot-warn',
      metric: 'Missing Doc', mColor: 'var(--warn-fg)',
      title: 'Referenced Amendment No. 1 Absent', sub: 'Cited on MSA p.2 · Not uploaded', right: 'Open',
      rule: 'RULE: REFERENCED_AMENDMENT_ABSENT_01',
      headline: 'Base MSA references Amendment No. 1, which is not present in project documents',
      deltaK: 'MISSING SOURCE', deltaV: 'Amend. 01',
      cols: [
        { k: 'EXPECTED SOURCE', v: 'Amendment No. 1', s: 'Named on MSA page 2', c: 'var(--warn-fg)' },
        { k: 'PROJECT CORPUS', v: 'Not Found', s: 'Only Base MSA & Amend. 02', c: 'var(--crit-fg)' },
        { k: 'ALLOWED ACTIONS', v: 'Upload / Confirm', s: 'No generic Approve offered', c: 'var(--rel-accent)' }
      ],
      chain: [
        { role: 'MSA p.2', name: 'Cites Amend. 01', cls: 'warn focus', peek: 'msa' },
        { edge: 'absent', eCls: 'crit' },
        { role: 'Project Corpus', name: 'Not Uploaded', cls: 'crit', peek: 'amend' }
      ],
      fw: 'ForgeWing checked all 6 project documents and confirmed Amendment No. 1 is absent (not merely unlinked). Upload the document or explicitly attest with evidence that the reference does not govern this billing.',
      actionTitle: 'Missing Source Resolution',
      actionNote: 'Generic financial approval is disabled for missing-document findings.',
      options: [
        { t: 'Upload Missing Amendment No. 1 to Project', d: 'Opens project-scoped intake and links document to Base MSA.' },
        { t: 'Confirm Reference Not Required (With Citation)', d: 'Records human attestation explaining why Amendment 01 does not govern.' }
      ],
      cta: 'Continue Missing-Doc Action',
      previewMsg: 'Routes to project-scoped document upload or typed missing-source attestation; validation state updates only after server evaluation.'
    },
    {
      id: '398', badge: 'Reopened', bCls: 'pill-warn', dot: 'dot-warn',
      metric: 'Changed', mColor: 'var(--warn-fg)',
      title: 'Rate Code 4B Unit Normalization', sub: 'Prior human closure preserved', right: 'New file',
      rule: 'RULE: RECURRENCE_MATERIAL_CHANGE_01',
      headline: 'Exhibit A Rev 2 changed Rate Code 4B from Ton to CYD after Nov 18 approval',
      deltaK: 'PRIOR DECISION', deltaV: 'Preserved',
      cols: [
        { k: 'NOV 18 CLOSURE', v: 'Approved (Ton)', s: 'E. Martinez · Immutable', c: 'var(--ok-fg)' },
        { k: 'NEW EVIDENCE', v: 'CYD (Rev 2)', s: 'Uploaded Dec 3 · Material', c: 'var(--warn-fg)' },
        { k: 'RECURRENCE LINK', v: 'Linked Review', s: 'Prior closure untouched', c: 'var(--rel-accent)' }
      ],
      chain: [
        { role: 'Nov 18 Closure', name: 'Immutable', cls: '', peek: 'msa' },
        { edge: 'material change', eCls: 'warn' },
        { role: 'Exhibit A Rev 2', name: 'Unit: CYD', cls: 'warn focus', peek: 'msa' }
      ],
      fw: 'Your Nov 18 decision remains permanently intact in audit history. Because Exhibit A Rev 2 materially altered the unit, this linked recurrence review requires fresh operator confirmation.',
      actionTitle: 'Recurrence Unit Verification',
      actionNote: 'Linked via recurrence_of & prior_human_disposition without overwriting historical truth.',
      options: [
        { t: 'Confirm Revised Unit (CYD · $18.00)', d: 'Records new human verification linked to Exhibit A Rev 2.' },
        { t: 'Flag Unit Discrepancy for Contractor', d: 'Holds Line 4B billing until unit conversion is reconciled.' }
      ],
      cta: 'Record Recurrence Review',
      previewMsg: 'Records linked recurrence review while preserving the Nov 18 human decision immutably.'
    },
    {
      id: '377', badge: 'Human Resolved', bCls: 'pill-ok', dot: 'dot-ok',
      metric: 'E. Martinez', mColor: 'var(--text-muted)',
      title: 'Contracting Authority Verified', sub: 'MSA-SRS-2026-014 · p.1', right: 'Dec 4',
      rule: 'RULE: PARTY_ROLE_SEPARATION_01',
      headline: 'Human correction established Williamson County, TN as Contracting Authority',
      deltaK: 'ATTRIBUTION', deltaV: 'Human',
      cols: [
        { k: 'MACHINE VALUE', v: 'SRS Debris LLC', s: 'Preserved in history', c: 'var(--text-muted)' },
        { k: 'HUMAN TRUTH', v: 'Williamson County', s: 'E. Martinez · Dec 4', c: 'var(--ok-fg)' },
        { k: 'REPROCESS GUARD', v: 'Protected', s: 'Never auto-overwritten', c: 'var(--ok-fg)' }
      ],
      chain: [{ role: 'MSA p.1', name: 'Owner Clause', cls: '', peek: 'msa' }, { edge: 'corrected', eCls: '' }, { role: 'E. Martinez', name: 'Human Truth', cls: 'focus', peek: 'msa' }],
      fw: 'Source-bound human correction is active and protected across subsequent automated reprocessing runs.',
      settled: 'human'
    },
    {
      id: '361', badge: 'System Suppressed', bCls: 'pill-sys', dot: '',
      metric: 'Auto · Null Actor', mColor: 'var(--text-muted)',
      title: 'Prevailing Wage Row Excluded', sub: 'Automated rule · Not human dismissal', right: 'Dec 4',
      rule: 'RULE: WAGE_TABLE_EXCLUSION_03',
      headline: 'Federal prevailing wage schedule suppressed from contract billing rates',
      deltaK: 'ACTOR', deltaV: 'Null (System)',
      cols: [
        { k: 'DISPOSITION', v: 'Suppressed', s: 'System rule disposition', c: 'var(--text-secondary)' },
        { k: 'ACTOR ID', v: 'Null', s: 'Never recorded as human', c: 'var(--text-muted)' },
        { k: 'REACTIVATION', v: 'Automatic', s: 'Reopens if billed', c: 'var(--rel-accent)' }
      ],
      chain: [{ role: 'MSA p.18', name: 'Wage Table', cls: '', peek: 'msa' }, { edge: 'filtered', eCls: '' }, { role: 'Rule Engine', name: 'Suppressed', cls: 'focus', peek: 'msa' }],
      fw: 'Deterministic semantic filtering separated prevailing labor wages from billing rates. Visually dashed and attributed to null actor so it is never mistaken for a human dismissal.',
      settled: 'system'
    }
  ];

  const PEEKS = {
    amend: {
      title: 'Amendment 02 · Section 2.1 & 2.2',
      sub: 'Amendment_02_WCD2026.pdf · Page 2 of 4 · SHA-256 verified',
      html: `<div class="pdf-page" style="padding:20px 22px">
        <div style="font-family:var(--font-sans);font-size:10.5px;font-weight:700;color:#475569;margin-bottom:8px">WILLIAMSON COUNTY · SECOND AMENDMENT (AMD-02)</div>
        <div class="pdf-hl"><span class="pdf-tag">ANCHOR A2 · §2.1</span><p><strong>SECTION 2.1.</strong> Effective June 1, 2026, Line Item 6A is adjusted from <strong>$18.50/CYD</strong> to <strong>$21.25/CYD</strong> strictly for documented one-way haul distances exceeding <strong>15 miles</strong>.</p></div>
        <div class="pdf-hl warn" style="margin-top:12px"><span class="pdf-tag">MANDATORY EVIDENCE · §2.2</span><p><strong>SECTION 2.2.</strong> Contractor shall include verified GPS haul mileage per load ticket in the monthly export. Unsubstantiated loads default to the Base MSA rate of <strong>$18.50/CYD</strong>.</p></div>
      </div>`
    },
    msa: {
      title: 'Base Contract · MSA-SRS-2026-014',
      sub: 'MSA_Williamson_2026.pdf · Pages 1 & 4 · Governing Agreement',
      html: `<div class="pdf-page" style="padding:20px 22px">
        <div style="font-family:var(--font-sans);font-size:10.5px;font-weight:700;color:#475569;margin-bottom:8px">MASTER SERVICES AGREEMENT · MSA-SRS-2026-014</div>
        <div class="pdf-hl"><span class="pdf-tag">HUMAN CORRECTED · p.1</span><p><strong>PARTIES:</strong> Entered into March 1, 2026 between <strong>Williamson County, Tennessee</strong> ("Owner") and <strong>Southern Recovery Services, LLC</strong> ("Contractor").</p></div>
        <div class="pdf-hl" style="margin-top:12px;border-color:#059669;background:rgba(5,150,105,0.09)"><span class="pdf-tag" style="background:#059669">AUTHORITATIVE NTE · p.4</span><p><strong>ARTICLE 4.</strong> Total Not-To-Exceed compensation shall not exceed <strong>$2,450,000.00</strong>. Base Line 6A rate: <strong>$18.50/CYD</strong>.</p></div>
      </div>`
    },
    tickets: {
      title: 'Transaction Workbook · Tickets_Nov2026.xlsx',
      sub: 'Sheet: Load_Tickets · Ticket-grain vs. Row-grain Verified',
      html: `<div class="card stack-8" style="font-size:13px">
        <div style="display:flex;justify-content:space-between"><span>Unique Tickets (Ticket-grain)</span><strong>1,842 · 0 dupes</strong></div>
        <div style="display:flex;justify-content:space-between"><span>Cubic Yards (Ticket-grain)</span><strong class="mono">74,617.0 CYD</strong></div>
        <div style="display:flex;justify-content:space-between"><span>Extended Cost (Row-grain)</span><strong class="mono">$815,559.35</strong></div>
        <div style="display:flex;justify-content:space-between"><span>GPS_Haul_Miles (§2.2 Required)</span><span class="pill pill-crit">Column Missing</span></div>
      </div>`
    }
  };

  let activeIdx = 0;

  function showNotice(msg) {
    const n = document.getElementById('proto-notice');
    document.getElementById('proto-notice-msg').textContent = msg;
    n.classList.add('show');
  }

  function renderValidator() {
    const q = document.getElementById('val-queue');
    const c = document.getElementById('val-center');
    const r = document.getElementById('val-right');
    if (!q || !c || !r) return;

    q.innerHTML = FINDINGS.map((f, i) => `
      <div class="q-row ${i === activeIdx ? 'selected' : ''}" data-fi="${i}">
        <div class="q-top"><span class="pill ${f.bCls}">${f.dot ? `<span class="dot ${f.dot}"></span>` : ''}${f.badge}</span><span class="mono" style="font-size:11.5px;color:${f.mColor};font-weight:600">${f.metric}</span></div>
        <div class="q-title" style="${f.settled === 'system' ? 'color:var(--text-muted)' : ''}">${f.title}</div>
        <div class="q-sub"><span>${f.sub}</span><span>${f.right}</span></div>
      </div>
    `).join('');

    const f = FINDINGS[activeIdx];
    c.innerHTML = `
      <div class="stack-12">
        <div class="card">
          <div class="card-head">
            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px"><span class="pill ${f.bCls}">${f.dot ? `<span class="dot ${f.dot}"></span>` : ''}${f.badge}</span><span class="mono" style="font-size:11.5px;color:var(--text-muted)">${f.rule}</span></div>
              <div style="font-size:15.5px;font-weight:600">${f.headline}</div>
            </div>
            <div style="text-align:right;flex-shrink:0"><div style="font-size:11px;color:var(--text-muted)">${f.deltaK}</div><div class="mono" style="font-size:18px;font-weight:700;color:${f.mColor}">${f.deltaV}</div></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:11px;border-radius:var(--r-md);background:var(--bg-elevated);border:1px solid var(--border-hairline);margin-top:8px">
            ${f.cols.map(x => `<div><div style="font-size:11px;color:var(--text-muted)">${x.k}</div><div class="mono" style="font-size:14px;font-weight:600;color:${x.c};margin-top:2px">${x.v}</div><div style="font-size:11.5px;color:var(--text-muted)">${x.s}</div></div>`).join('')}
          </div>
        </div>
        <div class="lineage-box">
          <div class="card-head" style="margin-bottom:7px"><div class="card-title" style="font-size:13px">Causal Evidence Chain</div><span class="card-sub">Click any node to peek source</span></div>
          <div class="lineage-row">
            ${f.chain.map(n => n.edge
              ? `<div class="l-edge sm"><span class="l-tag ${n.eCls}">${n.edge}</span><div class="l-line ${n.eCls === 'crit' ? 'warn' : n.eCls}"></div></div>`
              : `<div class="l-node ${n.cls}" data-open-peek="${n.peek}"><div class="l-role">${n.role}</div><div class="l-name">${n.name}</div></div>`
            ).join('')}
          </div>
        </div>
        <div class="fw-box">
          <div class="fw-head"><div class="fw-title"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>ForgeWing · Finding Investigation</div><span class="pill pill-ai">Proposed Action · Human-Gated</span></div>
          <div class="fw-text">${f.fw}</div>
          <div class="fw-cites"><span class="ev-chip" data-open-peek="amend">Amend. 02 §2.1–2.2</span><span class="ev-chip" data-open-peek="msa">MSA-SRS-2026-014</span><span class="ev-chip" data-open-peek="tickets">Tickets.xlsx</span></div>
        </div>
      </div>
    `;

    r.innerHTML = !f.settled ? `
      <div class="stack-12">
        <div style="display:flex;justify-content:space-between;align-items:center"><div class="pane-title">${f.actionTitle}</div><span class="pill pill-ok">Human Authority</span></div>
        <div style="font-size:12.5px;color:var(--text-secondary);padding:10px 12px;border-radius:var(--r-md);background:var(--bg-elevated);border:1px solid var(--border-hairline)">${f.actionNote}</div>
        <div class="stack-8">
          ${f.options.map((o, idx) => `<label style="display:flex;gap:9px;padding:10px 11px;border-radius:var(--r-md);border:${idx === 0 ? '1.5px solid var(--brand);background:var(--brand-soft)' : '1px solid var(--border-hairline);background:var(--bg-elevated)'};cursor:pointer">
            <input type="radio" name="typed-disp" ${idx === 0 ? 'checked' : ''} style="margin-top:3px" />
            <div><div style="font-size:13px;font-weight:600">${o.t}</div><div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px">${o.d}</div></div>
          </label>`).join('')}
        </div>
        <div class="f-grp"><label class="f-lbl"><span>Audit Rationale (Required)</span></label><textarea class="f-txt" rows="3" placeholder="Document supporting source clause and operational justification..."></textarea></div>
        <button class="btn btn-primary" style="width:100%;justify-content:center" id="btn-commit-val">${f.cta}</button>
        <button class="btn btn-secondary" style="width:100%;justify-content:center" data-open-peek="amend">Peek Supporting Source</button>
      </div>
    ` : `
      <div class="stack-12">
        <div style="display:flex;justify-content:space-between;align-items:center"><div class="pane-title">Recorded Disposition</div><span class="pill ${f.bCls}">${f.badge}</span></div>
        <div class="card" style="background:var(--bg-elevated);font-size:13px;color:var(--text-secondary)">
          ${f.settled === 'human'
            ? 'Closed by <strong>E. Martinez</strong> on Dec 4 with verified source anchor. Protected against automated overwrite.'
            : 'Suppressed deterministically by rule engine with <strong>null actor</strong>. Distinct from human dismissal.'}
        </div>
        <button class="btn btn-secondary" style="width:100%;justify-content:center" data-view="audit">Inspect in Project Audit</button>
      </div>
    `;

    q.querySelectorAll('[data-fi]').forEach(el => el.addEventListener('click', () => { activeIdx = Number(el.getAttribute('data-fi')); renderValidator(); }));
    const commitBtn = document.getElementById('btn-commit-val');
    if (commitBtn) commitBtn.addEventListener('click', () => showNotice(f.previewMsg));
    bindPeeks(c); bindPeeks(r); bindViews(r);
  }

  function setView(v) {
    const valid = ['command', 'overview', 'documents', 'spreadsheet', 'validator', 'resolve', 'decision', 'audit', 'engineering', 'public'];
    if (!valid.includes(v)) v = 'overview';
    document.querySelectorAll('.view').forEach(el => el.classList.toggle('active', el.id === 'view-' + v));
    document.querySelectorAll('.nav-btn[data-view]').forEach(el => el.classList.toggle('active', el.getAttribute('data-view') === v));
    document.querySelectorAll('.tab[data-view]').forEach(el => el.classList.toggle('active', el.getAttribute('data-view') === v));

    const hideSub = v === 'command' || v === 'engineering' || v === 'public';
    document.getElementById('project-subbar').style.display = hideSub ? 'none' : 'flex';
    const titles = {
      command: 'Executive Command & Portfolio',
      engineering: 'Engineering Intelligence & FDE Discovery',
      public: 'Public Entry, Mobile 390px & Runtime States'
    };
    document.getElementById('crumb-title').textContent = titles[v] || 'Williamson County Debris Recovery';
    document.getElementById('crumb-code').style.display = hideSub ? 'none' : 'inline-flex';
    document.getElementById('crumb-gate').style.display = hideSub ? 'none' : 'inline-flex';
    if (v === 'validator') renderValidator();
  }

  function setVariant(v) {
    const val = v === 'intelligence' ? 'intelligence' : 'precision';
    document.body.setAttribute('data-variant', val);
    document.querySelectorAll('[data-set-variant]').forEach(b => b.classList.toggle('active', b.getAttribute('data-set-variant') === val));
  }
  function setTheme(t) {
    const val = t === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', val);
    document.querySelectorAll('[data-set-theme]').forEach(b => b.classList.toggle('active', b.getAttribute('data-set-theme') === val));
  }
  function setDensity(d) {
    const val = d === 'compact' ? 'compact' : 'comfortable';
    document.body.setAttribute('data-density', val);
    document.querySelectorAll('[data-set-density]').forEach(b => b.classList.toggle('active', b.getAttribute('data-set-density') === val));
  }

  function openPeek(key) {
    const p = PEEKS[key] || PEEKS.amend;
    document.getElementById('peek-title').textContent = p.title;
    document.getElementById('peek-sub').textContent = p.sub;
    document.getElementById('peek-body').innerHTML = p.html;
    document.getElementById('peek-backdrop').classList.add('open');
    document.getElementById('evidence-drawer').classList.add('open');
  }
  function closePeek() {
    document.getElementById('peek-backdrop').classList.remove('open');
    document.getElementById('evidence-drawer').classList.remove('open');
  }
  function openCmdk() { document.getElementById('cmdk-backdrop').classList.add('open'); document.getElementById('cmdk-input').focus(); }
  function closeCmdk() { document.getElementById('cmdk-backdrop').classList.remove('open'); }

  function bindPeeks(root) {
    root.querySelectorAll('[data-open-peek]').forEach(el => el.addEventListener('click', (e) => { e.stopPropagation(); openPeek(el.getAttribute('data-open-peek')); }));
  }
  function bindViews(root) {
    root.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', () => { closePeek(); setView(el.getAttribute('data-view')); }));
  }

  // Draggable splitters
  document.querySelectorAll('.splitter').forEach(sp => {
    sp.addEventListener('mousedown', (e) => {
      e.preventDefault(); sp.classList.add('dragging');
      const isRight = sp.getAttribute('data-split') === 'right';
      const target = isRight ? sp.nextElementSibling : sp.previousElementSibling;
      const startX = e.clientX, startW = target.getBoundingClientRect().width;
      const onMove = (ev) => { target.style.width = Math.max(250, Math.min(540, isRight ? startW - (ev.clientX - startX) : startW + (ev.clientX - startX))) + 'px'; };
      const onUp = () => { sp.classList.remove('dragging'); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
      window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    });
  });

  bindViews(document); bindPeeks(document);
  document.querySelectorAll('[data-set-variant]').forEach(b => b.addEventListener('click', () => setVariant(b.getAttribute('data-set-variant'))));
  document.querySelectorAll('[data-set-theme]').forEach(b => b.addEventListener('click', () => setTheme(b.getAttribute('data-set-theme'))));
  document.querySelectorAll('[data-set-density]').forEach(b => b.addEventListener('click', () => setDensity(b.getAttribute('data-set-density'))));
  document.querySelectorAll('[data-preview-action]').forEach(b => b.addEventListener('click', () => showNotice(b.getAttribute('data-preview-action'))));
  document.getElementById('btn-rail').addEventListener('click', () => document.getElementById('app-shell').classList.toggle('rail-collapsed'));
  document.getElementById('btn-cmdk').addEventListener('click', openCmdk);
  document.getElementById('cmdk-backdrop').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeCmdk(); });
  document.getElementById('btn-close-peek').addEventListener('click', closePeek);
  document.getElementById('peek-backdrop').addEventListener('click', closePeek);
  document.getElementById('btn-close-notice').addEventListener('click', () => document.getElementById('proto-notice').classList.remove('show'));
  document.getElementById('btn-revalidate').addEventListener('click', () => showNotice('Prototype preview only: in production, Revalidate invokes POST /api/projects/[id]/revalidate and reflects real server validation_runs status—never a client timer.'));
  const useProp = document.getElementById('btn-use-proposal');
  if (useProp) useProp.addEventListener('click', () => {
    document.getElementById('res-desc').value = 'Stump Removal (24" to 36" Dia.)';
    document.getElementById('res-unit').value = 'EA';
    document.getElementById('res-rate').value = '285.00';
    document.getElementById('res-cat').value = 'Stump Removal';
    showNotice('Copied ForgeWing B4.4 reading into draft form. Nothing is saved until you submit an explicit B3 human assertion.');
  });
  document.querySelectorAll('[data-cmd]').forEach(el => el.addEventListener('click', () => { closeCmdk(); setView(el.getAttribute('data-cmd')); }));

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdk(); }
    else if (e.key === 'Escape') { closeCmdk(); closePeek(); document.getElementById('proto-notice').classList.remove('show'); }
    else if (e.key === '[' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) document.getElementById('app-shell').classList.toggle('rail-collapsed');
    else if ((e.key === 'j' || e.key === 'k') && document.getElementById('view-validator').classList.contains('active') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      activeIdx = e.key === 'j' ? Math.min(FINDINGS.length - 1, activeIdx + 1) : Math.max(0, activeIdx - 1);
      renderValidator();
    }
  });

  const p = new URLSearchParams(window.location.search);
  setVariant(p.get('variant') || 'precision');
  setTheme(p.get('theme') || 'dark');
  setDensity(p.get('density') || 'comfortable');
  setView(p.get('view') || 'overview');
  if (p.get('finding')) { activeIdx = Number(p.get('finding')) || 0; renderValidator(); }
})();
