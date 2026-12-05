# EightForge — Premium Flagship Experience Refinement (`Precision` vs. `Intelligence`)

**Worktree & Branch:** `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, baseline commit `76ae6ce`)  
**Visual Reference Basis:** Complete Claude visual reference library (`C:\Dev\eightforge-ui-reference`, 12 surface directories + `FRONTEND-ARCHITECTURE.md` + `UNAVAILABLE-AND-LIMITATIONS.md`), existing 18 mockup plates, and live EightForge frontend code.  
**Execution Boundary:** Design exploration and refinement only. Zero production code, canonical truth, extraction pipelines, migrations, security boundaries, or hosted data were modified. `V1_RELEASE_HOLD` is maintained.

---

## 1. Additional Confirmed Findings from `C:\Dev\eightforge-ui-reference`

Inspecting Claude's full visual reference library surfaced **7 additional high-impact confirmed findings** beyond our initial audit (`01-ux-audit-and-usability-findings.md`). Every finding is paired with an architecture-consistent corrective implementation direction:

| ID | Confirmed Finding (Reference Capture) | Type | Corrective Implementation Direction |
|---|---|---|---|
| **F-14** | **Duplicate "Ask This Project" Boxes + Floating Bottom Bar** (`03-projects/golden-invoice-overview.png`): `ProjectOverview` renders both `ProjectAskBar` *and* `AskProjectSection` stacked back-to-back, plus a floating bottom `Ctrl K / UPLOAD DOCUMENT / VALIDATOR / AUDIT TRAIL` bar that overlaps content and duplicates top chrome. | Functional Workflow + Visual | Retire duplicate `AskProjectSection` once unified into the single contextual ForgeWing drawer (`⌘I`) and inline ForgeWing brief; remove the redundant floating bottom bar in favor of the persistent 46px header + `⌘K` palette. |
| **F-15** | **Misleading Green `RESOLVED` Badges on Un-Evaluated Projects** (`03-projects/golden-invoice-overview.png`): When `VALIDATION STATUS = Not Ready [UNRESOLVED]` and `READINESS = Not Evaluated`, `BLOCKERS: 0` and `WARNINGS: 0` still render green `RESOLVED` badges, falsely implying clean verification. | Functional Workflow (Honest State) | Bind metric badge tones to canonical `validation_status` — when `NOT_READY` / `NOT_EVALUATED`, display neutral `Pending evaluation` instead of green `RESOLVED`. |
| **F-16** | **3,500px Repetitive Wall in Operator Decision Detail** (`07-decisions/decision-detail-open.png`): `DecisionDetailView` stacks 10 nearly identical 5-line text blocks (`SOURCE / VALIDATION / GATE IMPACT / NEXT ACTION / ACTION IMPACT`) vertically, truncates `Owner` to `Unassigne`, and splits status/feedback across 4 separate lower boxes. | Hybrid | Replace the 10-block wall with a crisp **Operational Decision Detail** 2-column frame: Top Executive Summary + Causal Chain Strip, Center Structured Context Table (1 compact row per governing metric), Right Sticky Attribution, Evidence Target & Typed Disposition panel. |
| **F-17** | **Repetitive Copy & Generic `Approve` Control in Standalone Resolution Workspace** (`06-validator/state-review-missing-document-resolve.png`): Repeats the same instruction sentence 5 times in the right column and exposes a generic `Approve` dropdown on a missing-document finding. | Functional Workflow (Runtime Integrity) | Deduplicate investigation copy into structured *Summary / Cited Evidence / Typed Next Steps*, and strictly constrain resolution controls to **finding-specific typed dispositions** (e.g., *Upload Missing Document* or *Confirm Reference Not Required* — never generic financial approval on unrelated findings). |
| **F-18** | **Unbounded Vertical Scroll in Improvement Signal Triage** (`08-forgewing/improvement-signals.png`): Renders full multi-field triage forms and raw 64-character SHA-256 hashes inline for every submission, creating a 5,000px vertical scroll. | Hybrid | Adopt an **Analytical Master-Detail Split** for Platform-Owner Engineering Intelligence: compact scannable submission list on the left; selected submission's approved proposal, ForgeWing repository analysis, collapsible SHA-256 engineering evidence cards, and triage form on the right. |
| **F-19** | **Missing Mobile Navigation Drawer Below `768px`** (`11-responsive/mobile-390-project-overview.png`, `FRONTEND-ARCHITECTURE.md` §Responsive): Below `md`, both top nav links and the side rail vanish completely—leaving zero global navigation menu on mobile while `ARCHIVE / DELETE EMPTY PROJECT` sits in the first mobile viewport. | Functional Workflow + Accessibility | Add an accessible slide-over Mobile Navigation Drawer triggered from the `48px` mobile header, move destructive `ProjectAdminControls` into Project Settings `⋯`, and stack 3-pane workbenches into clean `Queue | Evidence | Action` mobile tabs. |
| **F-20** | **Local Capture Runtime Defects Noted for Engineering Backlog** (`UNAVAILABLE-AND-LIMITATIONS.md`): (1) `portfolioCommandCenter.ts:306` crashes (`split` on null) when a project lacks a `code`; (2) `app/platform/settings/page.tsx` selects `user_profiles.email`, failing against local schema. | Functional (Backend Guard) | Guard nullable `project.code` in `portfolioCommandCenter.ts` and align `settings/page.tsx` profile projection with the canonical `user_profiles` schema + auth session email; render honest `ForgeSurfaceState` recovery banners if partial data fails. |

---

## 2. Three Complementary Workspace Density Modes (One Unified Design System)

Rather than forcing every screen into identical tight micro-chrome, the refined flagship defines **three deliberate presentation densities** sharing the exact same navigation, tokens, and authority model (presentation patterns only — **never** separate products or customer-facing RBAC tiers):

| Density Mode | Surfaces | Typography & Spacing Rhythm | Target Control Size & Information Philosophy |
|---|---|---|---|
| **Executive Experience** | Command Center · Portfolio · Leadership Health Summaries · Public Landing & Auth | Comfortable editorial scale (`22–28px` display titles, `14.5–15px` summary prose, `20–24px` card padding, `16–20px` grid gutters). | Spacious `38–40px` primary actions; maximum 4 high-signal KPI bands; expressive plain-English project health narratives; zero dense badge soup or raw technical columns. |
| **Operational Experience** *(Default for daily project work)* | Project Overview · Project Truth · Operator Decision Detail · Project Audit · ForgeWing Contextual Workspace · FDE Discovery | Balanced legibility (`18–20px` titles, `13.5–14px` body & table text, `12.5px` metadata minimum, `16px` card padding, `14px` vertical rhythm). | `34–36px` comfortable controls; persistent 46px header + 44px project bar; clear primary next action; inline Evidence Peek and embedded ForgeWing briefs. |
| **Analytical Experience** *(With user-adjustable Compact toggle)* | Document Intelligence · Extraction Review · Spreadsheet Intelligence · Rate Schedule Review · Validator · Standalone Resolution Workspace · Engineering Intelligence | High-precision configurable density (`13px` tabular monospace tables, `36–40px` rows or `30px` in user-toggled *Compact* mode, edge-to-edge resizable 3-pane splitters with `1px` hairlines). | `32–34px` toolbar controls; keyboard-first (`J/K`, `⌘K`, `⌘I`, `[`, `Esc`); pinned synchronized PDF/spreadsheet evidence; collapsible technical provenance disclosures. |

---

## 3. Readability, Accessibility & Runtime Integrity Upgrades

### 3.1 Readability & Ergonomics (Eliminating Operator Fatigue)
- **Retire Micro-Text & Badge Soup:** Minimum UI metadata raised from `10px` ALL-CAPS tracking to **`12px–12.5px` sentence-case Medium**; body and table reading text raised to **`13.5px–14px`** (`13px` in Compact Analytical mode only, user-selectable via a persistent `Density: Comfortable | Compact` toggle).
- **Strict Badge Discipline:** Maximum **2 semantic pills per row/header** (one Status/Authority badge + one optional Grain/Evidence chip), eliminating competing multi-pill clusters seen in `B1-01` and `decision-detail-open.png`.
- **Interactive Target Sizes & Focus:** Minimum `34–36px` button/input height in Operational/Executive modes (`32px` analytical toolbars), high-contrast `2px` violet `:focus-visible` outlines, WCAG AA+ contrast (`≥ 4.5:1` text, `≥ 3:1` borders/controls) in both Dark and Light themes, and full `@media (prefers-reduced-motion: reduce)` compliance.

### 3.2 Runtime Integrity Guardrails (Prototype vs. Production Contract)
1. **No Fake Timed Validation Success:** Interactive prototypes explicitly mark preview controls as *"Illustrative prototype preview — production status updates strictly from authoritative server validation runs (`validation_runs`)"*.
2. **Finding-Specific Typed Dispositions Only:** Validator and Standalone Resolution Workspace render **only** the typed dispositions valid for that exact finding class (e.g., Conditional Rate Hold vs. Source-Bound Date Correction vs. Missing Document Upload/Confirmation vs. Unit Recurrence Review) — never generic financial options on unrelated findings.
3. **No Implied Bypass of Mandatory Evidence or Approval Gates:** UI copy and action controls explicitly state when mandatory evidence (such as Amendment 02 §2.2 GPS mileage or Gate 1–3 source qualification) prevents settlement, and never imply a human click silently overrides mandatory evidence requirements without recording a governed exception/hold.
4. **Auth, Tenancy & Non-RBAC Boundary:** Preserves existing Supabase auth, organization isolation, and platform-owner grant ledger (`resolveWorkflowPlatformReviewAccess`); introduces zero new customer-facing RBAC roles.

---

## 4. Two Refined Flagship Variations (Side-by-Side Comparison)

Both variations share **100% of the same layout architecture, components, navigation, 3-tier density system, and CSS token contract**—ensuring **one single production implementation** with zero architectural fork:

| Dimension | Variation A · **Flagship Precision** | Variation B · **Flagship Intelligence** |
|---|---|---|
| **Visual Character** | **Apple + Linear surgical clarity.** True neutral obsidian (`#09090D` / `#101015` / `#17171E`) with crisp 1 px borders, minimal surface ornamentation, calm monochromatic hierarchy, and disciplined violet strictly on primary actions and focus states. | **EightForge Signature Futuristic Intelligence.** Deeper obsidian-midnight atmosphere (`#07070C` / `#0D0E16` / `#141623`) with subtle top-horizon violet luminosity, sculpted luminous top-sheen on the Executive Health & Governing Lineage canvas, and an elevated, unmistakable ForgeWing intelligence aura. |
| **Typography & Hierarchy** | Ultra-quiet, crisp optical balance; numbers and text lead with zero atmospheric lift; feels like an executive macOS / Linear precision instrument. | Stronger display contrast on Executive Health narratives and Project Truth headlines; luminous violet/cyan hairline connectors accentuate relational intelligence and ForgeWing reasoning. |
| **ForgeWing Visual Presence** | Clean, understated violet left-rule + subtle tinted surface + crisp `Proposed Action · Human-Gated` badge. | Expressive luminous violet horizon rim, animated-optional investigation progress ribbon (respecting reduced-motion), and unmistakable AI-brain visual continuity across Command Center, Project Truth, Validator, and FDE. |
| **Brand Differentiation** | Highest timeless restraint and zero visual fatigue over 8-hour review shifts; closer to Apple/Linear/Vercel minimalism. | Strongest immediate "wow" differentiation in enterprise demos—echoing the sophistication of EightForge's existing `PublicLanding` visual identity inside the authenticated platform. |
| **Light-Mode Parity** | Crisp Apple Cool Alabaster (`#F5F5F8` / `#FFFFFF`), neutral hairline borders, subtle ambient shadow. | Luminous Pearl Alabaster (`#F4F4FA` / `#FFFFFF`) with whisper-soft violet tint on ForgeWing & Lineage intelligence bands. |
| **Recommended Role** | Best baseline for **Analytical** prolonged review workbenches (Documents, Spreadsheets, Rates, Validator). | Best signature expression for **Executive & Operational** surfaces (Command Center, Portfolio, Project Overview, ForgeWing, FDE). |

---

## 5. Completed 17-Surface Design Coverage Matrix (Implemented vs. Proposed Future)

| # | Surface | Density Mode | Current Implementation Status (`76ae6ce`) | Design Coverage & Visual Mockup Status |
|---|---|---|---|---|
| **1** | **Command Center** | Executive | Implemented (`app/platform/page.tsx`) | **Mocked** — Precision & Intelligence Dark + Light (`precision-executive-command.png`, `intelligence-executive-command.png`) |
| **2** | **Portfolio** | Executive | Implemented (`PortfolioCommandCenter.tsx`, null-code bug F-20) | **Mocked** — Unified inside Executive Command & Portfolio (`flagship-dark/light-portfolio.png`, `precision/intelligence-executive-command.png`) |
| **3** | **Project Overview** | Operational | Implemented (`ProjectOverview.tsx`, 1,842 LOC) | **Mocked** — Precision Dark/Light & Intelligence Dark (`precision-operational-overview.png`, `intelligence-operational-overview.png`, `precision-light-overview.png`) |
| **4** | **Document Intelligence** | Analytical | Implemented (`DocumentDetailExperience.tsx`, `DocumentSourceViewer.tsx`, `FactEvidencePanel.tsx`) | **Mocked** — Dark & Light (`flagship-dark/light-documents.png`, `horizon-documents.png`) |
| **5** | **Project Truth** | Operational | Implemented (`resolveCanonicalProjectTruthSections`, `DocumentPrecedenceSection`, `CeilingHoldNotice`) | **Mocked** — Governing Terms Ledger + Connected Relational Lineage across Precision & Intelligence Overview plates |
| **6** | **Spreadsheet Intelligence** | Analytical | Implemented (`SpreadsheetReviewSurface.tsx` — ticket-grain CYD vs. row-grain cost) | **Mocked (NEW)** — Multi-sheet Ticket Workbook & Grain Reconciliation (`precision-analytical-spreadsheet-rates.png`) |
| **7** | **Rate Schedule Review** | Analytical | Implemented (`DocumentIntelligenceWorkspace`, `ManualRateLinkResolutionPanel`) | **Mocked (NEW)** — Split Rate Schedule & Invoice-to-Contract Rate Link Inspector (`precision-analytical-spreadsheet-rates.png`) |
| **8** | **Validator** | Analytical | Implemented (`ValidatorTab.tsx`, `ValidatorEvidenceDrawer`) | **Mocked** — Intelligence & Precision Dark/Light (`intelligence-analytical-validator.png`, `flagship-dark/light-validator.png`) |
| **9** | **Standalone Resolution Workspace** | Analytical | Implemented (`/platform/projects/[id]/resolve`, B4.4 value reading + B5-C preview) | **Mocked (NEW)** — B4.4 Visual Source Crop + ForgeWing Value Reading + Finding-Specific Typed Actions (`precision-analytical-resolve.png`) |
| **10** | **Operator Decision Detail** | Operational | Implemented (`/platform/decisions/[id]`, `DecisionDetailView.tsx`) | **Mocked (NEW)** — Structured 2-Column Decision Detail replacing 3,500px vertical wall (`precision-operational-decision-detail.png`) |
| **11** | **Project Audit** | Operational | Implemented (`ProjectAuditForge.tsx`, `ApprovalActionTimeline`) | **Mocked (NEW)** — Full-Page Chronological Decision Journey with Human vs. System Actor filters (`intelligence-operational-audit.png`) |
| **12** | **ForgeWing Contextual Intelligence** | Cross-Cutting | Implemented coordination (`ProjectAskBar`, `OperatorGuidanceCard`, B4.4, P3.2); live unified contextual drawer **proposed** | **Mocked** — Embedded across Overview, Documents, Validator, Resolve + dedicated workspace (`flagship-dark/light-forgewing.png`) |
| **13** | **FDE (Forward Deployed Engineering)** | Operational | Partially implemented (`/workflows/assessment`, `/fde-plans/[id]`); collaborative process canvas & org mapping layer **evolving/proposed** | **Mocked** — FDE Collaborative Discovery, 7-Step Intake Harmony & 5-Rung Adaptation Ladder (`intelligence-engineering-fde.png`, `flagship-dark/light-forgewing.png`) |
| **14** | **Engineering Intelligence** | Analytical (Platform Owner) | Improvement Signals (`/workflows/improvement-signals`) & Plan V2 **implemented**; Controlled Engineering Investigation UI **proposed future** (API implemented, code ceiling disabled) | **Mocked (NEW)** — Master-Detail Improvement Triage + Repository Plan V2 + Proposed Controlled Engineering Investigation drawer (`intelligence-engineering-fde.png`) |
| **15** | **Landing Page** | Executive (Public) | Implemented & QA-passed (`PublicLanding.tsx`, `design-qa.md`) | **Mocked (NEW)** — Harmonized Landing visual check confirming brand continuity (`precision-public-responsive-states.png`) |
| **16** | **Authentication** | Executive (Public) | Implemented (`app/login/page.tsx`) | **Mocked (NEW)** — Refined Obsidian/Light Sign-In harmonized to flagship system (`precision-public-responsive-states.png`) |
| **17** | **Responsive (`390px` / `820px`) & Background/Error States** | Adaptive | Mobile nav missing (F-19); blocking full-payload load (F-09) | **Mocked (NEW)** — `390px` Mobile Nav Drawer + Honest Tiered Skeleton, Background Job & Partial-Evidence Error States (`precision-public-responsive-states.png`) |

---

## 6. Consolidated Frontend Implementation Recommendation

**Recommendation:** Adopt **Flagship Precision** as the core structural & typographic standard across **Analytical** workbenches (Documents, Spreadsheets, Rates, Validator, Resolve, Engineering Intelligence), infused with **Flagship Intelligence's** restrained obsidian-violet depth, expressive Executive Health narrative cards, and sculpted ForgeWing visual identity across **Executive & Operational** surfaces (Command Center, Portfolio, Project Overview, Project Truth, ForgeWing, FDE)—delivered through **one single CSS variable & component architecture** with a user-accessible Dark/Light theme toggle and Analytical Compact density toggle.

### Single Architecture-Safe Implementation Path (Post-Approval Only, Maintaining `V1_RELEASE_HOLD`)
1. **Phase 1 — Unified Design System & Token Consolidation:** Dual-mode semantic variables in `lib/theme/colors.ts`, `next/font/google` (`Inter`, `Space Grotesk`, `JetBrains Mono`), shared `Button` / `Input` / `Modal` / `ProvenanceBadge` / `DecisionStateBadge` / `ForgeWingCard` / `RelationalLineageStrip` primitives, and removal of all 419 hardcoded hex overrides.
2. **Phase 2 — Unified Shell, Responsive Mobile Drawer & Executive Surfaces:** Replace dual nav (`shell.tsx`) with collapsible rail + `46px` header + `390px` mobile drawer + `⌘K` palette; fix `F-20` (null project code guard & settings profile schema); consolidate Command Center & Portfolio into the Executive experience.
3. **Phase 3 — Operational & Analytical Core Workbenches:** Upgrade Project Overview (removing duplicate `AskProjectSection` `F-14`, fixing `F-15` honest badges, moving `ProjectAdminControls` into `⋯`), embed resizable 3-pane Documents/Fields & inline Fact Correction, upgrade Validator & Standalone Resolution Workspace with finding-specific typed dispositions (`F-17`), and apply tiered `useProjectWorkspaceData` loading with honest non-blocking job/error states.
4. **Phase 4 — Decision Detail, Full-Page Audit, Spreadsheets/Rates, FDE & Platform Owner Governance:** Refactor `DecisionDetailView` (`F-16`), `ProjectAuditForge`, `SpreadsheetReviewSurface`, FDE Discovery, and Master-Detail Improvement Signal Triage (`F-18`) onto the shared flagship components.
