---
name: designing-interfaces
description: Designs and reviews accessible interfaces using reference research and rendered validation.
license: MIT
compatibility: Useful on its own as a design methodology and craft reference; works best with Refero MCP available for live style, screen, and flow research.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
  author: example-org
  sources: Refero skill @ f78b4ecc (2026-07-10)
---

<!-- Sources: Refero skill @ f78b4ecc (2026-07-10) and the
vowen's focused interface skills. This is a vowen-authored consolidation. -->

# Designing Interfaces

This is the vowen's consolidated interface-design workflow. Refero supplies the
reference-research capability; the companion skills own focused implementation,
review, performance, and test work.

Use Refero when a new visual direction needs reference research.
For a scoped correction, use the existing product, design system, or accepted reference.

Refero has three research layers:

1. **Styles** - visual direction and taste.
2. **Screens** - concrete UI patterns and product-screen decisions.
3. **Flows** - multi-step journey logic.

Best results come from combining layers: visual direction from styles, concrete UI
patterns from screens, and sequencing from flows when the task has multiple steps.

## Non-Negotiables

- **Use an established reference.** Reuse the accepted product or design-system direction for scoped corrections.
  Research when the task introduces a new direction or the available references leave a material question unanswered.
- **For new reference research, use styles first when Refero MCP tools are available.**
  Otherwise, use relevant bundled references and retain the selected design direction.
- **Adapt references to the product.** Compare additional references when the design decision needs them.
- **Target widely available web features.** Check Baseline before choosing a newer feature. If support is limited, add the feature when it works and keep a usable fallback for other browsers.
- **Do not average references into a safe middle.** When references conflict, choose one
  dominant direction and preserve its sharp traits. Secondary references may add narrow
  details only.

<details>
<summary><b>The other eleven rules</b> - reject category reflexes twice, grid backgrounds only for grid products, do not change token meanings, respect imagery guidance, no generic design skill as a parallel authority, specific research output, no design from vibe memory, synthesize before implementation, a brief is not a build target, image generation only when it changes the outcome, validate after building</summary>

- **Reject category reflexes twice.** First reject the default aesthetic implied by the
  product category. Then reject the predictable anti-default; choose a direction grounded
  in the brief and research instead.
- **Use grid backgrounds only when the product has a grid.** A two-axis gradient grid belongs
  to canvases, maps, blueprints, or measurement surfaces. Else use product structure or a
  plain surface.
- **Do not change token meanings.** If a reference says a color, font, radius, shadow,
  gradient, or component is for a specific role, use it only for that role or omit it.
- **Respect imagery guidance.** If a style depends on photography, illustration, product
  shots, or graphics, preserve the media role. Use real/generated/stock assets when
  available; otherwise create an intentional placeholder with art direction. Do not fake
  complex imagery with weak CSS, text, or decorative boxes.
- **Do not use generic frontend/product design skills as a parallel design authority**
  when this skill is available. This vowen skill is the design methodology; generic design skills
  tend to pull work back toward generic AI design.
- **Research output must be specific.** Name the references, describe concrete choices,
  and explain what will be adapted.
- **No design from vibe memory.** Every major visual, layout, content, or interaction
  decision must trace to Refero research, the user's brief, or a craft reference.
- **Synthesize before implementation.** Turn research into a concept, token direction,
  and concrete decision ledger before drawing or coding.
- **A brief is not a build target.** Before implementation, lock either a user-provided
  visual source, an existing product/design-system target, a selected generated mockup,
  or an explicit reference-locked direction approved for direct build.
- **Use image generation only when it changes the outcome.** Image generation can be slow
  and may not exist in every coding environment. Use it for visual exploration, mockups,
  imagery, illustrations, textures, and difficult assets; skip it for small fixes,
  obvious production edits, or code-native UI work.
- **Validate after building visual work.** Compare the rendered implementation against
  the locked target/reference before handoff. Fix actionable design drift instead of
  treating research as sufficient.

</details>

## Interaction Notes

Use [pointer trajectory](references/pointer-intent.md) to prepare likely
destinations when latency makes prediction useful. A prediction never selects,
submits, navigates, or changes data; wait for a deliberate user action.

## Companion Skills

This skill owns design direction: reference research, the visual lock, and
the implementation direction. Use the companion skills only for their narrower roles:

- [improving-web-interfaces](../improving-web-interfaces/SKILL.md) for component
  construction and motion after the direction is locked.
- [extracting-design-systems](../extracting-design-systems/SKILL.md) for turning repeated,
  proven interface patterns into tokens and components.
- [reviewing-web-interfaces](../reviewing-web-interfaces/SKILL.md) for deterministic
  anti-pattern and accessibility review.
- [optimizing-react-interfaces](../optimizing-react-interfaces/SKILL.md) for React
  performance work.
- [testing-web-interfaces](../testing-web-interfaces/SKILL.md) for browser and
  component-test coverage.
- [modern-web-guidance](../modern-web-guidance/SKILL.md) for browser standards and
  rendered verification of performance, motion, color scheme, and dialogs.
- [ui-sdk](../ui-sdk/SKILL.md) when a target app uses UI SDK behaviors or exposes
  component state and actions to agents.

## MCP Setup

This skill is useful on its own as a research-first design methodology and craft reference.
For new design directions, use Refero MCP for live style, screen, and flow research when available.
Use relevant bundled references and supplied references when those tools are unavailable.
An existing accepted design can supply the reference for a scoped correction.

Typical MCP setup:

```bash
claude mcp add --transport http refero https://api.refero.design/mcp --header "Authorization: Bearer <token>"
```

For full tool details, read [references/mcp-tools.md](references/mcp-tools.md).

## Discovery

Before researching, form a short design brief. Ask only for missing information that
would materially change the result; otherwise make reasonable assumptions and proceed.

Clarify:

<details>
<summary><b>Detail</b> - the full list (9 entries)</summary>

- what is being designed
- platform: web, iOS, or both
- audience and technical level
- primary user goal
- desired feeling or brand direction
- business/user objections to overcome
- constraints: existing brand, framework, deadline, accessibility, content
- whether the task needs visual direction, concrete UI patterns, journey logic, or a mix
- whether the task should go directly to code, produce visual options first, or create
  generated assets during implementation

Brief format:

```text
Designing [WHAT] for [WHO] on [PLATFORM].
Goal: [PRIMARY USER GOAL].
Tone: [DESIRED FEELING].
Main objection/risk: [OBJECTION].
Must remember: [HOOK OR DISTINCTIVE IDEA].
Constraints: [CONSTRAINTS].
Research needed: [styles/screens/flows].
Path: [direct build / visual exploration / audit / asset generation].
```

</details>

## Workflow Routing

Choose the lightest workflow that can produce a high-quality result.

- **Direct build:** use for small UI fixes, clear production edits, existing design-system
  work, or tasks with a concrete source to match. Research and lock the direction, then code.
- **Visual exploration:** use when the user asks for variants, a new visual language, a
  major redesign, a landing page, or another high-visibility surface with several plausible
  directions. Default to three reference-locked options and ask the user to choose; see
  [references/visual-workflow.md](references/visual-workflow.md).
- **Audit:** use captured screenshots, Refero screens, or flows as evidence before critique.
- **Asset generation:** use generated imagery only when the reference lock requires bitmap
  media that code, icons, or existing assets cannot faithfully provide; see
  [references/visual-workflow.md](references/visual-workflow.md).

## Tool Routing

### Use Styles First For Visual Work

Use `refero_search_styles` when the user asks to design, redesign, improve, polish, or
create anything with a visual component.

A style is a semantic design reference extracted from a real web marketing/product page.
It is not a screenshot and not a component library. Search results give previews; full
style references from `refero_get_style` provide design guidance such as visual thesis,
tokens, typography, layout/composition, section rhythm, spacing, elevation, surfaces,
components, imagery treatment, implementation notes, and do/don't rules.

Current limitation: Refero styles currently cover web marketing/product pages such as
landing pages, pricing pages, product marketing sites, editorial brand sites, and SaaS
websites. They do not currently cover in-app dashboards, auth screens, settings screens,
or iOS app screens as style systems. Still use styles for product UI tasks to establish
visual language, then use screens/flows for product logic.

Use styles for:

- look and feel
- brand direction
- landing pages and marketing pages
- typography, palette, layout, section structure, spacing, radius, elevation, surfaces
- component treatments and sometimes component/code examples
- imagery and product screenshot treatment
- design-system inspiration
- making a generic interface feel more tasteful

### Use Screens For Concrete UI Patterns

Use `refero_search_screens` when you need:

- a specific screen type
- a specific component or UI pattern
- page layout and content hierarchy
- copy and CTA patterns
- form/state examples
- dashboards, settings, modals, tables, pricing, empty states, auth, or product-screen details

After finding strong screens:

- use `refero_get_screen` for full details
- use `refero_get_similar_screens` to expand from a strong example
- use `refero_get_screen_image` only when raw screenshot inspection is needed

### Use Flows For Journeys

Use `refero_search_flows` when the task has a before/after sequence:

- onboarding
- signup
- checkout
- subscription management
- cancellation
- account deletion
- password reset
- profile/settings changes
- any multi-step process

After finding a strong flow, use `refero_get_flow` for step-by-step goals, actions,
system responses, and completion states.

### Use Visual Workflow For Images And QA

For image generation, visual options, generated assets, and visual QA, read
[references/visual-workflow.md](references/visual-workflow.md) when the task needs it.

## Research Workflow

Research styles first for visual direction, screens for concrete UI patterns,
flows for multi-step journey logic - see Tool Routing above for when to use
each. Match research to the unresolved design decision.
A quick fix can reuse the accepted direction without new searches.
For a major redesign, research the relevant screens and flows until the implementation direction is supported.

Read [references/research-workflow.md](references/research-workflow.md) for
the search procedure when the task needs new research.

## Delivery and Craft

Use [delivery-and-craft.md](references/delivery-and-craft.md) for the applicable implementation and visual validation criteria.
Reuse criteria already read for the task.

For UI labels, errors, empty states, confirmations, and recovery copy, read
[interface-copy.md](references/interface-copy.md).

For final tuning dials like clarify, distill, harden, onboard, bolder, quieter, and delight,
read [refinement-modes.md](references/refinement-modes.md).

For Vowen's own surfaces - the black primary action, where purple still belongs,
and who decides - read [socket-product-styling.md](references/socket-product-styling.md).
