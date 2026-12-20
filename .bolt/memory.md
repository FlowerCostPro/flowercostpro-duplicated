# Project memory

## Product intent & audience

- "FlowerCost Pro" — floral shop management app (built on a Node.js/Vite-React starter).
- Two user roles with distinct visibility: owners (see costs, markups, dollar totals) and staff (operational, no dollar figures — cost hiding enforced server-side).
- Core areas: product library with wholesale costs/inventory, order/arrangement builder, arrangement recipes, staff order screen with product search.
- Inventory accuracy matters; costs/markups are owner-only data throughout.

## Brand personality & voice

- Practical, business-owner-focused tone; features framed around real shop workflows (e.g., staff cleaning the cooler, owners pulling reports).

## Visual design & UX direction

- Uses a modal/popup pattern for forms; CSV export/print pattern exists for reports (candidate for reuse in new report views).
- Buttons/actions are placed contextually on cards/pages (e.g., per-product actions in the product library).
- Report views organize totals by period, product, and category.

## Decisions, constraints & rationale

- Feature: **Record loss (product library)** — in progress/scoped. Loss record = product, quantity, reason (spoiled/damaged/unsold/other), date, wholesale cost at time of loss. Quantity deducts immediately via existing inventory-change (restock) mechanism. Undo/edit restores inventory quantity. Owner-only loss report with totals by period/product/reason, valued at historical cost, printable/exportable. Staff may enter losses but never see dollar totals (server-side hiding pattern). Feature is optional per shop.
- Open sizing question: staff currently have no Product Library access (owner-only page) — where staff record losses is unresolved (suggested default: staff-visible product search screen).
- Feature: **Save arrangement to recipes** — in progress/scoped. "Save to arrangement recipes" button in order builder; prompts for name, warns on duplicate name (no name-prompt modal exists yet). Saves products/quantities, labor, and markup only — no customer/order details, no second inventory deduction.
- Labor fix required: recipes currently exclude labor from cost; saved recipes must include labor in cost, price, and profit.
- Recipe pricing is live: costs recalculate from current wholesale costs at view/reuse time, not frozen at save.
- Sizing estimate given: loss feature ≈ 2× the save-to-recipes feature.
- Open question: whether staff can save arrangements to recipes (suggested default: owner-only for now).

## Open questions & assumptions

- Where should staff record losses, given the Product Library is owner-only? (Default proposed: staff product search screen.)
- Should staff be able to save arrangements to recipes, or owners only? (Default proposed: owner-only.)
- Awaiting user confirmation on both defaults before implementation begins.