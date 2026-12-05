# EightForge — Visual Design Concepts & Recommended Design System

**Baseline:** `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, commit `76ae6ce`)  
**Interactive Mockups:** `docs/design/redesign-2026-12/mockups/index.html`

---

## 1. Three Distinct Visual Design Concepts

All three concepts share EightForge's non-negotiable operational spine (`Projects -> Project Operating Frame -> Contextual Inspection -> Embedded ForgeWing`), preserve 100% of canonical truth and human-authority invariants, and support full keyboard efficiency. They differ fundamentally in **surface philosophy, visual hierarchy, spatial organization, and daily operational mood**.

### Concept 1 · EightForge Obsidian — *Premium Intelligence Command Center*
- **Design Thesis:** An ultra-refined, high-signal dark-first command environment engineered for mission-critical contract, financial, and audit operations. Strips away neon gaming glare and heavy navy-blue card borders in favor of deep architectural obsidian charcoal (`#0A0B0F` / `#101218` / `#161922`), crisp 1 px hairline stratification (`rgba(255,255,255,0.07)`), tabular monospace numbers, and disciplined electric violet (`#8B5CFF`) reserved strictly for focus states, active navigation, and ForgeWing intelligence accents.
- **Visual Personality:** Authoritative, calm under high financial stakes, Palantir Foundry operational rigor refined with Linear's quiet surface discipline.
- **Best Suited For:** High-stakes audit review rooms, command operations, financial variance triage, and operators who prefer dark high-contrast workspaces where critical blockers (`#F87171`) and verified authority (`#34D399`) pop cleanly without visual fatigue.
- **Key Structural Signatures:**
  - Slim `220 px` obsidian rail + `48 px` hairline top bar with integrated `⌘K` search and non-blocking job status pill.
  - Strict 3-surface tonal elevation (`Canvas #0A0B0F -> Panel #101218 -> Elevated Inspector #161922`) with zero decorative drop shadows.
  - Compact `76 px` Approval Gate strip above a locked 3-pane Validator & Evidence workbench.
  - Subtle violet left-rule (`2 px solid #8B5CFF`) distinguishes ForgeWing proposals/explanations from EightForge deterministic truth.

### Concept 2 · EightForge Horizon — *Refined Modern Operational Workspace*
- **Design Thesis:** A luminous, daylight-first architectural workspace (`#F8F9FB` canvas, `#FFFFFF` paper-crisp panels, `#0F172A` high-contrast ink, `#6D42E6` refined royal violet, warm-neutral borders `#E2E6EE`) with a paired precision dark mode. Specifically crafted for **long 4–8 hour contract, rate-schedule, and invoice reading sessions**, where dark-on-light typography mirrors physical legal documents and spreadsheets and reduces visual fatigue for non-technical contract administrators and municipal finance reviewers.
- **Visual Personality:** Effortless, editorial precision, trustworthy, approachable for non-technical business operators (PMs, municipal finance leads, QA reviewers) while retaining full analytical depth.
- **Best Suited For:** Document-intensive daily operations, side-by-side PDF contract review, executive stakeholder walkthroughs, and teams spanning technical analysts and non-technical project managers.
- **Key Structural Signatures:**
  - Crisp paper-like elevation (`#FFFFFF` cards on `#F4F6F9` canvas with subtle `0 1px 2px rgba(15,23,42,0.04)` tactile separation).
  - Generous readable line-heights (`1.5`), structured table density with alternating subtle row hover, and clean pill badges with tinted light fills (e.g., emerald `#ECFDF5`/`#047857` for Authoritative, rose `#FEF2F2`/`#B91C1C` for Blocker, violet `#F5F3FF`/`#6D28D9` for ForgeWing).
  - Seamless PDF viewer integration (white document pages sit naturally inside the workspace without harsh white-box-on-black contrast shock!).

### Concept 3 · EightForge Nexus — *Connected Intelligence & Relationship-Driven Workspace*
- **Design Thesis:** A spatial, relationship-forward workspace built around **EightForge's Relational Intelligence**. Instead of treating documents, fields, rates, invoices, and findings as isolated tabs and tables, Nexus makes **governing chains, precedence trees, and causal lineages** the primary organizing canvas—using structured horizontal lineage tracks, interactive entity chips, and cross-highlighted source anchors on a deep graphite-slate surface (`#0D0F14`) accented by architectural cyan-indigo (`#6366F1` / `#38BDF8` for deterministic structural links) and electric violet (`#9F7AEA` for ForgeWing reasoning).
- **Visual Personality:** Futuristic yet pragmatic, deeply analytical, unmistakably differentiated from generic CRUD SaaS or document repositories.
- **Best Suited For:** Complex multi-amendment contract families, rate-schedule-to-invoice reconciliation, cross-document conflict investigation, and demonstrating EightForge's unique *"turns messy contract data into connected project truth"* value proposition to enterprise buyers.
- **Key Structural Signatures:**
  - **Interactive Governing Chain Canvas** pinned at the top of Project Truth and Validator views (`Base MSA -> Amendment 02 [Conditional] -> Rate Row 6A -> Invoice 2026-002 -> Ticket Workbook`), where clicking any node synchronizes evidence and highlights downstream financial impact.
  - **Bidirectional Cross-Highlighting:** Hovering a rate row highlights both its governing contract clause and every billed invoice line referencing it.
  - **Docked ForgeWing Reasoning Thread** with inline node-citation pills (`@Amend-02`, `@Line-6A`) that pan directly to the relevant link in the chain.

### Concept Comparison Matrix

| Criterion | Concept 1: Obsidian | Concept 2: Horizon | Concept 3: Nexus |
|---|---|---|---|
| **Primary Polarity** | Dark-first (with light parity) | Light-first (with dark parity) | Deep graphite dark (with light parity) |
| **Document / PDF Comfort** | Moderate (high contrast around white PDFs) | **Highest** (natural paper integration) | High (dimmed PDF frame + luminous callouts) |
| **Operational Density** | **Highest** (command-center triage) | High (balanced readability) | High (spatial + tabular hybrid) |
| **Relational Visibility** | Structured lineage drawer & chips | Inline expandable lineage rows | **First-class visual governing chains** |
| **Non-Technical Accessibility** | High | **Highest** | Medium-High (strongest for complex multi-doc work) |
| **Implementation Complexity** | Lowest (closest evolution of `--ef-*`) | Low-Moderate (adds full light theme tokens) | Moderate (adds deterministic lineage strip components) |
| **Strategic Sweet Spot** | **Hybrid Recommendation:** Pair **Obsidian + Horizon** dual-theme token foundation with **Nexus's** deterministic Relational Lineage Strip on Project Truth & Validator. |

---

## 2. Recommended EightForge Design System (18 Dimensions)

Designed to evolve directly from existing `lib/theme/colors.ts`, Tailwind CSS v4 (`app/globals.css`), `lucide-react`, `components/ui/*`, and `components/forge/*` without introducing heavy third-party UI libraries.

### 2.1 Color Tokens (Semantic Dual-Mode Architecture)
Replace legacy `--ob-*`, ad-hoc `--ef-*` opacity variants, and all 419 hardcoded hex values with a clean, dual-mode semantic token contract in `lib/theme/colors.ts`:

| Semantic Token | Obsidian Dark (`data-theme="dark"`) | Horizon Light (`data-theme="light"`) | Usage |
|---|---|---|---|
| `--ef-bg-canvas` | `#0A0B0F` | `#F4F6F9` | App viewport & recessed tracks |
| `--ef-bg-surface` | `#101218` | `#FFFFFF` | Primary cards, tables, panels |
| `--ef-bg-elevated` | `#161922` | `#F8FAFC` | Inspector drawers, popovers, sticky headers |
| `--ef-bg-hover` | `#1C202B` | `#EEF2F7` | Table row & nav item hover |
| `--ef-border-subtle` | `rgba(255, 255, 255, 0.07)` | `#E2E8F0` | Primary 1 px hairline structure |
| `--ef-border-strong` | `rgba(255, 255, 255, 0.14)` | `#CBD5E1` | Inputs, interactive controls, dividers |
| `--ef-text-primary` | `#F3F5F8` | `#0F172A` | Primary headings, authoritative values |
| `--ef-text-secondary` | `#B8C1D0` | `#334155` | Body copy, descriptions, table values |
| `--ef-text-muted` | `#8490A5` | `#64748B` | Secondary labels, timestamps (≥ 4.6:1 contrast) |
| `--ef-brand-primary` | `#8B5CFF` | `#6D42E6` | Primary CTAs, active focus, brand identity |
| `--ef-brand-hover` | `#9E78FF` | `#5B32D1` | Primary CTA hover |
| `--ef-brand-soft` | `rgba(139, 92, 255, 0.12)` | `#F3EFFE` | Active selections, focus halos |
| `--ef-ai-accent` | `#A78BFA` | `#7C3AED` | **ForgeWing signature** (proposals, citations, drawer) |
| `--ef-ai-surface` | `rgba(139, 92, 255, 0.07)` | `#F7F5FF` | ForgeWing callout container (always non-authoritative) |
| `--ef-ai-border` | `rgba(167, 139, 250, 0.30)` | `#DDD6FE` | Dashed/hairline ForgeWing boundary |
| `--ef-status-critical` | `#F87171` (bg `rgba(248,113,113,0.12)`) | `#DC2626` (bg `#FEF2F2`) | Blockers, conflicts, failed runs |
| `--ef-status-warning` | `#FBBF24` (bg `rgba(251,191,36,0.12)`) | `#D97706` (bg `#FFFBEB`) | Needs review, conditional, missing evidence |
| `--ef-status-success` | `#34D399` (bg `rgba(52,211,153,0.12)`) | `#059669` (bg `#ECFDF5`) | Authoritative, verified, human-confirmed |
| `--ef-status-info` | `#60A5FA` (bg `rgba(96,165,250,0.12)`) | `#2563EB` (bg `#EFF6FF`) | Relational links, derived calculations, active jobs |

### 2.2 Typography
Load via `next/font/google` in `app/layout.tsx` (eliminating render-blocking `@import` in `globals.css` and fixing the broken `--font-geist-*` references):
- **Display / UI Sans:** `Inter` (primary operational readability across dense tables & legal text) paired with `Space Grotesk` strictly for brand wordmark, public landing hero, and top-level numerical display.
- **Technical / Financial Mono:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` mandatory on **all currency values, rates, quantities (CYD/tons/hours), dates, document codes, and page/row anchors**.
- **Type Scale (No sub-12px unreadable prose):**
  - `Page Title`: `20px / 28px`, SemiBold (`600`), `-0.02em`
  - `Section Title`: `15px / 22px`, SemiBold (`600`), `-0.01em`
  - `Card / Panel Header`: `13px / 18px`, SemiBold (`600`), normal case (retire cramped `10px` ALL-CAPS tracking except micro-eyebrows at `11px / 0.08em`)
  - `Body / Table Primary`: `13.5px / 20px`, Regular (`400`) / Medium (`500`)
  - `Metadata / Badge / Anchor`: `12px / 16px`, Medium (`500`)
  - `KPI Display Figure`: `24px / 30px`, SemiBold (`600`), `tabular-nums`

### 2.3 Spacing System
Strict `4px` base grid (`4 / 8 / 12 / 16 / 20 / 24 / 32 / 48`):
- Component internal padding: `12px` compact (rows, drawers), `16px` standard (cards, forms), `20px` spacious (split workspaces).
- Pane gutters: `1px` hairline dividers inside 3-pane workbenches (no nested card-inside-card padding waste!).
- Section rhythm: `16px` vertical gap between peer modules; `24px` between major operational bands.

### 2.4 Layout Grids
- **App Shell:** Collapsible Left Rail (`220px` / `56px`) + Fixed Top Bar (`48px`) + Fluid Canvas (`min-w-0 flex-1`).
- **Standard Index Page (Projects, Portfolio, Decisions):** `max-w-[1440px] mx-auto px-6 py-5`, single-column prioritized table/stack with optional `360px` right inspector drawer.
- **3-Pane Operational Workbench (Validator, Resolve, Document Intelligence):** Full-bleed edge-to-edge height (`calc(100vh - 48px - 52px)`) divided by crisp `1px` vertical dividers:
  - Left Queue / Field Rail: `280–320px` (scrollable)
  - Center Primary Surface (Source Viewer or Relational Lineage + Detail): `1fr` (min `480px`)
  - Right Decision / Correction / ForgeWing Panel: `360–420px` (scrollable, collapsible)
- **Responsive Collapse (`< 1200px`):** Right panel becomes a slide-over drawer; `< 768px`: left rail collapses into mobile drawer, 3-pane workbench becomes tabbed (`Queue | Evidence | Action`).

### 2.5 Navigation
- Single unified Left Rail with 3 clean groups (`Workspace`, `Operations`, and role-gated `Platform Governance`) + Footer (`Settings`, `Theme Toggle`, `Workspace / Account`).
- In-project navigation uses a crisp horizontal segmented bar inside the `52px` sticky Project Header (`Overview & Truth`, `Documents & Fields`, `Validator`, `Resolve`, `Audit`) with compact live count badges (`2 blockers`, `4 open`) and URL state synchronization (`?tab=...&item=...`).

### 2.6 Cards
- Retire oversized nested boxes and inconsistent radii (`rounded-sm` vs `rounded-3xl`).
- Standard card radius: `8px` (`rounded-lg`), `1px solid var(--ef-border-subtle)`, flat `var(--ef-bg-surface)` fill.
- **Anti-Bloat Rule:** Never use a 4-card grid where a single `40px` horizontal key-value metadata strip conveys the same facts with 75% less vertical space.

### 2.7 Tables
- Sticky `36px` header (`12px` medium, muted text, subtle bottom border), `44px` comfortable row height (optional `36px` dense mode for transaction/rate tables).
- Mandatory right-alignment + `tabular-nums` for currency, quantities, variances, and counts.
- Inline provenance/evidence chips and row-level hover quick actions (`Inspect`, `Resolve`) without cluttering resting rows.
- Selected row uses `2px solid var(--ef-brand-primary)` left accent + `var(--ef-brand-soft)` tint and drives the right inspector pane.

### 2.8 Buttons
Consistent `32px` (dense/toolbar) and `36px` (standard) heights, `6px` radius (`rounded-md`), sentence case (retire shouting ALL-CAPS button labels):
- **Primary (Authoritative Human Action):** Solid `--ef-brand-primary`, white text — reserved for decisive actions (`Save Correction`, `Record Decision`, `Revalidate Project`).
- **Secondary (Operational Action):** `--ef-bg-elevated`, `1px solid var(--ef-border-strong)` — (`Inspect Evidence`, `Link Document`, `Export Audit`).
- **ForgeWing Action:** Tinted `--ef-ai-surface`, `1px dashed/solid --ef-ai-border`, Sparkles icon (`Ask ForgeWing`, `Investigate Field`) — visually distinct from truth-mutating buttons.
- **Destructive:** Tinted critical border/text (`Archive`, `Delete`, `Withdraw Assertion`) — always confirmed, never placed adjacent to primary navigation.

### 2.9 Form Controls
- Clear top-aligned labels (`12.5px` medium, sentence case), `36px` input height, `6px` radius, crisp `2px` violet focus ring.
- Fact Correction & Decision forms always display: **(1) Current Machine Value (read-only reference)**, **(2) New/Reviewed Value input with inline format validation (e.g., ISO date helper)**, **(3) Evidence Anchor pill (`Page 1 · Region A1` with click-to-capture)**, and **(4) Required Reason textarea**.

### 2.10 Status Indicators (Human Decision Integrity Grammar)
Unmistakable visual distinction between **Automated System States** and **Authorized Human Decisions**:

| State | Visual Treatment | Icon / Marker | Meaning |
|---|---|---|---|
| **Open Blocker** | Critical tint + solid critical dot | `ShieldAlert` | Blocks approval until resolved |
| **Needs Review** | Warning tint + amber dot | `Clock` | Requires human verification |
| **Human Resolved / Approved** | Success tint + **User Check icon** + actor name | `UserCheck` | Explicit authorized human closure |
| **Human Dismissed** | Neutral-slate solid border + **User icon** + actor name | `UserX` | Human explicitly dismissed with rationale |
| **System Resolved** | Muted emerald outline + **CPU/Gear icon** | `Cpu` | Cleared deterministically on revalidation |
| **System Suppressed** | **Dashed neutral border** + **Filter/Gear icon** (`null` actor) | `SlidersHorizontal` | Automated suppression — *never* confused with human dismissal |
| **Materially Changed / Recurring** | Amber-violet split border + delta badge (`Reopened`) | `RefreshCw` | Prior human decision preserved; new evidence requires fresh review |

### 2.11 Evidence & Provenance Indicators
Dedicated chip family distinct from workflow status badges:
- `Authoritative` (solid emerald check shield) — governs Project Truth & Validator.
- `Human Confirmed` / `Human Corrected` (emerald/blue with small person glyph + expandable prior value diff).
- `Extracted` (neutral outline + document/page glyph) — machine-read, not yet human-attested.
- `Derived` (info outline + formula glyph) — deterministic rollup/calculation; shows grain (`Ticket-grain` / `Row-grain`).
- `ForgeWing Proposal` (**dashed violet border** + sparkles glyph) — unverified AI suggestion; cannot pass as authoritative truth.
- `Conflicting` (critical double-arrow glyph) — shows exact count of disagreeing sources (`2 sources`).
- `Missing` (amber dashed outline) — absent required field or document.
- **Evidence Anchor Pill:** Monospace interactive pill (`MSA p.12 · §4.2`, `Exhibit A · R14`, `Inv 2026-002 · L6A`) that highlights the exact source region on click.

### 2.12 Data Visualization
Restrained, evidence-first operational visuals only (zero vanity charts or decorative donuts):
- **Horizontal Variance / Ceiling Utilization Bar:** Crisp `6px` segmented track showing *Approved Billed* + *At-Risk / Held* vs. *Governing Contract Ceiling (NTE)* with exact dollar ticks.
- **Pipeline Stage Strip:** Compact 5-segment progress indicator (`Documents -> Facts -> Validation -> Decisions -> Audit`) with inline counts.
- **Deterministic Relational Lineage Strip:** Left-to-right linked entity cards with typed relationship connectors (`amends`, `sets rate`, `billed on`, `substantiated by`) and broken/conditional link highlights.

### 2.13 Contextual Panels (Drawers & Popovers)
- **Evidence Inspector Drawer:** Pinned side-by-side or right slide-over (`420–560px`) with synchronized PDF canvas, zoom/page controls, bounding-box overlay, and region-capture mode.
- **ForgeWing Context Panel (`⌘I`):** Right-docked (`380px`) collapsible panel showing active scope badge (`Scoped to: Line 6A · Williamson County`), concise observation, clickable evidence chips, typed next-step handoffs, subtle model selector footer (`Sonnet 5.5` default / `Opus 5.5`), and explicit read-only authority disclaimer.

### 2.14 Loading States
- **Structured Skeletons** matching exact layout geometry for Tier 1 (header + pulse) and Tier 2 (findings/table rows)—never a blank page with plain text.
- **Non-Blocking Background Processing Pill** in the sticky header for long-running extraction, OCR, or revalidation jobs (`Revalidating 14 invoices…` with subtle animated progress ring), keeping existing canonical state readable while work executes.

### 2.15 Empty States
Honest, operational, action-oriented empty states using an upgraded `ForgeSurfaceState`:
- Clearly distinguish **"Zero blockers — verified & ready"** (positive confirmation with last validation timestamp) from **"Not yet validated — upload governing contract & invoice to run"** (actionable next step with primary Upload CTA).

### 2.16 Error & Partial-Evidence States
- Never collapse `evidence_unavailable`, `failed`, `refused`, or `stalled` validation runs into generic red toasts.
- Render structured **Honest Diagnostic Banners** showing: *(1) What failed or is unavailable*, *(2) Whether prior canonical truth is still held/preserved*, *(3) Exact recovery action* (`Retry Validation`, `Review Missing Fields`, `Inspect Technical Trace` collapsible).

### 2.17 Motion & Transitions
Purposeful, fast, Linear-inspired physicality (all respecting `@media (prefers-reduced-motion: reduce)`):
- Micro-interactions (hover, toggle, chip focus): `120ms cubic-bezier(0.2, 0, 0, 1)`.
- Drawer / Contextual Panel slide & expand: `200ms cubic-bezier(0.16, 1, 0.3, 1)`.
- Source Viewer scroll-to-anchor highlight pulse: `350ms` soft violet/amber ring fade so the operator's eye lands instantly on the cited clause.
- **Strictly Prohibited:** Ambient glowing orbs, floating particles, pulsing AI gradients, or multi-second decorative animations inside authenticated workspaces.

### 2.18 Accessibility (WCAG 2.1 AA+)
- **Contrast:** ≥ `4.5:1` for all body/metadata text and ≥ `3:1` for borders, icons, and focus indicators across both Dark and Light themes.
- **Color-Blind Safety:** Status and provenance NEVER rely on color alone—every badge pairs color + distinct icon/shape + explicit text label (`Blocked`, `Human Corrected`, `System Suppressed`, `ForgeWing Proposal`).
- **Keyboard Operability:** Full focus management & Escape-to-close on all modals/drawers (`role="dialog"`, `aria-modal="true"`), `j`/`k` navigation in Validator & Resolution queues, `⌘K` Command Bar, `⌘I` ForgeWing Drawer, visible `2px` focus rings (`:focus-visible`).
- **Screen Reader Semantics:** Proper landmark regions (`<nav>`, `<main>`, `<aside>`), `aria-live="polite"` for background revalidation/save confirmations, and accessible tooltip triggers (`<button>` / `aria-describedby` replacing clickable `<div>`s).
