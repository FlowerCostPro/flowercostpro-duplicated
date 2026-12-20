# Project memory

## Product intent & audience

- "FlowerCost Pro" — floral shop management app (built on a Node.js/Vite-React starter).
- Two user roles with distinct visibility: owners (see costs, markups, dollar totals) and staff (operational, no dollar figures — cost hiding enforced server-side).
- Core areas: product library with wholesale costs/inventory, order/arrangement builder, arrangement recipes, staff order screen with product search, loss tracking/reporting.
- Inventory accuracy matters; costs/markups are owner-only data throughout.

## Brand personality & voice

- Practical, business-owner-focused tone; features framed around real shop workflows.

## Visual design & UX direction

- Modal/popup pattern (inline overlay div) for forms; CSV export/print pattern for reports.
- Actions placed contextually on cards/pages (per-product buttons in Product Library, product-search staff entry in OrderBuilder).
- Report views organize totals by period, product, and category.

## Decisions, constraints & rationale

- **Record loss (product library)** — implemented. Loss = product, quantity, reason (spoiled/damaged/unsold/other), date, wholesale cost at time of loss. Deducts inventory immediately via `restock_product_template` mechanism (works for both roles, sets absolute counts); undo/edit restores quantity. Owner-only Loss Report (new sidebar page) with totals by period/product/reason at historical cost, CSV export + print. Staff record losses from the product-search area of OrderBuilder; staff never see dollar figures (server-side hiding). Demo-mode losses load via demo-load block.
- **Save arrangement to recipes** — implemented, owner-only. Button in OrderBuilder next to Save Order; name modal with duplicate warning (new name-prompt modal pattern). Saves products/quantities, labor, and markup only — no customer/order details, no second inventory deduction. Recipe RPCs delete-and-reinsert ingredients.
- **Labor fix** — done: `calculateRecipeCost` now includes labor; recipe cost analysis shows a Labor line affecting profit and website-profit comparisons. Recipe pricing stays live (recalculated from current wholesale costs at view time, not frozen at save).
- Hook pattern: state + staff/owner RPC split + demo branch; data loaded via `loadAllData` (demo + authenticated branches).
- Sizing heuristic: loss feature ≈ 2× the save-to-recipes feature.

## Open questions & assumptions

- Both prior defaults confirmed by user and implemented (staff loss entry via product search; recipe-saving owner-only).
- E2E click-through not yet verified — only build + code/DB-permission checks; user should test one loss and one recipe save.