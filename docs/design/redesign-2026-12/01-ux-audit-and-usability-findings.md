# EightForge — Current UI/UX Audit & Operator Usability Findings

**Scope:** Isolated design exploration worktree `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, baseline commit `76ae6ce`)  
**Evidence Basis:** Direct code inspection of all 16 UI review areas across `app/`, `components/`, and `lib/theme/`, plus visual inspection of live operator browser acceptance captures (`docs/audits/v1-operator-browser-acceptance-2026-12-01/screenshots/`).  
**Execution Boundary:** Design audit and architectural recommendations only. No production code, canonical truth, extraction logic, or security boundaries were modified.

---

## 1. Implementation Reality vs. Architectural Direction

Before critiquing screens, EightForge's shipped UI must be separated from documented architectural intent so redesign decisions rest on verified reality:

| Area | Currently Implemented (`76ae6ce`) | Documented Direction / Evolving Capability |
|---|---|---|
| **Global Shell & Navigation** | Dual chrome in `components/platform/shell.tsx`: 64 px fixed top bar (`Portfolio`, `Command Center`, `Projects`, `Intelligence`, workspace pill, `AskEightForgeCommandBar`, 3 icon buttons, `Sign out`) + 272–288 px sticky left rail (`Operational Intelligence / System Active` box, `Upload Document`, `Command Center`, `Portfolio`, `Decision Queue`, `Intelligence`, `Documents`, duplicate `Sign out`). | `docs/forge-ux-architecture.md` and `PRODUCT_ALIGNMENT.md` target a project-first workspace hierarchy (`Workspace -> Project -> Forge -> Item Detail`) without competing global destinations. |
| **Project Workspace** | `/platform/projects/[id]` renders `ProjectOverview.tsx` (1,842 LOC) with 4 hash/query tabs (`Overview`, `Documents`, `Validator`, `Audit` via `lib/projectForgeNavigation.ts`), `ProjectAskBar`, `DocumentPrecedenceSection` (1,617 LOC), `A2EvidenceReviewPanel`, and `ProjectAdminControls`. | Unified operating frame with compact Project Pulse and tiered workspace loading (`useProjectWorkspaceData` currently blocks initial render on full project fetch + 1,000-row transaction pagination). |
| **Document Intelligence & Fact Correction** | Split across two implementations: `ProjectDocumentsForge.tsx` (915 LOC, read-only `DocumentSourceViewer`) inside projects vs. `/platform/documents/[id]` (`DocumentDetailExperience.tsx`, 1,139 LOC) hosting `FactEvidencePanel.tsx` (1,452 LOC) for `document_fact_overrides`, review confirmations, and anchor capture. | Single continuous project-scoped inspection and correction surface without losing project/validator context. |
| **Validator & Resolution Workspace** | Two adjacent workbenches: `ValidatorTab.tsx` (1,276 LOC) inside `/platform/projects/[id]` (Approval Gate + Readiness Gaps + Findings + `ValidatorEvidenceDrawer`) and `/platform/projects/[id]/resolve` (`ResolutionWorkspace.tsx`, 841 LOC — 3-pane queue / source page / typed decision form with B4.4 gated ForgeWing value readings). | Seamless progression from Validator findings and extraction uncertainty into evidence-first resolution and typed human authority. |
| **Operator Decisions** | Global `/platform/decisions` (1,406 LOC) + `/platform/decisions/[id]` (`DecisionDetailView.tsx`, 1,162 LOC) + legacy `/projects/[projectId]/decisions` + project-scoped `ProjectDecisionExecutionCard`. Supports system `suppressed` disposition vs. human dispositions (`76ae6ce`, `8659052`, `c5a91aa`). | Decision disposition and recurrence history integrated into project validation/resolution flow with clear visual separation between system-suppressed and human-resolved states. |
| **ForgeWing (AI Operator)** | Split across 5 surfaces: `AskEightForgeCommandBar` (global header), `ProjectAskBar` + `OperatorGuidanceCard` (project-level coordination routing to Ask / Guidance / General Investigation + Sonnet 5.5 / Opus 5.5 selector), `CaseInvestigationPanel` & B4.4 value readings (Resolution Workspace), `RelationshipProposalsPanel` (P3.2 amends prefill), and `FactEvidencePanel` field investigation. | Single embedded operational intelligence brain (`docs/architecture/forgewing.md`: *"Broad intelligence, automatic investigation, narrow authority"*), encountered contextually where needed without chat fragmentation. |
| **Engineering Investigation & Improvement Orchestrator** | API-only controlled engineering investigation (`POST /api/internal/forgewing/engineering-investigation`, code ceiling disabled, no platform UI yet); `/internal/orchestrator` (dev-only); `/platform/workflows/improvement-signals` (platform-owner triage queue + `EngineeringEvidencePanel` + `ImprovementLifecyclePanel` + `RepositoryPlanRunControl`). | Governed platform-owner operational loop connecting recurring customer friction and engineering evidence to reviewed repository plans and Linear projections. |
| **Forward Deployed Engineering (FDE)** | Live intake & review scaffold: public landing CTA -> `/platform/workflows/assessment` (7-question `WorkflowIntakeDialog` + attachments) -> `/platform/workflows/reviews` + `[assessmentId]` -> `/platform/workflows/fde-plans/[assessmentId]` (evidence waivers, late document uploads, readiness & intake plan cards). | Collaborative operational discovery workspace translating messy organizational workflows into configuration, mappings, rules, or engineering plans (`docs/architecture/forward-deployment.md`). |
| **Settings & Rules** | `/platform/settings` (read-only profile, org metadata, team member table, sign out), `/platform/rules` (+ `new`, `[id]/edit`, `RuleForm` / `ConditionsBuilder` / `ActionBuilder`), `ProjectAdminControls` (archive/delete project). | Organization configuration & customer mapping layer (explicitly audited as an open B8 architectural gap in `forward-deployment.md`). |

---

## 2. Confirmed Current UI/UX Findings (All 16 Review Areas)

Every confirmed finding below is categorized by **Type** (`Visual` vs. `Functional Workflow` vs. `Hybrid`), **Severity** (`P0` Critical, `P1` High, `P2` Medium), **Verified Evidence**, and paired with an architecture-consistent **Corrective Implementation Direction**.

### F-01 · Dual Navigation Chrome Collision, Overflow, and Structural Contradiction
- **Areas:** Application Shell, Navigation
- **Type:** Hybrid (Visual + Functional Workflow) | **Severity:** P0
- **Confirmed Evidence:**
  - `components/platform/shell.tsx` renders both `PlatformTopNav` (fixed 64 px) and `PlatformSideRail` (272–288 px).
  - Live acceptance screenshots (`B3-05`, `B4-04`, `B7-11`, `B8-08`) show severe responsive breakage in the top header: the brand wordmark truncates to `EIG...`, `COMMAND CENTER` wraps onto two lines, `Ask EightForge...` clips to `Ask EightForg`, and right-side utility icons clip off the viewport edge.
  - Navigation topology is self-contradictory: `Command Center`, `Portfolio`, and `Intelligence` are duplicated in both bars; `Projects` exists *only* in the top bar; `Decision Queue` and `Documents` exist *only* in the side rail; `Sign out` is duplicated in both bars; `Validator`, `Resolution Workspace`, `Workflows / FDE`, and `Rules` have no coherent placement.
- **Corrective Implementation Direction:**
  - Consolidate to a single, collapsible, slim left navigation rail (`220 px` expanded / `56 px` collapsed) paired with a minimal `48 px` contextual top breadcrumb & command bar (`⌘K` ForgeWing command palette + active scope + account/theme menu).
  - Keep every existing route reachable through clean hierarchical grouping (`Workspace`: Projects, Portfolio, Decisions; `Operations`: Workflow Discovery / FDE, Rules; `Platform` [owner-gated]: Assessment Reviews, Improvement Signals; `System`: Settings), eliminating duplicate nav entries and duplicate Sign Out chrome.

### F-02 · Header & Metadata Chrome Bloat Pushes Core Work Below the Fold
- **Areas:** Document Intelligence Workspace, Validator, Project Overview
- **Type:** Hybrid (Visual + Functional Workflow) | **Severity:** P0
- **Confirmed Evidence:**
  - Live screenshot `B1-01-document-header.jpg` (`DocumentDetailExperience.tsx`): Before an operator sees a single extracted fact or source page, the screen stacks a breadcrumb, 4 metadata pills (`PROJECT CONTEXT`, `LINKED PROJECT`, `CONTRACT`, `APPLICATION/PDF`), a large H1, a `needs_review` pill, 3 lines of prose, a 2×2 grid of 4 bordered cards (`PROJECT CONTEXT`, `PROCESSING`, `EXTRACTION VERSION`, `FILE ACTIONS`), 4 additional summary pills, and 5 navigation/file buttons (`Project Documents`, `Back to Documents`, `Back to Project`, `Open File`, `Download`).
  - Live screenshots `B4-04` and `B7-11` (`ValidatorTab.tsx`): The Approval Gate container duplicates status (`Blocked` / `Not Ready` as both banner heading and a large metric card), wraps 3 oversized metric cards (`TOTAL AMOUNT`, `CRITICAL MISMATCHES`, `APPROVAL STATE`), then stacks full-width `APPROVAL READINESS GAPS` cards—pushing the actual findings table and evidence drawer entirely below the fold.
- **Corrective Implementation Direction:**
  - Replace multi-row metadata card grids with a single **48–56 px Sticky Operational Ribbon** (document/project identity, canonical posture badge, key numerical pulse inline, primary action, overflow menu).
  - Move `Approval Gate` to a compact horizontal status band (`72–88 px` max height) that immediately exposes the **3-pane Findings / Evidence & Lineage / Decision & Action** workspace above the fold at `1440×900` and `1280×800`.

### F-03 · Split Document-Detail & Fact-Correction Architecture Breaks Operator Flow
- **Areas:** Document Management, Document Viewer, Extraction Review, Validator
- **Type:** Functional Workflow | **Severity:** P0
- **Confirmed Evidence:**
  - `ProjectDocumentsForge.tsx` (inside `/platform/projects/[id]`) embeds `DocumentSourceViewer` in **read-only mode** with zero `document_fact_overrides` write hooks (`PRODUCT_ALIGNMENT.md` §3.3, verified in current code).
  - Fact correction (`FactEvidencePanel.tsx`) lives exclusively on `/platform/documents/[id]`.
  - In `B3-05-paused-panel-field-links.jpg`, a paused validation banner renders 8 underlined deep-links (`Correct contract date on the document`, `Correct contractor name source on the document`, etc.), forcing the operator to bounce back and forth across routes 7+ times with full page reloads and loss of Validator scroll/selection context.
- **Corrective Implementation Direction:**
  - Preserve `/platform/documents/[id]` as a canonical full-screen deep-link route, while embedding a **context-preserving Slide-Over / Split Fact Correction Drawer** directly inside the Project Documents and Validator surfaces that calls the exact same `/api/documents/[id]/facts/override`, `/facts/review`, and `/facts/anchor` endpoints and `FactEvidencePanel` logic.
  - Turn paused-validation missing-field lists into an **interactive sequential review checklist** pinned beside the live PDF page so operators resolve all 7 fields in one continuous pass and trigger Revalidate in place.

### F-04 · Severe Design Token Drift & Competing Visual Languages
- **Areas:** Project Overview, ForgeWing, Shared Components, Global CSS
- **Type:** Visual | **Severity:** P1
- **Confirmed Evidence:**
  - Automated scan of `components/` and `app/` revealed **419 hardcoded hex colors** bypassing `lib/theme/colors.ts` (`ProjectOverview.tsx`: 279, `ImprovementRequestPanel.tsx`: 72, `ProjectAskBar.tsx`: 45, `OperatorGuidanceCard.tsx`: 15, `A2EvidenceReviewPanel.tsx`: 8).
  - In `B4-04`, the top-nav active indicator uses `#8B5CFF` electric purple while the `VALIDATOR` tab underline directly below uses hardcoded `#3B82F6` Tailwind blue (`ProjectOverview.tsx` line 145).
  - Radius geometry conflicts across sibling primitives: `ForgeSurfaceState` uses `rounded-sm`, `ForgeMetricCard` defaults to `rounded-2xl` (supporting `sm`/`lg`), `ForgeDetailPanel` defaults to `rounded-sm` (supporting `sm`/`xl` = `rounded-3xl`), `Card` uses `rounded-2xl`, `LoginPage` and `ProjectsPage` modal use `rounded-lg`/`rounded-md`, and `shell.tsx` mixes `rounded-full`, `rounded-2xl`, `rounded-xl`, and `rounded-r-xl`.
  - `app/globals.css` duplicates `.glass-panel` (lines 55 and 75), aliases three separate token namespaces (`--ef-*`, legacy `--ef-bg`, `--ob-*`), and declares `@theme inline` references to `--font-geist-sans`/`--font-geist-mono` that are never loaded in `app/layout.tsx` while importing `Space Grotesk` via a render-blocking CSS `@import`.
  - No light-mode token architecture exists; all surfaces are locked to a single deep-navy palette (`#07071A`), creating eye strain during prolonged contract/spreadsheet reading.
- **Corrective Implementation Direction:**
  - Establish a single semantic CSS custom property layer in `lib/theme/colors.ts` supporting both `dark` and `light` modes (`data-theme="dark" | "light"`), retire hardcoded hex values in all 5 offending files, standardize radii (`4px` controls, `8px` cards/tables, `12px` drawers/modals, `9999px` status dots/pills only), load fonts via `next/font/google`, and standardize icons on `lucide-react` (retiring inline SVG duplicates in `shell.tsx`).

### F-05 · Internal Technical Jargon & Raw System State Exposed to Business Operators
- **Areas:** Extraction Review, Document Intelligence, Project Truth, Validator, Operator Decisions
- **Type:** Hybrid (Visual + Functional Workflow) | **Severity:** P1
- **Confirmed Evidence:**
  - Screenshots `B1-01`, `B3-06`, and `B8-08` expose raw backend enum/schema tokens directly in primary UI cards: `needs_review`, `document_intelligence:v2`, `pipeline_value_fallback`, `MAPPING STATUS: auto`, `DISPLAY SOURCE: auto`, `DERIVATION: direct`, `Actor: 7a473578...`, and `contractor name source`.
  - `B3-06` allocates 5 boxed cards (`MAPPING STATUS`, `DISPLAY SOURCE`, `DERIVATION`, `REVIEWED BY`, `REVIEWED AT`) to communicate a single provenance state (*Extracted automatically · Unreviewed*), while collapsing `EVIDENCE ANCHORS (2)` behind a closed accordion at the bottom.
- **Corrective Implementation Direction:**
  - Introduce a unified **Provenance & Verification Badge Grammar** that translates backend states into human-readable operational language (`Extracted`, `Derived`, `Proposed by ForgeWing`, `Confirmed`, `Human Corrected`, `Authoritative`, `Conflicting`, `Missing`), with technical derivation codes (`pipeline_value_fallback`, extractor version, actor UUID) tucked into a compact hover popover / collapsible `Technical Diagnostics` disclosure.
  - Elevate `Evidence Anchors` to the primary level beside the value rather than burying them below metadata cards.

### F-06 · Field & Relational Intelligence Is Invisible or Buried in Long Vertical Accordions
- **Areas:** Project Truth, Contract & Rate Information, Document Precedence, Extraction Review
- **Type:** Functional Workflow | **Severity:** P1
- **Confirmed Evidence:**
  - EightForge's core differentiator—connecting *Contract -> Amendment -> Rate Schedule -> Service / Unit / Rate -> Contractual Condition -> Invoice Line -> Ticket Rollup*—is split across disconnected 1,000+ LOC components (`DocumentPrecedenceSection.tsx` 1,617 LOC, `ProjectFactsForge.tsx` 1,022 LOC, `FactLedger.tsx` 831 LOC, `ValidatorEvidenceDrawer.tsx` 1,034 LOC, `ManualRateLinkResolutionPanel.tsx`).
  - Operators inspecting an invoice rate discrepancy cannot visually trace in one glance: *(a)* which contract clause established the base rate, *(b)* whether Amendment 02 supersedes it under conditional applicability, *(c)* how the unit (`CY` vs `CYD`) and service description map, and *(d)* which ticket rows substantiate billed quantity.
  - `ProjectOverview.tsx` presents contract facts as flat rows without visual distinction between semantic field roles (e.g., *Execution Date* vs. *Commencement Date*, *Contractual Rate* vs. *Prevailing Wage*, *Ticket-Grain CYD* vs. *Row-Grain Extended Cost*).
- **Corrective Implementation Direction:**
  - Introduce a compact **Relational Lineage Strip & Context Graph Drawer** (not a noisy force-directed spiderweb—a deterministic, left-to-right **Authority & Dependency Chain**: `Governing Base Contract -> Superseding Amendment -> Applicable Rate Row -> Billed Invoice Line -> Substantiating Tickets`).
  - Render explicit **Semantic Field Role Tags** and **Grain Indicators** (`Ticket-grain` vs. `Row-grain` / `Invoice-grain`) alongside every metric and extracted field so operators understand *what a value means* and *why it governs*, not merely its raw string.

### F-07 · ForgeWing Feels Fragmented Across Five Disconnected Entry Points
- **Areas:** ForgeWing, Project Overview, Validator, Resolution Workspace, Extraction Review
- **Type:** Functional Workflow | **Severity:** P1
- **Confirmed Evidence:**
  - Currently, ForgeWing capabilities are scattered across:
    1. `AskEightForgeCommandBar` (top shell search box)
    2. `ProjectAskBar` + `OperatorGuidanceCard` (an embedded form + hardcoded blue/slate card inside `ProjectOverview`, exposing a raw model dropdown for Sonnet 5.5 / Opus 5.5)
    3. `FactEvidencePanel` field investigation button (inside `/platform/documents/[id]`)
    4. `RelationshipProposalsPanel` (inside `DocumentPrecedenceSection`, P3.2 amends prefill)
    5. `CaseInvestigationPanel` & B4.4 value reading suggestion cards (inside `/platform/projects/[id]/resolve`)
  - None of these share a unified visual identity or persistent contextual drawer; `OperatorGuidanceCard.tsx` uses a plain `"Go there"` underlined link (`#93C5FD`) on a generic slate box (`#0B1020`), and operators must guess which surface answers *"Why is this flagged?"* vs. *"What document am I missing?"*.
- **Corrective Implementation Direction:**
  - Unify all AI touchpoints under one **Contextual ForgeWing Layer** with a consistent visual signature (subtle violet intelligence accent, explicit `"Proposal · No truth changed"` authority badge, cited evidence chips, and typed handoff actions to EightForge's existing write paths):
    - **Inline Intelligence Callouts** directly on findings, conflicting facts, missing documents, and rate mismatches (showing *What ForgeWing observed*, *Why it matters*, *Supporting citations*, and *Next operator action*).
    - **Docked Right-Side ForgeWing Context Drawer (`⌘I` / `Ask ForgeWing`)** automatically scoped to the active project, document, field, or finding—retaining `ProjectAskBar`'s coordination router (`operator_guidance` / `project_ask` / `general_investigation` / `propose_improvement`) while tucking model selection (Sonnet 5.5 default / Opus 5.5 opt-in) into a subtle footer control rather than primary form clutter.

### F-08 · Destructive Admin Controls Misplaced Above Primary Operational Tabs
- **Areas:** Project Overview, Settings & Configuration
- **Type:** Functional Workflow | **Severity:** P1
- **Confirmed Evidence:**
  - Live screenshot `B4-04-project1-not-ready-before-revalidate.jpg` shows `ARCHIVE` and `DELETE EMPTY PROJECT` buttons (`ProjectAdminControls.tsx`) rendered directly *above* `THE FORGE` tab navigation (`OVERVIEW / DOCUMENTS / VALIDATOR / AUDIT`) inside the active workspace scroll stream.
- **Corrective Implementation Direction:**
  - Relocate `ProjectAdminControls` into a dedicated **Project Settings popover/sub-view** accessible from the Project Header `⋯` menu, keeping destructive lifecycle actions completely separated from daily operational review controls.

### F-09 · Blocking Full-Payload Workspace Fetch Degrades Perceived Responsiveness
- **Areas:** Project Overview, Validator, Document Management
- **Type:** Functional Workflow | **Severity:** P1
- **Confirmed Evidence:**
  - `app/platform/projects/[id]/page.tsx` gates the entire page render on `useProjectWorkspaceData(id)`, which eagerly loads documents, reviews, decisions, tasks, activity events, members, validation findings, evidence, execution items, document relationships, AND paginates `transaction_data_rows` in 1,000-row loops (`lib/useProjectWorkspaceData.ts` lines 45–47) before showing even the project header.
  - Loading fallback is a stark 2-line text message (`Back to projects / Loading project overview...`), with no skeleton structure or background-processing continuity.
- **Corrective Implementation Direction:**
  - Align frontend rendering with `PRODUCT_ALIGNMENT.md` Phase C tiered loading: render the Project Shell + Tier 1 summary immediately (`< 1.5 s`) with structured skeletons, hydrate Tier 2 (active tab) asynchronously, and fetch Tier 3 (raw transaction rows, full activity history, PDF page renders) strictly on demand—paired with a non-blocking background job status indicator in the header for reprocessing/revalidation runs.

### F-10 · Human Decision Integrity & System Disposition Distinction Needs Stronger Visual Grammar
- **Areas:** Operator Decisions, Validator, Audit
- **Type:** Hybrid (Visual + Functional Workflow) | **Severity:** P1
- **Confirmed Evidence:**
  - Recent backend work (`76ae6ce`, `8659052`, `c5a91aa`) rigorously distinguishes `open`, `resolvable`, `in_review`, `resolved` (human), `dismissed` (human), `suppressed` (system disposition with null actor), and `recurrence_of` / `prior_human_disposition` when circumstances materially change.
  - However, in `app/platform/decisions/page.tsx` (lines 116–117), `dismissed` (human) and `suppressed` (system) render with the **exact same muted gray border style** (`border-[var(--ef-surface-elevated)] text-[var(--ef-text-muted)]`), making an automated system suppression visually indistinguishable from an explicit human dismissal!
- **Corrective Implementation Direction:**
  - Create distinct, unmistakable visual tokens and attribution badges for all 9 decision/finding states: **Human-Attributed** badges carry an explicit user/shield mark + actor name + timestamp; **System-Attributed** badges (`System Resolved`, `System Suppressed`) carry a deterministic gear/rule mark + `"Automated · Not a human decision"` sub-label; **Materially Changed / Recurring** items render a crisp delta callout comparing prior human disposition against the newly arrived evidence.

### F-11 · Portfolio & Projects List Fragmentation Without Operational Triage Consistency
- **Areas:** Project Portfolio, Projects List, Command Center
- **Type:** Functional Workflow | **Severity:** P2
- **Confirmed Evidence:**
  - Three separate top-level entry routes compete for workspace orientation: `/platform` (Command Center, 858 LOC), `/platform/portfolio` (`PortfolioCommandCenter.tsx`, 429 LOC), and `/platform/projects` (243 LOC — a bare list showing only name, code, and status badge with zero risk, exposure, blocker count, or validation posture).
  - `/login` redirects to `/platform/dashboard`, which redirects to `/platform` (Command Center), whereas `/platform/workspace` redirects to `/platform/projects`.
- **Corrective Implementation Direction:**
  - Unify project entry around an **Operational Projects & Portfolio Workspace** where every project row/card displays canonical operational posture (Approval Gate status, open blockers, exposure/billed totals, active resolution count, last movement, and one-click entry directly to the highest-priority surface—Validator or Resolution Queue), while preserving Portfolio's Vendor Risk and Issue Type breakdowns as clean secondary views inside the same workspace.

### F-12 · FDE Discovery, Workflow Reviews, and Internal Orchestrator Lack Visual Cohesion with Core Platform
- **Areas:** FDE, Engineering Investigations, Improvement Orchestrator, Settings
- **Type:** Hybrid (Visual + Functional Workflow) | **Severity:** P2
- **Confirmed Evidence:**
  - `app/platform/workflows/assessment/page.tsx`, `fde-plans/[assessmentId]/page.tsx`, `workflows/reviews/page.tsx`, and `workflows/improvement-signals/page.tsx` render as utilitarian unstyled/minimal forms (bare `underline` buttons, raw UUID fields, dense stacked cards) with no shared shell hierarchy, no visual workflow-step map, and no clear visual demarcation between **Customer Operational Workspace** vs. **Platform-Owner Engineering / Orchestrator Governance**.
  - Settings (`/platform/settings`) is minimal and read-only, while Rules (`/platform/rules`) is unreachable from the main nav and visually detached from Project Validation.
- **Corrective Implementation Direction:**
  - Give **FDE Discovery** a structured, calm collaborative canvas (Left: discovered process steps & bottlenecks; Center: intake & evidence-backed readiness/waiver review; Right: ForgeWing FDE synthesis & adaptation ladder: *Existing Core -> Config -> Mapping -> Deterministic Rule -> Product Change*).
  - Give **Platform Governance (Assessment Reviews, Improvement Signals, Engineering Investigation, Repository Plans)** a clearly badged `Platform Owner` workspace section using the same design system tokens and disciplined evidence/triage split panes—explicitly marking Engineering Investigation UI as an upcoming surface aligned with `docs/architecture/forgewing-engineering-investigation.md`.

### F-13 · Accessibility & Ergonomics Gaps
- **Areas:** Cross-cutting (All Surfaces)
- **Type:** Visual + Functional | **Severity:** P1
- **Confirmed Evidence:**
  - Micro-typography overuse: pervasive `text-[10px]` and `text-[11px]` ALL-CAPS labels with wide tracking (`tracking-[0.22em]`) at low contrast (`--ef-text-muted` `#8B94A3` and `--ef-text-faint` 56% opacity on `#0B0D18`), falling below WCAG AA contrast for small text and causing reading fatigue.
  - `components/ui/tooltip.tsx` uses non-focusable `<div>` triggers and static `bottom-full` positioning that clips inside overflow containers.
  - Modals (`NewProjectModal` in `projects/page.tsx`) lack focus trapping, Escape-key handling, and `role="dialog"` / `aria-modal="true"`.
  - No keyboard navigation (`j`/`k` queue triage, `⌘K` global command, `⌘I` ForgeWing toggle, Escape to close drawers) across high-volume review lists.
- **Corrective Implementation Direction:**
  - Enforce minimum `12px` UI metadata and `13–14px` body/table copy with WCAG AA+ contrast (`≥ 4.5:1` body, `≥ 3:1` UI chrome) across both Dark and Light modes, proper dialog semantics/focus traps, accessible keyboard shortcuts for review queues, and `prefers-reduced-motion` support across all transitions.

---

## 3. Summary of Operator Usability Deficiencies

Synthesizing across all 16 areas, daily enterprise operators (contract administrators, invoice reviewers, project managers, QA leads) currently face **7 core usability barriers**:

1. **High Time-to-First-Answer:** Operators must scroll past redundant chrome, duplicate status banners, and metadata cards before seeing *what is wrong*, *how much money is at risk*, and *which document proves it*.
2. **Context Destruction During Correction:** Fixing a single date or contractor name on a paused project requires jumping from Project Overview -> Validator -> Document Detail -> scrolling to Fact Panel -> saving -> navigating back -> clicking Revalidate. Seven missing fields mean seven full context resets.
3. **Relational Blindness:** Users see isolated tables of facts, documents, and findings, but cannot visually trace *why* a rate applies (e.g., Base Contract rate `$18.50/CY` superseded by Amendment 02 conditional rate `$21.25/CY` vs. Invoice 2026-002 billing `$21.25/CY` without documented haul-distance eligibility).
4. **Trust & Authority Ambiguity:** Raw backend strings (`pipeline_value_fallback`, `auto`), visually identical `dismissed` vs. `suppressed` badges, and unstyled AI guidance cards blur the critical boundary between *machine extraction*, *ForgeWing proposal*, *system suppression*, and *authorized human decision*.
5. **Cognitive Overload from Monolithic Surfaces:** Multi-purpose 1,400–1,800 LOC views (`ProjectOverview`, `DocumentPrecedenceSection`, `FactEvidencePanel`, `decisions/page.tsx`) flatten primary actions, secondary context, and tertiary diagnostics onto the same visual plane instead of using progressive disclosure.
6. **Fragmented AI Assistance:** Operators must know whether to use global `Ask EightForge`, `ProjectAskBar`, `Investigate Field`, `Relationship Proposals`, or `Resolution Case Investigation`—reversing EightForge's promise that users should never need to know internal capability names.
7. **Fatigue in Document-Heavy Review Sessions:** Single-mode dark-only surfaces with `10–11px` uppercase text, thin low-contrast borders, and unpinned PDF/table layouts create significant visual fatigue over 4–8 hour invoice and contract review shifts.
