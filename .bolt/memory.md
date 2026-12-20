# Project memory

## Product intent & audience

- "FlowerCost Pro" — floral shop management app (built on a Node.js/Vite-React starter).
- Two roles: owners (see costs, markups, dollar totals) and staff (operational, no dollar figures — cost hiding enforced server-side).
- Core areas: product library with wholesale costs/inventory, order/arrangement builder, arrangement recipes, staff order screen with product search, loss tracking/reporting.
- Inventory accuracy matters; costs/markups are owner-only data throughout.

## Brand personality & voice

- Practical, business-owner-focused tone; features framed around real shop workflows.

## Visual design & UX direction

- Modal/popup pattern (inline overlay div) for forms, including a name-prompt modal with duplicate warning; CSV export/print pattern for reports.
- Contextual per-card actions (e.g., product buttons in Product Library); report views organized by period, product, and category.
- Loss Report: month view shows summary cards plus a blue "Year total" panel beneath them for year-vs-month comparison; year view remains a full-year report.

## Decisions, constraints & rationale

- **Loss recording is owner-only** — owner enters losses in the Product Library. Loss = product, quantity, reason (spoiled/damaged/unsold/other), date, wholesale cost at time of loss; deducts inventory immediately via `restock_product_template` mechanism (absolute counts, works for both roles); undo/edit restores quantity.
- **Staff relationship to losses**: view loss history only and restore mistaken losses back into inventory — they no longer record losses. Owner-only Loss Report sidebar page remains (totals by period/product/reason at historical cost, CSV export + print). Staff never see dollar figures (server-side hiding).
- **Loss Report year totals** — when a month is selected, a year-total panel shows that entire year's loss value and count for comparison; year picker still gives a full-year report on its own. Month view unchanged.
- **Save arrangement to recipes** — implemented, owner-only. Button in OrderBuilder next to Save Order; saves products/quantities, labor, and markup only — no customer/order details, no second inventory deduction. Recipe RPCs delete-and-reinsert ingredients.
- **Labor fix** — done: `calculateRecipeCost` includes labor; recipe cost analysis shows a Labor line. Recipe pricing stays live (recalculated from current wholesale costs at view time, not frozen at save).
- **DB fix**: staff profile-based template loader had a Postgres `round()` type mismatch (float markup × numeric wholesale cost) that broke staff product search whenever an Occasion was selected; fixed via migration and deployed.
- Hook pattern: state + staff/owner RPC split + demo branch; data loaded via `loadAllData` (demo + authenticated branches).

## Open questions & assumptions

- Verify staff product search works after the Occasion DB fix (user to test with a staff account).
- End-to-end verification still outstanding for loss entry (as owner in Product Library) and staff loss-restore flow; earlier builds only checked build + code/DB permissions.
- New year-total panel in Loss Report not yet visually verified by user.