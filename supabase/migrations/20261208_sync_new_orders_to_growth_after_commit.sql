-- Keep Supabase's live order-to-Growth trigger in source-controlled migration history.
-- The deferred insert runs at transaction commit, after order_items are written.
-- The same trigger was already applied and verified in production on 2026-12-07.

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'sync_growth_orders_after_store_insert'
      AND tgrelid = 'public.orders'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE CONSTRAINT TRIGGER sync_growth_orders_after_store_insert
    AFTER INSERT ON public.orders
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION private.sync_emb_sparkly_order_to_growth();
  END IF;
END
$migration$;
