# EightForge — Prioritized UI/UX Roadmap & Consolidated Implementation Recommendation

**Baseline:** `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, commit `76ae6ce`)  
**Status:** Design recommendation awaiting visual direction selection (**Obsidian**, **Horizon**, **Nexus**, or recommended Hybrid). No production code has been modified.

---

## 1. Prioritized UI/UX Improvements

Improvements are intentionally separated into **Visual / Design-System Improvements** and **Functional Workflow Improvements** so engineering can sequence zero-risk visual polish independently from deeper interaction and data-loading upgrades—while preserving 100% of EightForge's canonical truth, extraction, validation, and security invariants.

### Priority P0 — Foundational Shell, Flow Continuity & Above-the-Fold Clarity

| ID | Improvement | Track | Findings Addressed | Architecture & Invariant Guardrail |
|---|---|---|---|---|
| **P0-1** | **Unify Platform Shell & Navigation** — Replace colliding dual top-bar + side-rail (`shell.tsx`) with one collapsible slim rail (`220px`/`56px`) + `48px` contextual top bar (`⌘K`, scope breadcrumb, theme/account). | Hybrid (Visual + Workflow) | F-01, F-11 | Keep all existing routes reachable via clean nav grouping or redirect stubs; zero deleted backend/write paths. |
| **P0-2** | **Dual-Mode Design Token Foundation & Hex Eradication** — Upgrade `lib/theme/colors.ts` + `app/globals.css` to semantic dark/light tokens, load `Inter` + `Space Grotesk` + `JetBrains Mono` via `next/font/google`, remove all 419 hardcoded hex values (`ProjectOverview`, `ProjectAskBar`, `ImprovementRequestPanel`, `OperatorGuidanceCard`, `A2EvidenceReviewPanel`), unify radii & `lucide-react` icons. | Visual | F-04, F-13 | Pure styling/token refactor; zero changes to resolvers, API payloads, or business logic. |
| **P0-3** | **Compact Sticky Headers & Above-the-Fold Workbenches** — Compress `DocumentDetailExperience` header and `ValidatorTab` Approval Gate into `56–80px` operational bands; relocate `ProjectAdminControls` (`Archive` / `Delete`) into Project Header `⋯` settings menu. | Hybrid (Visual + Workflow) | F-02, F-08 | Consumes exact same canonical `ProjectOverviewModel` and `ValidationSummary` projections. |
| **P0-4** | **Context-Preserving Inline Fact Correction & Guided Paused-Validation Checklist** — Embed `FactEvidencePanel` + `DocumentSourceViewer` split drawer inside Project Documents & Validator so operators resolve paused-validation missing fields sequentially without 7+ full-page jumps. | Functional Workflow | F-03 | Calls exact existing `/api/documents/[id]/facts/override`, `/facts/review`, `/facts/anchor`, and `FactEvidencePanel` validation rules; `/platform/documents/[id]` stays live as deep-link route. |

### Priority P1 — Field/Relational Intelligence, Embedded ForgeWing & Trust Grammar

| ID | Improvement | Track | Findings Addressed | Architecture & Invariant Guardrail |
|---|---|---|---|---|
| **P1-1** | **Provenance & Human-Decision Integrity Badge System** — Replace raw snake_case strings (`pipeline_value_fallback`, `auto`, `needs_review`) with clear semantic provenance chips (`Extracted`, `Derived`, `Proposed`, `Confirmed`, `Human Corrected`, `Authoritative`, `Conflicting`, `Missing`) and visually separate `Human Resolved / Dismissed` from `System Resolved / Suppressed` and `Materially Changed / Recurring`. | Hybrid (Visual + Workflow) | F-05, F-10 | Maps 1:1 to existing `DocumentFact.displaySource`, `reviewState`, `decisions.status`, `details.system_disposition`, and `recurrence_of` fields. |
| **P1-2** | **Semantic Field Rows & Deterministic Relational Lineage Strip** — Surface semantic field roles, explicit grain markers (`Ticket-grain` vs. `Row-grain`), inline evidence anchor chips, and a clean left-to-right `Contract -> Amendment -> Rate Schedule -> Invoice -> Tickets` lineage strip inside Project Truth and Validator. | Functional Workflow | F-06 | Reads exclusively from shared canonical builders (`resolveCanonicalProjectTruthSections`, `documentPrecedence`, `validationEvidence`, `resolveProjectIssueObjects`) — zero ad-hoc UI recomputation. |
| **P1-3** | **Unified Contextual ForgeWing Layer (`⌘I` Drawer + Inline Intelligence Cards)** — Visually unify `AskEightForgeCommandBar`, `ProjectAskBar`, `OperatorGuidanceCard`, `FactEvidencePanel` investigator, `RelationshipProposalsPanel`, and `CaseInvestigationPanel` behind one recognizable non-authoritative ForgeWing aesthetic with cited evidence chips and typed human-action handoffs. | Hybrid (Visual + Workflow) | F-07 | Strictly preserves existing coordination route (`/api/projects/[id]/coordinate`), Ask/Guidance/Investigation gates, B4.4/P3.2 proposal rules, and S4 read-only AI authority boundary. |
| **P1-4** | **Tiered Workspace Loading & Non-Blocking Processing Continuity** — Split `useProjectWorkspaceData` rendering into Tier 1 (header + canonical pulse `< 1.5s` with skeletons), Tier 2 (active tab), and Tier 3 (on-demand transaction rows, audit history, PDF renders), plus persistent header job indicator. | Functional Workflow | F-09 | Directly implements `PRODUCT_ALIGNMENT.md` Phase C without altering canonical calculations or ticket-grain summaries. |
| **P1-5** | **Accessibility & Keyboard Triage Pass** — Enforce `12px+` readable metadata, WCAG AA+ contrast, focus-trapped accessible dialogs, accessible tooltips, and `j`/`k` / `⌘K` / `⌘I` / `Esc` shortcuts across Validator & Resolution queues. | Visual + Functional | F-13 | Zero impact on backend logic; covered by Playwright keyboard/a11y assertions. |

### Priority P2 — Portfolio Unification, FDE Discovery & Platform Governance Polish

| ID | Improvement | Track | Findings Addressed | Architecture & Invariant Guardrail |
|---|---|---|---|---|
| **P2-1** | **Unified Risk-Ranked Projects & Portfolio Workbench** — Enrich `/platform/projects` with canonical posture, blockers, exposure, and direct entry to Validator/Resolve; integrate Portfolio's Vendor Risk & Issue Type views seamlessly; standardize post-login default route. | Functional Workflow | F-11 | Consumes existing `operationalQueue` and `portfolioCommandCenter` canonical aggregations without creating parallel metrics. |
| **P2-2** | **Cohesive FDE Workflow Discovery Canvas** — Upgrade `/platform/workflows/assessment` and `/platform/workflows/fde-plans/[assessmentId]` into a calm collaborative process-discovery workspace visualizing workflow steps, bottlenecks, evidence needs/waivers, and the FDE adaptation ladder (*Core -> Config -> Mapping -> Rule -> Product*). | Hybrid (Visual + Workflow) | F-12 | Preserves existing `fde_intake_plan_v1`, `non_authoritative` status, immutable attachment manifests, and explicit waiver policy enforcement. |
| **P2-3** | **Role-Gated Platform Governance & Orchestrator Workspace** — Unify `/platform/workflows/reviews/*`, `/platform/workflows/improvement-signals`, and future Controlled Engineering Investigation (`docs/architecture/forgewing-engineering-investigation.md`) under a cleanly separated `Platform Owner` workspace with shared split-pane evidence/triage ergonomics. | Hybrid (Visual + Workflow) | F-12 | Preserves `resolveWorkflowPlatformReviewAccess`, G-5 approved-proposal boundary, Repository Plan V2 confirmation gates, and Linear projection delivery invariant. |

---

## 2. Consolidated Frontend Implementation Recommendation

### Recommended Visual Direction: **Obsidian + Horizon Dual-Theme Foundation with Nexus Relational Intelligence**

Rather than locking EightForge into a single polarity or an overly complex graph UI, the strongest enterprise architecture combines the best strengths of all three concepts:

1. **Adopt Dual-Theme Surface Polarity (Obsidian Dark + Horizon Light):** Ship **Obsidian** as the precision high-contrast dark mode and **Horizon** as the daylight document-reading mode from one semantic CSS variable contract in `lib/theme/colors.ts`. Contract administrators reviewing 80-page PDFs and Excel workbooks can work comfortably in Horizon Light, while command-center operators and analysts can switch instantaneously to Obsidian Dark.
2. **Adopt Nexus's Deterministic Relational Lineage Strip as the Signature Differentiator:** Embed the clean, non-cluttered left-to-right **Governing Chain (`Contract -> Amendment -> Rate Schedule -> Invoice -> Tickets`)** inside Project Truth, Document Intelligence, and Validator. It visually communicates *why* EightForge is an operational intelligence system—not a generic document manager or AI chatbot—without adding visual noise.
3. **Standardize ForgeWing as an Embedded Read-Only Intelligence Layer:** Use one subtle violet signature (dashed border + sparkles icon + `"ForgeWing Analysis · Read-only"` footer + clickable evidence anchors + typed EightForge handoff buttons) everywhere AI appears, eliminating the disconnected-chatbot feel while making human authority unmistakable.

### Architecture-Safe Implementation Strategy (Post-Selection)

When you select a visual direction, execute implementation in **4 clean, low-risk, verifiable phases** inside `C:\Dev\eightforge-os-design` (never modifying canonical truth engines, extraction pipelines, RLS, or migrations):

1. **Phase 1 — Token, Typography & Primitive Foundation (Zero-Behavior-Change PR):**
   - Refactor `lib/theme/colors.ts` to emit dual-mode semantic CSS variables (`dark` default preserving existing snapshot compatibility + opt-in `light` theme toggle).
   - Migrate font loading to `next/font/google` in `app/layout.tsx`; clean duplicate rules in `app/globals.css`.
   - Upgrade `components/ui/*` and `components/forge/*` (`ForgeMetricCard`, `ForgeSectionCard`, `ForgeDetailPanel`, `ForgeSurfaceState`) + add shared `ProvenanceBadge`, `DecisionStateBadge`, `EvidenceAnchorChip`, `ForgeWingCallout`, and `RelationalLineageStrip` presentational components.
   - Replace all 419 hardcoded hex colors across `ProjectOverview.tsx`, `ProjectAskBar.tsx`, `ImprovementRequestPanel.tsx`, `OperatorGuidanceCard.tsx`, and `A2EvidenceReviewPanel.tsx`.

2. **Phase 2 — Unified Platform Shell & Project Operating Frame:**
   - Rebuild `components/platform/shell.tsx` and `app/platform/layout.tsx` into the slim collapsible rail + `48px` contextual header (eliminating truncation/overflow across 1280px–1920px viewports).
   - Compress Project Overview header, relocate `ProjectAdminControls` into header `⋯` settings menu, elevate `Resolve` alongside `Validator` in `lib/projectForgeNavigation.ts`, and unify `/platform/projects` with operational posture badges.

3. **Phase 3 — 3-Pane Validator, Inline Fact Correction & Embedded ForgeWing Drawer:**
   - Compress `ValidatorTab` Approval Gate and expose the 3-pane `Queue | Relational Lineage & Evidence | Typed Decision & ForgeWing` workbench above the fold.
   - Extract a reusable `DocumentCorrectionDrawer` wrapping existing `FactEvidencePanel` + `DocumentSourceViewer` so paused-validation missing fields and fact overrides execute in place without losing project context (while keeping `/platform/documents/[id]` intact as deep-link).
   - Dock `ForgeWingContextDrawer` (`⌘I`) reusing `ProjectAskBar`'s exact `/api/projects/[id]/coordinate` dispatcher and model policy selector.
   - Implement tiered workspace loading in `useProjectWorkspaceData.ts` (Tier 1 immediate shell/pulse -> Tier 2 active tab -> Tier 3 on-demand transaction rows/audit).

4. **Phase 4 — Decision Integrity Polish, FDE Discovery Canvas & Platform Governance Cohesion:**
   - Upgrade `/platform/decisions` and `DecisionDetailView` with the Human vs. System Disposition + Recurring/Changed visual grammar.
   - Refresh `/platform/workflows/assessment`, `fde-plans/[assessmentId]`, `workflows/reviews/*`, and `improvement-signals` onto the shared design system primitives.

### Verification Gates Required Before Any Merge (Per `CLAUDE.md` & `AGENTS.md`)
- `npx tsc --noEmit` & `npm run build`
- Targeted unit/component suites (`ProjectOverview`, `ValidatorTab`, `FactEvidencePanel`, `ResolutionWorkspace`, `ProjectAskBar`, `OperatorGuidanceCard`, `PublicLanding`)
- Playwright visual + responsive + keyboard accessibility verification at `1440×900`, `1280×800`, and `390×844` in both Dark and Light modes
- Golden Project regression verification confirming zero drift in canonical truth, ticket-grain CYD (`74,617`), extended cost (`$815,559.35`), and human-authority boundaries
- Multi-lens review using `eightforge-ux-reviewer` + `eightforge-truth-engine-reviewer` + `eightforge-cross-document-reviewer` + `eightforge-execution-reviewer`
