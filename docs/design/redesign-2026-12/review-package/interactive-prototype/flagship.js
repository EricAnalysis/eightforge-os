(function () {
  const FINDINGS = [
    {
      id: '409',
      badge: 'Blocker',
      badgeClass: 'pill-crit',
      dotClass: 'dot-crit',
      amount: '$3,905.00',
      amountColor: 'var(--crit-fg)',
      title: 'Conditional Amendment Rate Unsubstantiated',
      subLeft: 'Invoice #2026-002 · Line 6A',
      subRight: 'Open',
      rule: 'RULE: CROSS_DOC_CONDITIONAL_RATE_04',
      headline: 'Line 6A bills conditional $21.25/CYD rate without GPS haul-distance evidence',
      deltaLabel: 'EXPOSURE DELTA',
      deltaVal: '$3,905.00',
      cols: [
        { k: 'BASE MSA RATE', v: '$18.50 / CYD', s: 'Unconditional · $26,270.00', c: 'var(--ok-fg)' },
        { k: 'AMENDMENT 02 RATE', v: '$21.25 / CYD', s: 'Requires Haul > 15 mi (§2.2)', c: 'var(--warn-fg)' },
        { k: 'INVOICE #2026-002 L6A', v: '$30,175.00', s: '1,420.0 CYD billed @ $21.25', c: 'var(--crit-fg)' }
      ],
      chain: [
        { role: 'MSA p.12', name: '$18.50 Base', cls: '', peek: 'msa' },
        { edge: 'cond.', eCls: 'warn' },
        { role: 'Amend 02 §2.1', name: '$21.25 (>15mi)', cls: 'warn', peek: 'amend' },
        { edge: 'missing', eCls: 'crit' },
        { role: 'Tickets.xlsx', name: 'No Mileage Col', cls: 'crit focus', peek: 'tickets' }
      ],
      fwBody: 'EightForge cannot clear Line 6A automatically because <strong>Amendment 02 §2.2</strong> defaults unsubstantiated loads to <span class="mono">$18.50/CYD</span>. Ticket volume (<span class="mono">1,420.0 CYD</span> across 48 tickets) reconciles with zero variance, isolating the unsupported <span class="mono">$2.75/CYD</span> premium (<span class="mono">$3,905.00</span>).',
      fwFoot: 'Recommended: Hold $3,905.00 delta & request GPS haul export',
      actionMode: 'human-open'
    },
    {
      id: '412',
      badge: 'Blocker',
      badgeClass: 'pill-crit',
      dotClass: 'dot-crit',
      amount: 'Authority',
      amountColor: 'var(--crit-fg)',
      title: 'Conflicting Amendment Effective Date',
      subLeft: 'Amendment 02 · p.1 vs. p.3',
      subRight: 'Open',
      rule: 'RULE: CONTRACT_TEMPORAL_PRECEDENCE_02',
      headline: 'Amendment 02 cites June 1, 2026 on cover vs. May 15, 2026 in signature block',
      deltaLabel: 'SCOPE IMPACT',
      deltaVal: '17 Days',
      cols: [
        { k: 'COVER PAGE (§2.1)', v: '2026-06-01', s: 'Matches body clause text', c: 'var(--text-primary)' },
        { k: 'SIGNATURE BLOCK', v: '2026-05-15', s: 'Handwritten counter-sign date', c: 'var(--warn-fg)' },
        { k: 'AFFECTED TICKETS', v: '112 Tickets', s: 'May 15 – May 31 haul window', c: 'var(--crit-fg)' }
      ],
      chain: [
        { role: 'Amend 02 p.1', name: '2026-06-01', cls: 'warn', peek: 'amend' },
        { edge: 'conflicts', eCls: 'crit' },
        { role: 'Amend 02 p.3', name: '2026-05-15', cls: 'crit focus', peek: 'amend' },
        { edge: 'affects', eCls: 'warn' },
        { role: 'May Tickets', name: '112 Loads', cls: '', peek: 'tickets' }
      ],
      fwBody: 'Two authoritative regions inside <strong>Amendment 02</strong> disagree on commencement date. Because 112 load tickets fall inside May 15–31, deterministic validation holds temporal precedence until an authorized operator establishes the governing date.',
      fwFoot: 'Recommended: Confirm effective date via source-bound correction',
      actionMode: 'human-open'
    },
    {
      id: '398',
      badge: 'Reopened',
      badgeClass: 'pill-warn',
      dotClass: 'dot-warn',
      amount: 'Changed',
      amountColor: 'var(--warn-fg)',
      title: 'Rate Code 4B Unit Normalization',
      subLeft: 'Prior human decision preserved',
      subRight: 'New file',
      rule: 'RULE: RECURRENCE_MATERIAL_CHANGE_01',
      headline: 'Amended Exhibit A revised Rate Code 4B unit from Ton to CYD after prior approval',
      deltaLabel: 'PRIOR DECISION',
      deltaVal: 'Preserved',
      cols: [
        { k: 'PRIOR HUMAN DECISION', v: 'Approved (Ton)', s: 'E. Martinez · Nov 18 · Retained', c: 'var(--ok-fg)' },
        { k: 'NEW SOURCE EVIDENCE', v: 'CYD (Rev 2)', s: 'Uploaded Dec 3 · Material delta', c: 'var(--warn-fg)' },
        { k: 'DISPOSITION RULE', v: 'New Review', s: 'Original closure never overwritten', c: 'var(--rel-accent)' }
      ],
      chain: [
        { role: 'Nov 18 Decision', name: 'Human Closed', cls: '', peek: 'audit' },
        { edge: 'superseded by', eCls: 'warn' },
        { role: 'Exhibit A Rev 2', name: 'Unit: CYD', cls: 'warn focus', peek: 'msa' }
      ],
      fwBody: 'Per EightForge decision integrity rules, your Nov 18 closure remains immutable in history. Because newly uploaded <strong>Exhibit A Rev 2</strong> materially changes the unit of measure, this linked recurrence review was opened.',
      fwFoot: 'Recommended: Re-verify Rate Code 4B unit conversion',
      actionMode: 'human-open'
    },
    {
      id: '377',
      badge: 'Human Resolved',
      badgeClass: 'pill-ok',
      dotClass: 'dot-ok',
      amount: 'E. Martinez',
      amountColor: 'var(--text-muted)',
      title: 'Contracting Authority Verified',
      subLeft: 'MSA-SRS-2026-014 · p.1',
      subRight: 'Dec 4',
      rule: 'RULE: PARTY_ROLE_SEPARATION_01',
      headline: 'Human correction established Williamson County, TN as Contracting Authority',
      deltaLabel: 'DISPOSITION',
      deltaVal: 'Human',
      cols: [
        { k: 'MACHINE EXTRACTION', v: 'SRS Debris LLC', s: 'Header misread · Preserved in audit', c: 'var(--text-muted)' },
        { k: 'HUMAN CORRECTION', v: 'Williamson County', s: 'E. Martinez · Dec 4, 21:48', c: 'var(--ok-fg)' },
        { k: 'REPROCESS GUARD', v: 'Protected', s: 'Retained across revalidation runs', c: 'var(--ok-fg)' }
      ],
      chain: [
        { role: 'MSA p.1', name: 'Owner Clause', cls: '', peek: 'msa' },
        { edge: 'corrected', eCls: '' },
        { role: 'Human Override', name: 'E. Martinez', cls: 'focus', peek: 'audit' }
      ],
      fwBody: 'Operator correction is active and anchored to MSA page 1. Automated reprocessing verified the source file SHA-256 matched and preserved human truth.',
      fwFoot: 'Closed by authorized operator · Immutable audit trail',
      actionMode: 'settled-human'
    },
    {
      id: '361',
      badge: 'System Suppressed',
      badgeClass: 'pill-sys',
      dotClass: '',
      amount: 'Auto · Null Actor',
      amountColor: 'var(--text-muted)',
      title: 'Prevailing Wage Row Excluded',
      subLeft: 'Deterministic rule · Not human dismissal',
      subRight: 'Dec 4',
      rule: 'RULE: WAGE_TABLE_EXCLUSION_03',
      headline: 'Davis-Bacon labor wage table automatically suppressed from billing rate schedule',
      deltaLabel: 'ACTOR',
      deltaVal: 'System (Null)',
      cols: [
        { k: 'DISPOSITION TYPE', v: 'Suppressed', s: 'Automated system disposition', c: 'var(--text-secondary)' },
        { k: 'HUMAN ACTOR', v: 'None (Null)', s: 'Never recorded as human dismissal', c: 'var(--text-muted)' },
        { k: 'REACTIVATION', v: 'Automatic', s: 'Reopens if billing row cites code', c: 'var(--rel-accent)' }
      ],
      chain: [
        { role: 'MSA p.18', name: 'Wage Table', cls: '', peek: 'msa' },
        { edge: 'filtered', eCls: '' },
        { role: 'System Guard', name: 'Suppressed', cls: 'focus', peek: 'audit' }
      ],
      fwBody: 'Deterministic semantic filtering identified this table as federal prevailing labor wages rather than contract billing unit rates. Clearly separated from human dismissals in audit logs.',
      fwFoot: 'System disposition · Zero human action required',
      actionMode: 'settled-system'
    }
  ];

  const PEEKS = {
    amend: {
      title: 'Amendment 02 · Section 2.1 & 2.2',
      sub: 'Amendment_02_WCD2026.pdf · Page 2 of 4 · SHA256 verified',
      html: `<div class="pdf-page" style="padding:20px 22px">
        <div style="font-family:var(--font-sans);font-size:10px;font-weight:700;color:#475569;text-transform:uppercase;margin-bottom:8px">Williamson County · Second Amendment (AMD-02)</div>
        <div class="pdf-hl"><span class="pdf-tag">ANCHOR A2 · §2.1</span>
          <p><strong>SECTION 2.1. CONDITIONAL LONG-HAUL ADJUSTMENT.</strong> Effective June 1, 2026, Line Item 6A is adjusted from <strong>$18.50/CYD</strong> to <strong>$21.25/CYD</strong> strictly for documented one-way haul distances exceeding <strong>15 miles</strong>.</p>
        </div>
        <div class="pdf-hl warn" style="margin-top:12px"><span class="pdf-tag">EVIDENCE RULE · §2.2</span>
          <p><strong>SECTION 2.2. SUBSTANTIATION.</strong> Contractor shall include verified GPS haul mileage per load ticket in the monthly export. Unsubstantiated loads default to the Base MSA rate of <strong>$18.50/CYD</strong>.</p>
        </div>
      </div>`
    },
    msa: {
      title: 'Base Contract · MSA-SRS-2026-014',
      sub: 'MSA_Williamson_2026.pdf · Page 1 & 4 · Governing Agreement',
      html: `<div class="pdf-page" style="padding:20px 22px">
        <div style="font-family:var(--font-sans);font-size:10px;font-weight:700;color:#475569;text-transform:uppercase;margin-bottom:8px">Master Services Agreement · MSA-SRS-2026-014</div>
        <div class="pdf-hl"><span class="pdf-tag">HUMAN CORRECTED · p.1</span>
          <p><strong>PARTIES:</strong> This Agreement is entered into March 1, 2026 by and between <strong>Williamson County, Tennessee</strong> ("Contracting Authority") and <strong>Southern Recovery Services, LLC</strong> ("Contractor").</p>
        </div>
        <div class="pdf-hl" style="margin-top:12px;border-color:#059669;background:rgba(5,150,105,0.09)"><span class="pdf-tag" style="background:#059669">AUTHORITATIVE NTE · p.4</span>
          <p><strong>ARTICLE 4. COMPENSATION CEILING.</strong> Total Not-To-Exceed compensation under this Agreement shall not exceed <strong>$2,450,000.00</strong> unless amended in writing. Base Line 6A rate: <strong>$18.50/CYD</strong>.</p>
        </div>
      </div>`
    },
    tickets: {
      title: 'Transaction Workbook · Tickets_Nov2026.xlsx',
      sub: 'Sheet: Load_Tickets · 1,842 unique tickets · Ticket-grain verified',
      html: `<div class="card" style="font-size:12px">
        <div style="font-weight:600;margin-bottom:8px;color:var(--text-primary)">Detected Column Schema &amp; Grain Summary</div>
        <div class="stack-8">
          <div style="display:flex;justify-content:space-between"><span>Ticket_ID (Unique Grain)</span><span class="pill pill-ok">1,842 unique · 0 dupes</span></div>
          <div style="display:flex;justify-content:space-between"><span>Cubic_Yards (Ticket-grain)</span><span class="mono" style="font-weight:600">74,617.0 CYD</span></div>
          <div style="display:flex;justify-content:space-between"><span>Extended_Cost (Row-grain)</span><span class="mono" style="font-weight:600">$815,559.35</span></div>
          <div style="display:flex;justify-content:space-between"><span>GPS_Haul_Miles (Required §2.2)</span><span class="pill pill-crit">Column Missing</span></div>
        </div>
      </div>`
    },
    audit: {
      title: 'Decision Journey & Immutable Audit Trail',
      sub: 'Williamson County (WCD-2026) · Chronological Attribution Log',
      html: `<div class="card stack-12" style="font-size:12px">
        <div><span class="pill pill-ok">Human Correction</span> <strong style="margin-left:6px">Contracting Authority</strong><div style="color:var(--text-muted);margin-top:3px">E. Martinez · Dec 4, 21:48 · Overrode "SRS Debris LLC" → "Williamson County, TN" (Anchor MSA p.1)</div></div>
        <div style="border-top:1px solid var(--border-hairline);padding-top:10px"><span class="pill pill-sys">System Suppressed</span> <strong style="margin-left:6px">Prevailing Wage Table</strong><div style="color:var(--text-muted);margin-top:3px">Automated rule (null actor) · Dec 4, 22:14 · Excluded labor wages from billing rate authority</div></div>
        <div style="border-top:1px solid var(--border-hairline);padding-top:10px"><span class="pill pill-crit">Validation Run #14</span> <strong style="margin-left:6px">Approval Gate Held</strong><div style="color:var(--text-muted);margin-top:3px">14 rules applied · 2 blockers opened (#409 Line 6A conditional rate, #412 Amend. 02 date conflict)</div></div>
      </div>`
    }
  };

  let activeFindingIdx = 0;

  function renderValidator() {
    const qEl = document.getElementById('validator-queue');
    const dEl = document.getElementById('validator-detail');
    const aEl = document.getElementById('validator-action');
    if (!qEl || !dEl || !aEl) return;

    qEl.innerHTML = FINDINGS.map((f, idx) => `
      <div class="q-row ${idx === activeFindingIdx ? 'selected' : ''}" data-select-finding="${idx}">
        <div class="q-top">
          <span class="pill ${f.badgeClass}">${f.dotClass ? `<span class="dot ${f.dotClass}"></span>` : ''}${f.badge}</span>
          <span class="mono" style="font-size:11px;color:${f.amountColor};font-weight:600">${f.amount}</span>
        </div>
        <div class="q-title" style="${f.actionMode === 'settled-system' ? 'color:var(--text-muted)' : ''}">${f.title}</div>
        <div class="q-sub"><span>${f.subLeft}</span><span>${f.subRight}</span></div>
      </div>
    `).join('');

    const f = FINDINGS[activeFindingIdx];
    dEl.innerHTML = `
      <div class="stack-12">
        <div class="card">
          <div class="card-head">
            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                <span class="pill ${f.badgeClass}">${f.dotClass ? `<span class="dot ${f.dotClass}"></span>` : ''}${f.badge}</span>
                <span class="mono" style="font-size:11px;color:var(--text-muted)">${f.rule}</span>
              </div>
              <div style="font-size:15px;font-weight:600;color:var(--text-primary)">${f.headline}</div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div style="font-size:10px;color:var(--text-muted);letter-spacing:0.05em">${f.deltaLabel}</div>
              <div class="mono" style="font-size:17px;font-weight:700;color:${f.amountColor}">${f.deltaVal}</div>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:10px;border-radius:var(--r-md);background:var(--bg-elevated);border:1px solid var(--border-hairline);margin-top:8px">
            ${f.cols.map(c => `<div>
              <div style="font-size:10px;color:var(--text-muted);letter-spacing:0.05em">${c.k}</div>
              <div class="mono" style="font-size:13.5px;font-weight:600;color:${c.c};margin-top:2px">${c.v}</div>
              <div style="font-size:11px;color:var(--text-muted);margin-top:1px">${c.s}</div>
            </div>`).join('')}
          </div>
        </div>

        <div class="lineage-box">
          <div class="card-head" style="margin-bottom:6px">
            <div class="card-title" style="font-size:12px">Decision Journey &amp; Causal Evidence Chain</div>
            <span class="card-sub">Click any node for inline Evidence Peek</span>
          </div>
          <div class="lineage-row">
            ${f.chain.map(n => n.edge
              ? `<div class="l-edge" style="min-width:62px"><span class="l-tag ${n.eCls}">${n.edge}</span><div class="l-line ${n.eCls === 'crit' ? 'warn' : n.eCls}"></div></div>`
              : `<div class="l-node ${n.cls}" style="min-width:120px" data-open-peek="${n.peek}"><div class="l-role">${n.role}</div><div class="l-name">${n.name}</div></div>`
            ).join('')}
          </div>
        </div>

        <div class="fw-box">
          <div class="fw-head">
            <div class="fw-title">
              <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>
              ForgeWing · Finding Investigation
            </div>
            <span class="pill pill-ai">Proposed Action · Human-Gated</span>
          </div>
          <div class="fw-text">${f.fwBody}</div>
          <div class="fw-cites">
            <span class="ev-chip" data-open-peek="amend">Amend. 02 §2.1–2.2</span>
            <span class="ev-chip" data-open-peek="msa">MSA-SRS-2026-014</span>
            <span class="ev-chip" data-open-peek="tickets">Tickets_Nov2026.xlsx</span>
          </div>
          <div class="fw-foot"><span>${f.fwFoot}</span><span>Deterministic math verified</span></div>
        </div>
      </div>
    `;

    aEl.innerHTML = f.actionMode === 'human-open' ? `
      <div class="stack-12">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div class="pane-title" style="font-size:13.5px">Authorized Human Decision</div>
          <span class="pill pill-ok">Human Authority</span>
        </div>
        <div style="font-size:12px;color:var(--text-secondary);padding:9px 11px;border-radius:var(--r-md);background:var(--bg-elevated);border:1px solid var(--border-hairline)">
          Attributed human closures are <strong>never overwritten</strong> by automated reprocessing unless underlying source evidence materially changes.
        </div>
        <div class="f-grp">
          <label class="f-lbl"><span>Resolution Disposition</span></label>
          <div class="stack-8">
            <label style="display:flex;gap:8px;padding:9px 10px;border-radius:var(--r-md);border:1.5px solid var(--brand);background:var(--brand-soft);cursor:pointer">
              <input type="radio" name="fdisp" checked style="margin-top:2px" />
              <div><div style="font-size:12.5px;font-weight:600">Hold $3,905.00 Delta · Request Haul Log</div><div style="font-size:11px;color:var(--text-secondary)">Approve base $26,270.00; open contractor follow-up.</div></div>
            </label>
            <label style="display:flex;gap:8px;padding:9px 10px;border-radius:var(--r-md);border:1px solid var(--border-hairline);background:var(--bg-elevated);cursor:pointer">
              <input type="radio" name="fdisp" style="margin-top:2px" />
              <div><div style="font-size:12.5px;font-weight:600">Approve Full Billed Amount ($30,175.00)</div><div style="font-size:11px;color:var(--text-muted)">Override missing mileage with documented rationale.</div></div>
            </label>
            <label style="display:flex;gap:8px;padding:9px 10px;border-radius:var(--r-md);border:1px solid var(--border-hairline);background:var(--bg-elevated);cursor:pointer">
              <input type="radio" name="fdisp" style="margin-top:2px" />
              <div><div style="font-size:12.5px;font-weight:600">Reject Line 6A Billing</div><div style="font-size:11px;color:var(--text-muted)">Return invoice line for contractor resubmission.</div></div>
            </label>
          </div>
        </div>
        <div class="f-grp">
          <label class="f-lbl"><span>Audit Rationale (Required)</span></label>
          <textarea class="f-txt" rows="3">Per Amendment 02 §2.2, long-haul tier ($21.25/CYD) requires per-ticket GPS mileage. Approving base $18.50/CYD ($26,270) and holding $3,905 pending haul export.</textarea>
        </div>
        <div style="display:flex;justify-content:space-between;padding:7px 10px;border-radius:var(--r-md);background:var(--bg-inset);border:1px solid var(--border-hairline);font-size:11.5px">
          <span style="color:var(--text-muted)">Deterministic impact preview:</span>
          <strong style="color:var(--ok-fg)">1 of 2 blockers cleared</strong>
        </div>
        <button class="btn btn-primary" style="width:100%;height:34px;justify-content:center" id="btn-commit-decision">Record Decision &amp; Revalidate</button>
        <button class="btn btn-secondary" style="width:100%;justify-content:center" data-open-peek="amend">Peek Amendment 02 Source</button>
      </div>
    ` : `
      <div class="stack-12">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div class="pane-title" style="font-size:13.5px">Recorded Disposition</div>
          <span class="pill ${f.badgeClass}">${f.badge}</span>
        </div>
        <div class="card" style="background:var(--bg-elevated)">
          <div style="font-size:12px;color:var(--text-secondary)">${f.actionMode === 'settled-human'
            ? 'Closed by <strong>E. Martinez</strong> on Dec 4, 21:48 with verified source anchor. Protected against automated overwrite.'
            : 'Suppressed deterministically by EightForge rule engine with <strong>null actor</strong>. Distinct from human dismissal; automatically reactivates if billing references this table.'}</div>
        </div>
        <button class="btn btn-secondary" style="width:100%;justify-content:center" data-open-peek="audit">View Full Audit Trail</button>
      </div>
    `;

    qEl.querySelectorAll('[data-select-finding]').forEach(el => {
      el.addEventListener('click', () => {
        activeFindingIdx = Number(el.getAttribute('data-select-finding'));
        renderValidator();
      });
    });
    const commitBtn = document.getElementById('btn-commit-decision');
    if (commitBtn) commitBtn.addEventListener('click', triggerBackgroundRevalidate);
    bindPeekTriggers(dEl);
    bindPeekTriggers(aEl);
  }

  function setView(v) {
    const valid = ['portfolio', 'overview', 'documents', 'validator', 'forgewing'];
    if (!valid.includes(v)) v = 'overview';
    document.querySelectorAll('.view').forEach(el => el.classList.toggle('active', el.id === 'view-' + v));
    document.querySelectorAll('.tab[data-view]').forEach(el => el.classList.toggle('active', el.getAttribute('data-view') === v));
    document.querySelectorAll('.nav-btn[data-view]').forEach(el => {
      const target = el.getAttribute('data-view');
      el.classList.toggle('active', target === v || (v !== 'portfolio' && v !== 'forgewing' && v !== 'documents' && v !== 'validator' && target === 'overview'));
    });
    const subbar = document.getElementById('project-subbar');
    const cTitle = document.getElementById('crumb-title');
    const cCode = document.getElementById('crumb-code');
    const cGate = document.getElementById('crumb-gate');
    if (v === 'portfolio') {
      subbar.style.display = 'none';
      cTitle.textContent = 'Operational Portfolio';
      cCode.style.display = 'none';
      cGate.style.display = 'none';
    } else {
      subbar.style.display = 'flex';
      cTitle.textContent = 'Williamson County Debris Recovery';
      cCode.style.display = 'inline-flex';
      cGate.style.display = 'inline-flex';
    }
    if (v === 'validator') renderValidator();
  }

  function setTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', t);
    const lbl = document.getElementById('theme-label');
    if (lbl) lbl.textContent = t === 'dark' ? 'Switch to Light' : 'Switch to Dark';
  }

  function openPeek(key) {
    const data = PEEKS[key] || PEEKS.amend;
    document.getElementById('peek-title').textContent = data.title;
    document.getElementById('peek-sub').textContent = data.sub;
    document.getElementById('peek-body').innerHTML = data.html;
    document.getElementById('peek-backdrop').classList.add('open');
    document.getElementById('evidence-drawer').classList.add('open');
  }
  function closePeek() {
    document.getElementById('peek-backdrop').classList.remove('open');
    document.getElementById('evidence-drawer').classList.remove('open');
  }

  function openCmdk() {
    document.getElementById('cmdk-backdrop').classList.add('open');
    const inp = document.getElementById('cmdk-input');
    if (inp) { inp.focus(); inp.select(); }
  }
  function closeCmdk() {
    document.getElementById('cmdk-backdrop').classList.remove('open');
  }

  function triggerBackgroundRevalidate() {
    const pill = document.getElementById('job-pill');
    const spin = document.getElementById('job-spin');
    const txt = document.getElementById('job-text');
    pill.classList.remove('done');
    pill.classList.add('show');
    spin.style.display = 'inline-block';
    txt.textContent = 'Revalidating Invoice #2026-002…';
    setTimeout(() => {
      pill.classList.add('done');
      spin.style.display = 'none';
      txt.textContent = '✓ Validated · Canonical truth refreshed';
    }, 1400);
  }

  function bindPeekTriggers(root) {
    root.querySelectorAll('[data-open-peek]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        openPeek(el.getAttribute('data-open-peek'));
      });
    });
  }

  // Draggable splitters for resizable 3-pane workbenches
  document.querySelectorAll('.splitter').forEach(splitter => {
    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      splitter.classList.add('dragging');
      const prev = splitter.previousElementSibling;
      const next = splitter.nextElementSibling;
      const isRight = splitter.getAttribute('data-split').endsWith('right');
      const startX = e.clientX;
      const startW = isRight ? next.getBoundingClientRect().width : prev.getBoundingClientRect().width;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const target = isRight ? next : prev;
        const nextW = Math.max(240, Math.min(520, isRight ? startW - dx : startW + dx));
        target.style.width = nextW + 'px';
      };
      const onUp = () => {
        splitter.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Event wiring
  document.querySelectorAll('[data-view]').forEach(el => {
    el.addEventListener('click', () => {
      closePeek();
      setView(el.getAttribute('data-view'));
    });
  });
  bindPeekTriggers(document);

  document.getElementById('btn-collapse-rail').addEventListener('click', () => {
    document.getElementById('app-shell').classList.toggle('rail-collapsed');
  });
  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    setTheme(document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('btn-open-cmdk').addEventListener('click', openCmdk);
  document.getElementById('cmdk-backdrop').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeCmdk(); });
  document.getElementById('btn-close-peek').addEventListener('click', closePeek);
  document.getElementById('peek-backdrop').addEventListener('click', closePeek);
  document.getElementById('btn-revalidate').addEventListener('click', triggerBackgroundRevalidate);

  document.querySelectorAll('[data-cmd-action]').forEach(el => {
    el.addEventListener('click', () => {
      const act = el.getAttribute('data-cmd-action');
      closeCmdk();
      if (act === 'peek-amend') openPeek('amend');
      else if (act === 'revalidate') triggerBackgroundRevalidate();
      else if (act === 'theme') setTheme(document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
      else setView(act);
    });
  });

  // Keyboard-first Linear ergonomics
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdk(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); setView('forgewing'); }
    else if (e.key === 'Escape') { closeCmdk(); closePeek(); }
    else if (e.key === '[' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      document.getElementById('app-shell').classList.toggle('rail-collapsed');
    }
    else if ((e.key === 'j' || e.key === 'k') && document.getElementById('view-validator').classList.contains('active')
      && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      activeFindingIdx = e.key === 'j'
        ? Math.min(FINDINGS.length - 1, activeFindingIdx + 1)
        : Math.max(0, activeFindingIdx - 1);
      renderValidator();
    }
  });

  // Query param bootstrap for direct deep links & deterministic renders
  const p = new URLSearchParams(window.location.search);
  setTheme(p.get('theme') || 'dark');
  setView(p.get('view') || 'overview');
  if (p.get('overlay') === 'cmdk') openCmdk();
  if (p.get('overlay') === 'peek') openPeek(p.get('peek') || 'amend');
  if (p.get('job') === 'active') {
    document.getElementById('job-pill').classList.add('show');
  }
})();
