# EightForge — Next-Generation Flagship Visual & Interaction Direction

**Baseline:** `C:\Dev\eightforge-os-design` (`gemini/ui-ux-redesign`, commit `76ae6ce`)  
**Interactive Flagship Prototype:** [flagship.html](file:///C:/Dev/eightforge-os-design/docs/design/redesign-2026-12/mockups/flagship.html)  
**Status:** Unified flagship visual & interaction exploration awaiting approval. Zero production files modified.

---

## 1. The Five-Pillar Synthesis (Distinctively EightForge)

EightForge's next-generation interface synthesizes five world-class product benchmarks into **one unmistakable EightForge identity**—anchored by the precision infinity mark, restrained luminous violet, true obsidian dark-first surfaces, a crisp daylight alternative, and evidence-backed operational intelligence.

| Benchmark Inspiration | What EightForge Adopts | What EightForge Explicitly Rejects | Value Criterion Served |
|---|---|---|---|
| **Apple** | Optical typographic precision, disciplined restraint, subtle top-edge specular rim lighting (`inset 0 1px 0 rgba(255,255,255,0.06)`), calm spacing, high-craft dark & daylight surface parity, quiet confidence. | Pure decorative translucency / heavy frosted glass over dense data tables; hiding controls behind mystery hover zones. | Greater visual identity · Reduced eye fatigue · Greater trust |
| **Linear** | Sub-150ms interaction feel, slim collapsible navigation, `⌘K` universal command palette, `J`/`K` keyboard queue triage, razor-sharp 1 px hairline stratification, inline editing without modal bloat. | Overly sparse issue-tracker minimalism that strips away financial math, source provenance, or audit accountability. | Greater usability · Reduced operator effort |
| **Palantir Foundry** | Connected operational intelligence, deterministic governing chains (`Contract → Amendment → Rate → Invoice → Tickets`), evidence-anchored provenance, rigorous separation of machine observations vs. authorized human actions. | Intimidating dark-grey complexity walls, sprawling node graphs that require an FDE just to navigate, or cryptic internal schema keys in primary UI. | Better contextual understanding · Greater operational clarity · Greater trust |
| **Vercel** | True neutral-obsidian dark surfaces (`#09090B` / `#101014` / `#17171D` — eliminating muddy navy), razor-sharp monochromatic hierarchy, restrained purple luminance as a precision signal rather than loud chrome, ultra-clean data tables and tabular monospace figures. | Marketing-style neon hero gradients inside daily operational workflows. | Stronger visual identity · Greater operational clarity |
| **Notion** | Approachable complexity for non-technical operators, progressive disclosure (clean executive answer first, expandable technical diagnostics on demand), inline source peek & editing, collaborative FDE discovery feel. | Unstructured freeform pages that undermine deterministic validation, typed schemas, or immutable audit trails. | Greater usability · Improved evidence accessibility |

---

## 2. Visual Philosophy: Optical Depth Without Visual Noise

### 2.1 True Obsidian Surface Physics (Dark-First Signature)
Instead of flat navy rectangles (`#07071A` + `#111827`) fighting hardcoded Tailwind slate/blue overrides, EightForge's flagship dark surface stack uses **true neutral obsidian** with microscopic cool-violet resonance:

- **Layer 0 — Recessed Canvas:** `#08080B` (quiet visual floor behind panes and PDF viewer stage)
- **Layer 1 — Primary Surface:** `#0E0E13` (navigation rail, active work panes, primary cards)
- **Layer 2 — Elevated Plane:** `#14141B` with `1px solid rgba(255,255,255,0.075)` + top specular hairline `inset 0 1px 0 rgba(255,255,255,0.055)` (command bar, active cards, inspector drawers)
- **Layer 3 — Interactive Hover / Popover:** `#1A1A24` with `1px solid rgba(255,255,255,0.13)` (command palette, hover states, slide-over evidence peek)
- **Restrained Purple Luminance:** EightForge's signature `#8B5CFF` → `#A855F7` gradient is reserved **exclusively** for:
  1. The geometric **EightForge Infinity Emblem** & subtle top-left brand identity.
  2. Primary human-authority commit actions (`Record Decision`, `Confirm & Next`, `Revalidate`).
  3. Subtle `5–7%` ambient radial sheen behind active **ForgeWing** intelligence cards and dashed violet boundaries (`rgba(167,139,250,0.32)`) so operators immediately distinguish AI reasoning from deterministic EightForge truth.

### 2.2 Premium Daylight Alternative (Refined Light Mode)
Built from the identical semantic CSS variable contract (`data-theme="light"`):
- **Canvas:** `#F5F5F8` (Apple cool alabaster)
- **Surface:** `#FFFFFF` with ultra-delicate multi-layer ambient elevation (`0 1px 2px rgba(9,9,11,0.04), 0 6px 20px -8px rgba(9,9,11,0.06)`)
- **Ink Hierarchy:** `#09090B` primary, `#3F3F46` secondary, `#71717A` muted (all ≥ `4.6:1` WCAG AA+)
- **Brand Violet:** `#6D3DF2` (deeper optical saturation calibrated for white surfaces)
- **Paper-Seamless PDF Reading:** White contract and amendment pages sit naturally inside `#EBEBF0` document stages without harsh white-on-black contrast shock during multi-hour review shifts.

---

## 3. Interaction Philosophy: Stay In Context, Act With Precision

Every flagship interaction pattern is engineered so operators **never lose their place** when tracing facts, inspecting documents, or resolving blockers:

### 3.1 Collapsible & Resizable Workspace Architecture
- **Collapsible Navigation Rail (`[` shortcut):** Smoothly collapses from `216px` to a `56px` icon-only rail, immediately giving 160 px more horizontal breathing room to wide rate schedules, Excel ticket workbooks, and split PDF reviews.
- **Draggable Split Panes (`col-resize` handles):** Operators can drag hairline dividers between Queue, Evidence/Lineage, and Decision/Correction panes to match their monitor and task density.
- **Collapsible Right ForgeWing / Inspector Rail (`]` or `⌘I`):** Opens as a sleek context-aware companion without disturbing the center work surface.

### 3.2 Universal Command Palette (`⌘K`)
Inspired by Linear and Vercel, pressing `⌘K` from any screen opens a centered, keyboard-navigable command surface scoped to the current project and workspace:
- **Instant Jump:** Switch projects, open any governing document page (`MSA p.12`, `Amend. 02 §2.1`), jump to any Validator finding (`#409`), or open `Resolution Workspace`.
- **Direct Operational Actions:** `Revalidate Project`, `Upload Document to Project`, `Toggle Dark / Light Theme`, `Ask ForgeWing what is missing`.

### 3.3 Inline Evidence Peek & In-Place Fact Correction (Zero Context Destruction)
- Clicking **any** evidence citation chip (`MSA p.12`, `Amend. 02 §2.1`, `Inv 2026-002 L6A`) from Project Overview, Canonical Truth, Validator, or a ForgeWing card opens a **smooth slide-over Evidence Peek Sheet** directly over the right edge showing the exact highlighted PDF clause, bounding-box anchor, prior machine value vs. human correction diff, and a one-click **`Open Full Split Review`** or **`Correct In Place`** control.
- Operators resolve multi-field paused-validation checklists sequentially inside one split workspace instead of bouncing through 7 separate `/platform/documents/[id]` page loads.

### 3.4 Progressive Disclosure (Notion-Grade Approachability Over Foundry-Grade Depth)
Every complex operational item follows a strict **3-tier disclosure curve**:
1. **Glance Layer (Default):** Plain-English business meaning, tabular dollar/volume figure, clear provenance/authority badge (`Authoritative`, `Human Corrected`, `Conditional`, `Missing`, `System Suppressed`), and primary next action.
2. **Evidence & Lineage Layer (1 Click):** Relational chain (`Base MSA → Amendment 02 → Rate Row 6A → Invoice Line 6A → Tickets`), highlighted PDF excerpt, and ForgeWing's grounded explanation.
3. **Technical Audit Layer (Expandable Disclosure):** Raw extractor version (`document_intelligence:v2`), derivation code (`pipeline_value_fallback`), SHA-256 source digest, assertion chain IDs, and actor UUID—instantly accessible to engineers and auditors, never cluttering the business operator's primary view.

### 3.5 Non-Disruptive Background Processing & Immediate Feedback
- Triggering `Revalidate`, document reprocessing, or saving a fact correction updates UI state optimistically with a refined **top-bar live activity pill** (subtle animated violet ring + `Revalidating Invoice #2026-002…` → emerald check `Validated · 1 blocker cleared`).
- Existing canonical truth remains fully readable and interactive while asynchronous pipelines run—never locking the workspace behind a full-screen spinner.

---

## 4. Embedded ForgeWing Intelligence Contract

ForgeWing is **not** a passive read-only chatbot. Consistent with `docs/architecture/forgewing.md` (*"Broad intelligence, automatic investigation, narrow authority"*), ForgeWing provides **broad intelligence, automatic investigation, interpretation, recommendations, proposed actions, operator guidance, and controlled execution through EightForge's existing authorization mechanisms**, while deterministic canonical truth and human approval retain final authority over consequential outcomes.

Across every screen, ForgeWing exposes **four connected capabilities**:

1. **What EightForge knows** — exact canonical values, rates, quantities, and grain (`74,617 CYD · Ticket-grain`, `\$815,559.35 · Row-grain`).
2. **Why it knows it** — clickable inline source anchors (`MSA p.12`, `Amend. 02 §2.2`) and provenance lineage (`Extracted` vs. `Human Corrected`).
3. **How it connects** — deterministic Relational Lineage Strip showing precedence (`amends · conditional`), pricing applicability, and invoice/ticket reconciliation.
4. **What can be executed next** — ForgeWing prepares concrete, context-bound **proposed actions** (prefilled relationship links, draft corrections, finding dispositions, missing-document requests, FDE adaptation proposals, and authorized execution handoffs) routed exclusively through EightForge's existing typed human-authority and authorization gates.

---

## 5. Quality Verification Matrix

| Design Decision | Primary Criteria Advanced |
|---|---|
| True obsidian surfaces + specular 1 px hairlines + light-mode parity | Stronger visual identity · Greater usability · Reduced fatigue |
| Collapsible rail (`[`) + resizable 3-pane splitters + `⌘K` palette | Reduced operator effort · Greater usability |
| Slide-over Evidence Peek + inline sequential Fact Correction | Improved evidence accessibility · Reduced operator effort |
| Deterministic Relational Lineage Strip across Overview & Validator | Better contextual understanding · Greater operational clarity |
| Explicit Provenance + Human vs. System Disposition badge grammar | Greater trust · Greater operational clarity |
| Progressive disclosure hiding raw backend enums behind `Technical Trace` | Greater usability · Better contextual understanding |
| Unified embedded ForgeWing layer exposing investigation, recommendations & authorized action handoffs | Greater trust · Better contextual understanding · Stronger visual identity |
