# EightForge — Information Architecture & Improved Operator Journeys

**Baseline:** `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, commit `76ae6ce`)  
**Principle:** Preserve 100% of EightForge's operational capabilities, canonical truth invariants, and human-authority gates while unifying the experience around how operators actually resolve contract-driven work.

---

## 1. Information Architecture Recommendations

### 1.1 Architectural Thesis: One Operational Spine, Zero Dead Ends

EightForge's current IA forces operators to choose between two disconnected mental models—a **Global Platform** (`Command Center`, `Portfolio`, `Decision Queue`, `Intelligence`, `Documents`) and a **Project Workspace** (`Overview`, `Documents`, `Validator`, `Audit`, plus separate `Resolution Workspace` and `Document Detail` routes).

The redesigned IA resolves this without deleting working capabilities by organizing the entire product around **Four Clear Operational Layers**:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 0 · WORKSPACE SHELL (Slim Left Rail + 48px Contextual Top Bar)    │
│   Global Scope: Projects (Default) · Portfolio Risk · Decision Queue    │
│   Discovery & Rules: Workflow Discovery (FDE) · Validation Rules        │
│   Platform Owner (Gated): Assessment Reviews · Improvement Loop         │
│   Persistent Utilities: ⌘K Command / Search · ForgeWing Context (⌘I)    │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 1 · PROJECT OPERATING FRAME (/platform/projects/[id])             │
│   Pinned 56px Project Header: Breadcrumb · Code · Approval Gate Badge   │
│   · Primary CTA (Revalidate / Resolve Next) · Upload · ForgeWing (⌘I)   │
│   · Project Settings (⋯ -> Archive/Delete moved out of main flow)       │
│                                                                         │
│   5 Cohesive Project Views (in-place switching, URL-synced):            │
│   [Overview & Truth] [Documents & Fields] [Validator] [Resolve] [Audit] │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 2 · CONTEXTUAL INSPECTION & CORRECTION (3-Pane / Split Drawer)    │
│   • Never lose place: clicking any fact, finding, rate, or citation     │
│     opens synchronized Source Evidence + Field/Relational Inspector +   │
│     Typed Human Action without ejecting the user from Project scope.    │
│   • Full-page /platform/documents/[id] & /decisions/[id] remain live    │
│     as canonical deep-link targets sharing the exact same components.   │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 3 · EMBEDDED FORGEWING INTELLIGENCE (Inline + Docked Drawer)      │
│   • Inline contextual callouts on blockers, conflicts, missing docs,    │
│     and rate discrepancies (citing exact source pages/records).         │
│   • Right-docked ForgeWing drawer (⌘I) automatically scoped to current  │
│     project / document / finding — routing through existing             │
│     coordination API (Ask / Guidance / Investigation / Improvement).    │
│   • Strict visual authority contract: "ForgeWing Proposal · Read-only"  │
│     vs. EightForge's typed human action buttons.                        │
└─────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Navigation Mapping (Preserving Every Existing Capability)

No capability is removed merely to simplify a screen. Every live route maps cleanly to a purposeful home:

| Current Route / Capability | Proposed IA Home | Role in Redesigned Experience |
|---|---|---|
| `/platform/projects` + `/platform` (Command Center) | **Projects** (Primary authenticated landing) | Risk-ranked operational project workbench: combines Command Center's critical blockers, exposure, and next action directly into the Projects index so there is one unambiguous home. |
| `/platform/portfolio` | **Portfolio** (Primary nav #2) | Cross-project exposure, vendor risk rollups, and recurring issue distribution for operations managers and leadership. |
| `/platform/decisions` + `[id]` | **Decisions** (Primary nav #3) | Cross-project human decision queue & audit history with crisp `Human Resolved` vs. `System Suppressed` vs. `Recurring / Changed` filters; clicking an item opens its project context or deep-link detail. |
| `/platform/projects/[id]` (`Overview`) | **Project → Overview & Truth** | Compact operational pulse, Approval Gate posture, **Canonical Project Truth** ledger (Contract, Amendments, Rate Schedule, Financial & Ticket-Grain Summary), and Document Precedence overview. |
| `/platform/projects/[id]` (`Documents`) + `/platform/documents/[id]` | **Project → Documents & Fields** | Project document corpus, interactive **Document Precedence & Relationship Chain** (including P3.2 ForgeWing proposals), AND inline **Document Intelligence Split Workspace** (PDF viewer + Field/Relational review + `FactEvidencePanel` corrections). Global `/platform/documents` remains accessible for cross-project document search/intake (requiring project scope on upload). |
| `/platform/projects/[id]` (`Validator`) | **Project → Validator** | Compact Approval Gate strip + 3-pane workspace: Findings & Readiness Queue (left), Relational Lineage & Evidence Inspector (center), Typed Decision / Execution & ForgeWing Explanation (right). |
| `/platform/projects/[id]/resolve` | **Project → Resolve** (first-class sibling tab alongside Validator + deep-link) | Dedicated high-velocity 3-pane **Resolution Workspace** for unresolved extraction values, manual rate links, category reviews, and B4.4 ForgeWing visual readings—visually unified with Validator so moving from a finding to resolving its source case feels seamless. |
| `/platform/projects/[id]` (`Audit`) | **Project → Audit** | Chronological **Decision Journey** timeline tracing `Source Document -> Extracted Fact -> Override/Review -> Validation Run -> Human Decision -> Execution -> Audit Event`, filterable by human vs. system actor. |
| `/platform/workflows/assessment`, `fde-plans/[assessmentId]` | **Operations → Workflow Discovery (FDE)** | Structured collaborative FDE workspace (7-question guided intake, evidence attachments, readiness ladder, evidence waivers) clearly labeled for organizational workflow onboarding. |
| `/platform/rules` (+ `new`, `edit`) | **Operations → Validation Rules** | Deterministic rule catalog and condition/action builder, visually connected to the Validator findings those rules generate. |
| `/platform/workflows/reviews/*`, `improvement-signals`, `/internal/orchestrator` | **Platform Governance** (role-gated section, visible only to platform owners) | Assessment Review Queue, Improvement Signal Triage, Engineering Evidence & Repository Plan Controls, and future Controlled Engineering Investigation surface—cleanly separated from customer operator nav. |
| `/platform/settings` + `ProjectAdminControls` | **Settings** (Rail footer) & **Project Header `⋯` menu** | Org profile, team roles, theme preference (Dark/Light), ForgeWing org entitlement/policy status; destructive project Archive/Delete safely tucked inside Project Settings. |
| Legacy zero-row / redirect routes (`/platform/reviews`, `/platform/issues`, `/platform/agents`, `/platform/dashboard`, `/platform/workspace`) | **Consolidated / Redirected** | Audit history and signals live inside Project Audit, Validator, and Decisions; legacy URLs resolve cleanly via redirects without cluttering top-level navigation. |

---

## 2. Making Field & Relational Intelligence Visible (Without Visual Clutter)

Two individually correct values can still create a wrong operational outcome if their relationship is wrong. The redesign makes both **Field Intelligence** and **Relational Intelligence** legible through three lightweight, repeatable UI patterns:

### Pattern A — The Semantic Field Row (Field Intelligence)
Instead of rendering `2027-02-28 | auto | pipeline_value_fallback`, every extracted field row communicates **four layers in one scannable horizontal strip**:
1. **Semantic Role Label** — e.g., `Contract Expiration Date` (explicitly distinguished from `Execution Date` and `Commencement Date`), with unit/grain chip where applicable (`$/CYD · Ticket-grain`).
2. **Effective Value + Provenance Indicator** — clear visual state pill:
   - `Authoritative` (verified governing truth)
   - `Human Confirmed` (attested by named operator)
   - `Human Corrected` (with struck-through/hoverable prior machine extraction preserved)
   - `Extracted` (machine-read, unreviewed)
   - `Derived` (deterministic rule/rollup calculation)
   - `Proposed` (ForgeWing suggestion — visibly dashed/violet, never solid authoritative)
   - `Conflicting` (two sources disagree — red split badge)
   - `Missing` (required field absent — amber hollow badge)
3. **Inline Evidence Chip** — clickable pill (`MSA p.3 · §4.2` or `Exhibit A · Row 14`) that immediately scrolls and highlights the exact bounding box in the pinned Source Viewer.
4. **Relational Anchor Indicator** — compact count/tag (`Governs 12 invoice lines` or `Superseded by Amend. 02`) that expands the Relational Lineage Strip on click.

### Pattern B — The Deterministic Relational Lineage Strip (Relational Intelligence)
Rather than a chaotic node-and-edge graph that overwhelms non-technical operators, EightForge renders a clean, structured **Left-to-Right Governing Chain** whenever a rate, invoice line, or finding is selected:

```
[ Base Contract ] ──amends (conditional)──▶ [ Amendment 02 ] ──sets rate──▶ [ Rate Schedule Row 6A ]
  MSA-SRS-2026-014                            Effective 2026-06-01            $21.25 / CYD (Haul > 15 mi)
  Base Rate: $18.50/CYD                       Condition: Haul > 15 mi         Status: Conditional Authority
                                                                                      │
                                                                             compared against
                                                                                      ▼
[ Transaction Workbook ] ──substantiates──▶ [ Invoice #2026-002 · Line 6A ] ──triggers──▶ [ Validator Finding ]
  1,420.0 CYD (Ticket-grain)                  Billed: $21.25/CYD · $30,175                 Rate Condition Unverified
  Haul distance column: Missing               Delta vs Base: +$3,905.00                    Action: Verify / Decide
```

- Clicking **any node** in the chain focuses its source evidence in the pinned viewer without leaving the screen.
- Broken, missing, or conditional links display an explicit **amber/red connector pill** (`Condition unverified`, `Unlinked`, `Supersedes`), immediately telling the operator *where* the relational chain breaks.

### Pattern C — Contextual ForgeWing Explanation Card (Embedded AI Brain)
Whenever a chain has uncertainty, conflict, or a missing link, ForgeWing attaches a compact, calm intelligence card directly below the lineage strip:
- **Observation:** *"Invoice #2026-002 bills Line 6A at $21.25/CYD. Base MSA-SRS-2026-014 sets $18.50/CYD, while Amendment 02 authorizes $21.25/CYD only when haul distance exceeds 15 miles. The uploaded ticket workbook records 1,420 CYD across 48 tickets but omits haul mileage."*
- **Citations:** `[MSA p.12]` `[Amendment 02 p.2]` `[Invoice 2026-002 Line 6A]` `[Tickets Sheet · Col G missing]`
- **Recommended Next Steps (Typed Handoffs — never auto-executed):**
  1. `Request / Upload Haul Distance Log` (missing evidence path)
  2. `Record Conditional Rate Decision` (opens EightForge's typed human decision form with `$3,905.00` delta pre-contextualized)
- **Authority Footer:** `ForgeWing Intelligence · Read-only analysis · Human decision required to update Project Truth`

---

## 3. Improved Representative Operator Journeys

### Journey 1 — Resolving a Cross-Document Contract, Amendment & Invoice Rate Discrepancy
*Persona: Invoice Reviewer / Contract Administrator*

| Step | Current Experience (Pain Points) | Redesigned Experience (Coherent Flow) |
|---|---|---|
| **1. Triage** | Lands on Command Center or bare Projects list; opens project; waits on full blocking fetch; scrolls past Admin controls and oversized Approval Gate cards. | Opens **Projects** (sorted by risk); immediately sees `Williamson County Debris · Blocked · $38,420 at risk · 2 blockers`; clicks directly into **Project → Validator** (Tier 1 renders `< 1.5s`). |
| **2. Understand Finding** | Selects finding; evidence drawer shows flat text references; must separately open Documents tab -> Precedence section -> click into MSA -> click into Amendment 02 -> open Invoice. | Selects `RATE_CONDITION_UNVERIFIED · Line 6A ($3,905 delta)` in left pane. Center pane immediately renders the **Relational Lineage Strip** (`MSA $18.50 -> Amend. 02 $21.25 [Haul > 15mi] -> Invoice Line 6A -> Ticket Workbook`) plus **ForgeWing's inline explanation** citing all 4 documents. |
| **3. Inspect Evidence** | Navigating to a document ejects operator from Validator into `/platform/documents/[id]`. | Clicking `[Amendment 02 p.2]` opens the exact highlighted clause in the synchronized Evidence Viewer inside the same 3-pane workbench; clicking `[MSA p.12]` swaps the highlight instantaneously while keeping the finding selected. |
| **4. Decide & Act** | Must decide whether to override a fact, dismiss a finding, or create a task across separate tabs; unclear whether system will overwrite the decision on next run. | Right pane offers EightForge's typed actions: **Upload Supporting Haul Log** OR **Record Human Decision** (Approve conditional rate with documented rationale / Hold `$3,905` delta / Return to contractor). Operator selects *Hold $3,905 pending haul log*, adds reason, submits. |
| **5. Revalidate & Audit** | Manual revalidation wait with unclear background state; audit trail separated. | Non-blocking top-bar pill shows `Revalidating affected invoice…`; finding transitions to `Human Decision Recorded (Held · E. Martinez)` while preserving historical observation; full Decision Journey is immediately inspectable in **Audit**. |

### Journey 2 — Resolving Paused Validation & Correcting Extracted Fields with Provenance
*Persona: Operations Analyst*

| Step | Current Experience | Redesigned Experience |
|---|---|---|
| **1. Encounter Block** | Validator shows a pink alert wall with 8 underlined links (`Correct contractor name source on the document`, etc.); clicking link 1 jumps to `/platform/documents/[id]` and loses the list of remaining 7 fields. | Validator displays a compact **Evidence Readiness Checklist (0 / 4 required fields)** pinned in the left rail. Clicking `Start Guided Review` opens a split-pane drawer: **PDF Page 1 on left, Field Checklist & Correction Form on right**. |
| **2. Verify & Correct** | 5 giant metadata cards (`MAPPING STATUS: auto`, `DERIVATION: pipeline_value_fallback`) crowd out the PDF; user must expand `EVIDENCE ANCHORS` manually. | Active field (`Contracting Authority`) highlights the exact bounding box on Page 1. Machine value shows `Extracted` badge; **ForgeWing Extraction Investigator** notes letterhead match (`Merrow County Emergency Management Agency`). Operator clicks **Use & Verify** or **Correct from Selection**, enters reason, clicks **Save & Next Field**. |
| **3. Preserve Lineage & Complete** | Operator manually navigates back to project and clicks `Revalidate Project`. | Saved field flips to `Human Corrected` (retaining prior machine extraction in hover history); checklist auto-advances (`1 / 4 -> 4 / 4`). Upon the last field, an inline CTA triggers **Revalidate Project** in place and updates Approval Gate live. |

### Journey 3 — Missing Document & Governing Precedence Resolution
*Persona: Project Manager*

| Step | Current Experience | Redesigned Experience |
|---|---|---|
| **1. Ask What's Missing** | Operator guesses between global search bar and `ProjectAskBar`; receives plain text guidance with a `"Go there"` link. | Operator presses `⌘I` (or clicks ForgeWing chip on the `Missing Governing Rate Schedule` gap). ForgeWing reads canonical project context, confirms `Base MSA references Exhibit A Rate Schedule, which is not uploaded`, and distinguishes *absent document* from *uploaded-but-unlinked document*. |
| **2. Upload & Link** | Uploads in global `/platform/documents`, then navigates to project -> Documents -> scrolls 1,600-line `DocumentPrecedenceSection` to link. | Clicks `Upload Exhibit A to Project` directly from the ForgeWing handoff. Upon extraction, ForgeWing's **P3.2 Relationship Proposal** appears inline on the visual Document Family Tree (`Exhibit A --[Attached To]--> Base MSA`) with a single **Review & Save Link** human-authority confirmation button. |

### Journey 4 — FDE Workflow Discovery to Governed System Improvement Loop
*Persona: Operations Owner + Platform Owner (Two Human Authorities)*

| Step | Current Experience | Redesigned Experience |
|---|---|---|
| **1. Workflow Discovery (Customer)** | Bare form page at `/platform/workflows/assessment` with plain underline `"Check assessment status"` link and dense `fde-plans` form. | **Workflow Discovery Workspace** guides the operational owner through structured workflow capture + sample files, displaying an interactive **Process & Friction Map** (Steps -> Bottlenecks -> Evidence Needs -> Adaptation Ladder: *Existing Core / Config / Mapping / Rule / Engineering*). |
| **2. Friction Signal to Governance (Platform Owner)** | Disconnected internal triage page (`/platform/workflows/improvement-signals`) visually divorced from customer friction. | Under the role-gated **Platform Governance** section, recurring operator resolution friction (e.g., *"Unit `CY` unmapped across 4 projects"*) surfaces with anonymized counts, attached engineering evidence digests, and explicit **Two-Authority Handoff** (`Customer Operational Approval` -> `Platform Owner Triage` -> `Repository Plan V2` -> `Linear Projection`). |
