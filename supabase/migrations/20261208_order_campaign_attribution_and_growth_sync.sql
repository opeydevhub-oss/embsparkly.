-- Persist anonymous UTM tags on orders and sync complete order details to Growth.
-- No customer contact or address data is included in the Growth payload.
BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS utm_source text,
  ADD COLUMN IF NOT EXISTS utm_medium text,
  ADD COLUMN IF NOT EXISTS utm_campaign text;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_utm_source_length_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_utm_source_length_check
      CHECK (utm_source IS NULL OR char_length(utm_source) <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_utm_medium_length_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_utm_medium_length_check
      CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_utm_campaign_length_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_utm_campaign_length_check
      CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 120);
  END IF;
END
$constraints$;

CREATE OR REPLACE FUNCTION private.post_growth_order(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_secret text;
  v_order public.orders%rowtype;
  v_items jsonb;
  v_payload jsonb;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'growth_order_sync_secret'
  LIMIT 1;

  IF coalesce(v_secret, '') = '' THEN
    RAISE WARNING 'Growth order sync skipped: shared secret is not configured';
    RETURN;
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('name', p.name, 'quantity', oi.quantity, 'price', oi.price)
      ORDER BY oi.id
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.order_items oi
  JOIN public.products p ON p.id = oi.product_id
  WHERE oi.order_id = v_order.id;

  v_payload := jsonb_build_object(
    'order', jsonb_build_object(
      'id', v_order.id::text,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'total', v_order.total,
      'created_at', v_order.created_at,
      'utm_source', v_order.utm_source,
      'utm_medium', v_order.utm_medium,
      'utm_campaign', v_order.utm_campaign
    ),
    'items', v_items
  );

  PERFORM net.http_post(
    url := 'https://br-aged-recipe-bhlh0dw4-growthapi.compute.c-10.eu-central-1.aws.neon.tech/api/integrations/supabase/orders',
    body := v_payload,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    )
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Growth order sync enqueue failed for order % (SQLSTATE %)', p_order_id, SQLSTATE;
END;
$function$;

CREATE OR REPLACE FUNCTION private.sync_emb_sparkly_order_to_growth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status
     AND NEW.total IS NOT DISTINCT FROM OLD.total
     AND NEW.stripe_session_id IS NOT DISTINCT FROM OLD.stripe_session_id
     AND NEW.utm_source IS NOT DISTINCT FROM OLD.utm_source
     AND NEW.utm_medium IS NOT DISTINCT FROM OLD.utm_medium
     AND NEW.utm_campaign IS NOT DISTINCT FROM OLD.utm_campaign THEN
    RETURN NEW;
  END IF;

  PERFORM private.post_growth_order(NEW.id);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Growth order update sync failed for order % (SQLSTATE %)', NEW.id, SQLSTATE;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.sync_emb_sparkly_order_items_to_growth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order_id uuid;
BEGIN
  FOR v_order_id IN
    SELECT DISTINCT order_id FROM new_rows WHERE order_id IS NOT NULL
  LOOP
    PERFORM private.post_growth_order(v_order_id);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Growth order line-item sync failed (SQLSTATE %)', SQLSTATE;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS sync_growth_orders_after_store_insert ON public.orders;
DROP TRIGGER IF EXISTS sync_growth_orders_after_store_line_items_insert ON public.order_items;

CREATE TRIGGER sync_growth_orders_after_store_line_items_insert
AFTER INSERT ON public.order_items
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT
EXECUTE FUNCTION private.sync_emb_sparkly_order_items_to_growth();

COMMIT;
