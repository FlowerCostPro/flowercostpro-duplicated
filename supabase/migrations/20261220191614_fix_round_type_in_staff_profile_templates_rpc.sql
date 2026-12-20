/*
# Fix round() type error in staff profile templates RPC

1. Summary
- Staff members hitting the "Create Arrangement" screen with an Occasion profile selected
  saw "function round(double precision, integer) does not exist" and an empty product list.
- Cause: `get_staff_product_templates_with_profile` stored markup values from
  `pricing_profiles` in float8 (double precision) variables, then multiplied them by the
  numeric `wholesale_cost` column. Postgres returns double precision for that mix, and
  there is no `round(double precision, integer)` overload — only `round(numeric, integer)`.

2. Modified functions
- `get_staff_product_templates_with_profile(uuid)`: markup variables are now `numeric`,
  and every `ROUND(x, 2)` operates on numeric values. Logic, return shape, and the
  fallback to `markup_settings` when the profile is missing are unchanged.

3. Security
- Function stays SECURITY DEFINER, `search_path = public`, executable by `authenticated`
  only (same as before). No privilege changes.
*/

CREATE OR REPLACE FUNCTION public.get_staff_product_templates_with_profile(p_profile_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
v_owner_id uuid;
v_stem numeric;
v_vase numeric;
v_accessory numeric;
v_other numeric;
v_bunch numeric;
BEGIN
IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
v_owner_id := get_owner_id_for_user(auth.uid());
IF v_owner_id IS NULL THEN RAISE EXCEPTION 'No owner found'; END IF;

-- Get markup values from the profile
SELECT stem, vase, accessory, other, bunch
INTO v_stem, v_vase, v_accessory, v_other, v_bunch
FROM pricing_profiles WHERE id = p_profile_id AND user_id = v_owner_id;

IF NOT FOUND THEN
-- Fallback to markup_settings
SELECT
COALESCE(ms.stem, 2.5), COALESCE(ms.vase, 2.0), COALESCE(ms.accessory, 3.0),
COALESCE(ms.other, 2.0), COALESCE(ms.bunch, 2.0)
INTO v_stem, v_vase, v_accessory, v_other, v_bunch
FROM markup_settings ms WHERE ms.user_id = v_owner_id;

v_stem := COALESCE(v_stem, 2.5);
v_vase := COALESCE(v_vase, 2.0);
v_accessory := COALESCE(v_accessory, 3.0);
v_other := COALESCE(v_other, 2.0);
v_bunch := COALESCE(v_bunch, 2.0);
END IF;

RETURN COALESCE(
(SELECT jsonb_agg(
jsonb_build_object(
'id', pt.id,
'name', pt.name,
'type', pt.type,
'unit', pt.unit,
'retail_price',
ROUND(
CASE WHEN pt.unit = 'bunch' THEN pt.wholesale_cost * v_bunch
ELSE pt.wholesale_cost *
CASE pt.type
WHEN 'stem' THEN v_stem
WHEN 'vase' THEN v_vase
WHEN 'accessory' THEN v_accessory
WHEN 'other' THEN v_other
ELSE v_stem
END
END, 2),
'inventory_count', pt.inventory_count,
'low_stock_threshold', pt.low_stock_threshold,
'last_used', pt.last_used
)
)
FROM product_templates pt
WHERE pt.user_id = v_owner_id),
'[]'::jsonb
);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_staff_product_templates_with_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_staff_product_templates_with_profile(uuid) TO authenticated;
