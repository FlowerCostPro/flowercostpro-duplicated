/*
# Product losses + recipe labor support

1. New Tables
- `product_losses`
  - `id` (uuid, primary key)
  - `user_id` (uuid, not null, defaults to the authenticated user — the shop owner's data bucket)
  - `template_id` (uuid, references product_templates; null if the product was deleted)
  - `product_name` (text, not null — snapshot of the name at loss time)
  - `quantity` (numeric, not null — units removed; stems, bunches, or items)
  - `reason` (text, not null — 'spoiled' | 'damaged' | 'unsold' | 'other')
  - `notes` (text, nullable)
  - `unit_cost` (numeric, not null — wholesale cost per unit at the time of the loss)
  - `loss_date` (date, not null — defaults to today)
  - `recorded_by` (uuid, nullable — profile id of staff/owner who entered it)
  - `recorded_by_name` (text, nullable)
  - `created_at`, `updated_at` (timestamps)

2. Modified Tables
- `arrangement_recipes`: added `labor_percent` (numeric, nullable) — the labor
  percentage used when the recipe was saved, so cost/price/profit can include labor.
- `recipe_ingredients`: no change (ingredients stay normalized).

3. Security
- RLS enabled on `product_losses`. Owner-only CRUD via `user_id = auth.uid()`.
- Grants: SELECT/INSERT/UPDATE/DELETE on `product_losses` to `authenticated` only.
- New SECURITY DEFINER RPCs for staff loss entry (staff cannot read owner tables directly):
  - `get_owner_id_for_staff()` — resolves the shop owner for the caller (owner themselves or their staff).
  - `record_product_loss(p_template_id, p_quantity, p_reason, p_notes, p_loss_date)` — staff-or-owner entry: resolves the owner, verifies template ownership, snapshots product name + CURRENT wholesale cost server-side (staff never sees or sends dollar values), deducts inventory (floor 0), inserts the loss row.
  - `update_product_loss(p_loss_id, p_quantity, p_reason, p_notes, p_loss_date)` — edits a loss: puts the OLD quantity back into inventory and deducts the NEW quantity atomically.
  - `delete_product_loss(p_loss_id)` — undo: puts the quantity back into inventory and deletes the row.
  - `get_product_losses()` — owner-only full read (includes unit_cost and dollar totals).
  - `get_staff_product_losses()` — staff-safe read: NO unit_cost (dollar values never leave the server for staff).

4. Important notes
- Inventory adjustments happen inside the same transaction as the loss write, so undo/edit stay consistent.
- Reasons are validated server-side against the allowed set.
- Quantity floor is 0 — inventory never goes negative.
- `labor_percent` on recipes is optional; null means "no labor" (backwards compatible).
*/

-- ============ 1. product_losses table ============

CREATE TABLE IF NOT EXISTS product_losses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  template_id uuid REFERENCES product_templates(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  quantity numeric NOT NULL CHECK (quantity > 0),
  reason text NOT NULL CHECK (reason IN ('spoiled','damaged','unsold','other')),
  notes text,
  unit_cost numeric NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  loss_date date NOT NULL DEFAULT CURRENT_DATE,
  recorded_by uuid,
  recorded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE product_losses ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON product_losses TO authenticated;

DROP POLICY IF EXISTS "Owners can view own product losses" ON product_losses;
CREATE POLICY "Owners can view own product losses"
ON product_losses FOR SELECT
TO authenticated
USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can insert own product losses" ON product_losses;
CREATE POLICY "Owners can insert own product losses"
ON product_losses FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can update own product losses" ON product_losses;
CREATE POLICY "Owners can update own product losses"
ON product_losses FOR UPDATE
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners can delete own product losses" ON product_losses;
CREATE POLICY "Owners can delete own product losses"
ON product_losses FOR DELETE
TO authenticated
USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_product_losses_user_date ON product_losses (user_id, loss_date DESC);
CREATE INDEX IF NOT EXISTS idx_product_losses_template ON product_losses (template_id);

-- ============ 2. recipe labor column ============

ALTER TABLE arrangement_recipes ADD COLUMN IF NOT EXISTS labor_percent numeric;

-- ============ 3. RPCs ============

-- Helper: resolve the shop owner for the caller (owner themselves or their staff).
CREATE OR REPLACE FUNCTION get_owner_id_for_staff()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT account_role INTO v_role FROM profiles WHERE id = v_uid;
  IF v_role = 'owner' THEN
    RETURN v_uid;
  END IF;

  RETURN get_owner_id_for_user(v_uid);
END;
$$;

-- Record a loss (owner or staff). Dollar values are computed SERVER-SIDE so staff
-- never see or transmit wholesale costs.
CREATE OR REPLACE FUNCTION record_product_loss(
  p_template_id uuid,
  p_quantity numeric,
  p_reason text,
  p_notes text DEFAULT NULL,
  p_loss_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_id uuid;
  v_caller uuid := auth.uid();
  v_caller_name text;
  v_template product_templates%ROWTYPE;
  v_unit_cost numeric;
  v_new_count numeric;
  v_loss_id uuid;
  v_loss_date date := COALESCE(p_loss_date, CURRENT_DATE);
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN RAISE EXCEPTION 'Quantity must be greater than zero'; END IF;
  IF p_reason NOT IN ('spoiled','damaged','unsold','other') THEN RAISE EXCEPTION 'Invalid loss reason'; END IF;

  v_owner_id := get_owner_id_for_staff();
  IF v_owner_id IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;

  SELECT full_name INTO v_caller_name FROM profiles WHERE id = v_caller;

  -- Verify the template belongs to this shop and load it
  SELECT * INTO v_template FROM product_templates
  WHERE id = p_template_id AND user_id = v_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found or access denied'; END IF;

  -- Snapshot wholesale cost per unit server-side (owner-only data)
  v_unit_cost := COALESCE(v_template.wholesale_cost, 0);

  -- Deduct inventory (floor 0). Bunch products track fractional counts.
  IF v_template.inventory_count IS NOT NULL THEN
    v_new_count := GREATEST(0, v_template.inventory_count - p_quantity);
    UPDATE product_templates
    SET inventory_count = v_new_count
    WHERE id = p_template_id AND user_id = v_owner_id;
  END IF;

  INSERT INTO product_losses (
    user_id, template_id, product_name, quantity, reason, notes,
    unit_cost, loss_date, recorded_by, recorded_by_name
  ) VALUES (
    v_owner_id, p_template_id, v_template.name, p_quantity, p_reason, p_notes,
    v_unit_cost, v_loss_date, v_caller, v_caller_name
  )
  RETURNING id INTO v_loss_id;

  RETURN jsonb_build_object(
    'id', v_loss_id,
    'inventory_count', v_template.inventory_count,
    'new_inventory_count', v_new_count,
    'product_name', v_template.name
  );
END;
$$;

-- Edit a loss: old quantity goes back into inventory, new quantity is deducted.
CREATE OR REPLACE FUNCTION update_product_loss(
  p_loss_id uuid,
  p_quantity numeric DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_loss_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_id uuid;
  v_loss product_losses%ROWTYPE;
  v_current_inv numeric;
  v_new_inv numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_quantity IS NOT NULL AND p_quantity <= 0 THEN RAISE EXCEPTION 'Quantity must be greater than zero'; END IF;
  IF p_reason IS NOT NULL AND p_reason NOT IN ('spoiled','damaged','unsold','other') THEN RAISE EXCEPTION 'Invalid loss reason'; END IF;

  v_owner_id := get_owner_id_for_staff();
  IF v_owner_id IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;

  SELECT * INTO v_loss FROM product_losses
  WHERE id = p_loss_id AND user_id = v_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loss record not found or access denied'; END IF;

  -- Put the old quantity back, deduct the new one
  IF v_loss.template_id IS NOT NULL THEN
    SELECT inventory_count INTO v_current_inv
    FROM product_templates WHERE id = v_loss.template_id AND user_id = v_owner_id
    FOR UPDATE;
    IF v_current_inv IS NOT NULL THEN
      v_new_inv := GREATEST(0, v_current_inv + v_loss.quantity - COALESCE(p_quantity, v_loss.quantity));
      UPDATE product_templates
      SET inventory_count = v_new_inv
      WHERE id = v_loss.template_id AND user_id = v_owner_id;
    END IF;
  END IF;

  UPDATE product_losses
  SET quantity = COALESCE(p_quantity, quantity),
      reason = COALESCE(p_reason, reason),
      notes = COALESCE(p_notes, notes),
      loss_date = COALESCE(p_loss_date, loss_date),
      updated_at = now()
  WHERE id = p_loss_id AND user_id = v_owner_id;

  RETURN jsonb_build_object('ok', true, 'new_inventory_count', v_new_inv);
END;
$$;

-- Undo a loss: quantity returns to inventory, row deleted.
CREATE OR REPLACE FUNCTION delete_product_loss(p_loss_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_id uuid;
  v_loss product_losses%ROWTYPE;
  v_new_inv numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  v_owner_id := get_owner_id_for_staff();
  IF v_owner_id IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;

  SELECT * INTO v_loss FROM product_losses
  WHERE id = p_loss_id AND user_id = v_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loss record not found or access denied'; END IF;

  IF v_loss.template_id IS NOT NULL THEN
    UPDATE product_templates
    SET inventory_count = GREATEST(0, COALESCE(inventory_count, 0) + v_loss.quantity)
    WHERE id = v_loss.template_id AND user_id = v_owner_id
    RETURNING inventory_count INTO v_new_inv;
  END IF;

  DELETE FROM product_losses WHERE id = p_loss_id AND user_id = v_owner_id;

  RETURN jsonb_build_object('ok', true, 'new_inventory_count', v_new_inv);
END;
$$;

-- Owner read: full data including unit_cost (dollars).
CREATE OR REPLACE FUNCTION get_product_losses()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN '[]'::jsonb; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', pl.id,
      'template_id', pl.template_id,
      'product_name', pl.product_name,
      'quantity', pl.quantity,
      'reason', pl.reason,
      'notes', pl.notes,
      'unit_cost', pl.unit_cost,
      'loss_date', pl.loss_date,
      'recorded_by_name', pl.recorded_by_name,
      'created_at', pl.created_at
    ) ORDER BY pl.loss_date DESC, pl.created_at DESC)
    FROM product_losses pl WHERE pl.user_id = auth.uid()
  ), '[]'::jsonb);
END;
$$;

-- Staff read: same shape WITHOUT unit_cost — dollar values never reach staff.
CREATE OR REPLACE FUNCTION get_staff_product_losses()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_id uuid;
BEGIN
  v_owner_id := get_owner_id_for_staff();
  IF v_owner_id IS NULL THEN RETURN '[]'::jsonb; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', pl.id,
      'template_id', pl.template_id,
      'product_name', pl.product_name,
      'quantity', pl.quantity,
      'reason', pl.reason,
      'notes', pl.notes,
      'loss_date', pl.loss_date,
      'recorded_by_name', pl.recorded_by_name,
      'created_at', pl.created_at
    ) ORDER BY pl.loss_date DESC, pl.created_at DESC)
    FROM product_losses pl WHERE pl.user_id = v_owner_id
  ), '[]'::jsonb);
END;
$$;

-- ============ 4. Recipe RPCs: add labor_percent ============

CREATE OR REPLACE FUNCTION save_owner_arrangement_recipe(
  p_name text,
  p_description text,
  p_website_price numeric,
  p_website_url text,
  p_photo text,
  p_ingredients jsonb,
  p_labor_percent numeric DEFAULT NULL
) RETURNS jsonb AS $$
DECLARE
  v_recipe_id uuid;
  v_result jsonb;
  v_ingredient jsonb;
  v_qty int;
  v_portion int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  INSERT INTO arrangement_recipes (user_id, name, description, website_price, website_url, photo, labor_percent)
  VALUES (auth.uid(), p_name, p_description, p_website_price, p_website_url, p_photo, p_labor_percent)
  RETURNING id INTO v_recipe_id;

  FOR v_ingredient IN SELECT * FROM jsonb_array_elements(p_ingredients) LOOP
    v_qty := COALESCE(NULLIF((v_ingredient->>'quantity'), '')::int, 1);
    v_portion := COALESCE(NULLIF((v_ingredient->>'portionDivisor'), '')::int, 1);
    INSERT INTO recipe_ingredients (recipe_id, name, quantity, type, notes, portion_divisor)
    VALUES (
      v_recipe_id,
      v_ingredient->>'name',
      v_qty,
      (v_ingredient->>'type')::product_type,
      v_ingredient->>'notes',
      v_portion
    );
  END LOOP;

  SELECT jsonb_build_object('id', id, 'updated_at', updated_at)
  INTO v_result FROM arrangement_recipes WHERE id = v_recipe_id;
  RETURN v_result;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION update_owner_arrangement_recipe(
  p_recipe_id uuid,
  p_name text,
  p_description text,
  p_website_price numeric,
  p_website_url text,
  p_photo text,
  p_ingredients jsonb,
  p_labor_percent numeric DEFAULT NULL
) RETURNS void AS $$
DECLARE
  v_ingredient jsonb;
  v_qty int;
  v_portion int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  UPDATE arrangement_recipes
  SET name = COALESCE(p_name, name),
      description = COALESCE(p_description, description),
      website_price = COALESCE(p_website_price, website_price),
      website_url = COALESCE(p_website_url, website_url),
      photo = COALESCE(p_photo, photo),
      labor_percent = COALESCE(p_labor_percent, labor_percent),
      updated_at = now()
  WHERE id = p_recipe_id AND user_id = auth.uid();

  IF p_ingredients IS NOT NULL THEN
    DELETE FROM recipe_ingredients WHERE recipe_id = p_recipe_id;
    FOR v_ingredient IN SELECT * FROM jsonb_array_elements(p_ingredients) LOOP
      v_qty := COALESCE(NULLIF((v_ingredient->>'quantity'), '')::int, 1);
      v_portion := COALESCE(NULLIF((v_ingredient->>'portionDivisor'), '')::int, 1);
      INSERT INTO recipe_ingredients (recipe_id, name, quantity, type, notes, portion_divisor)
      VALUES (
        p_recipe_id,
        v_ingredient->>'name',
        v_qty,
        (v_ingredient->>'type')::product_type,
        v_ingredient->>'notes',
        v_portion
      );
    END LOOP;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION get_owner_arrangement_recipes() RETURNS jsonb AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN '[]'::jsonb; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', ar.id, 'name', ar.name, 'description', ar.description,
      'website_price', ar.website_price, 'website_url', ar.website_url,
      'photo', ar.photo, 'updated_at', ar.updated_at, 'labor_percent', ar.labor_percent,
      'ingredients', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'name', ri.name, 'quantity', ri.quantity, 'type', ri.type,
          'notes', ri.notes, 'portionDivisor', ri.portion_divisor
        ) ORDER BY ri.id)
        FROM recipe_ingredients ri WHERE ri.recipe_id = ar.id
      ), '[]'::jsonb)
    ) ORDER BY ar.updated_at DESC)
    FROM arrangement_recipes ar WHERE ar.user_id = auth.uid()
  ), '[]'::jsonb);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- ============ 5. Privilege lockdown ============

REVOKE EXECUTE ON FUNCTION get_owner_id_for_staff() FROM anon, public;
REVOKE EXECUTE ON FUNCTION record_product_loss(uuid, numeric, text, text, date) FROM anon, public;
REVOKE EXECUTE ON FUNCTION update_product_loss(uuid, numeric, text, text, date) FROM anon, public;
REVOKE EXECUTE ON FUNCTION delete_product_loss(uuid) FROM anon, public;
REVOKE EXECUTE ON FUNCTION get_product_losses() FROM anon, public;
REVOKE EXECUTE ON FUNCTION get_staff_product_losses() FROM anon, public;
REVOKE EXECUTE ON FUNCTION save_owner_arrangement_recipe(text, text, numeric, text, text, jsonb, numeric) FROM anon, public;
REVOKE EXECUTE ON FUNCTION update_owner_arrangement_recipe(uuid, text, text, numeric, text, text, jsonb, numeric) FROM anon, public;
REVOKE EXECUTE ON FUNCTION get_owner_arrangement_recipes() FROM anon, public;

GRANT EXECUTE ON FUNCTION get_owner_id_for_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION record_product_loss(uuid, numeric, text, text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION update_product_loss(uuid, numeric, text, text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION delete_product_loss(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION get_product_losses() TO authenticated;
GRANT EXECUTE ON FUNCTION get_staff_product_losses() TO authenticated;
GRANT EXECUTE ON FUNCTION save_owner_arrangement_recipe(text, text, numeric, text, text, jsonb, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION update_owner_arrangement_recipe(uuid, text, text, numeric, text, text, jsonb, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION get_owner_arrangement_recipes() TO authenticated;
