-- Inventory grid (QA C-02): the same answer as before, in one pass.
-- Before: app_reserved_peak was called once per product per day (301 products x 31 days = 9,331
-- calls, 1.9 s), each scanning reservations again. Now reservations are read once and the peak is
-- taken at the same instants app_reserved_peak uses: the start of each day, and every reservation
-- start inside that day. A reservation counts at an instant when starts_at <= t < blocked_until.
-- Capacity is still app_capacity, once per product.
CREATE OR REPLACE FUNCTION app_daily_availability(p_location uuid, p_from date, p_days integer, p_tz text)
RETURNS TABLE (product_id uuid, day date, owned integer, held integer)
LANGUAGE sql STABLE AS $$
  WITH days AS (
    SELECT d::date AS day, (d AT TIME ZONE p_tz) AS s, ((d + interval '1 day') AT TIME ZONE p_tz) AS e
    FROM generate_series(p_from::timestamp, (p_from + (least(greatest(p_days, 1), 62) - 1))::timestamp, interval '1 day') AS d
  ), prods AS (
    SELECT p.id, app_capacity(p.id, p_location) AS owned
    FROM products p
    WHERE p.tenant_id = app_current_tenant() AND p.status = 'active' AND p.tracking <> 'none' AND p.kind IN ('rental','addon')
  ), res AS (
    SELECT r.product_id, r.quantity, r.starts_at, r.blocked_until
    FROM reservations r
    WHERE r.tenant_id = app_current_tenant() AND r.location_id = p_location
      AND r.starts_at < (SELECT max(e) FROM days) AND r.blocked_until > (SELECT min(s) FROM days)
      AND r.product_id IN (SELECT id FROM prods)
  ), points AS (
    SELECT pr.id AS product_id, dy.day, dy.s AS t FROM prods pr CROSS JOIN days dy
    UNION
    SELECT r.product_id, dy.day, r.starts_at FROM res r JOIN days dy ON r.starts_at >= dy.s AND r.starts_at < dy.e
  ), at_point AS (
    SELECT pt.product_id, pt.day, coalesce(sum(r.quantity), 0)::int AS qty
    FROM points pt
    LEFT JOIN res r ON r.product_id = pt.product_id AND r.starts_at <= pt.t AND r.blocked_until > pt.t
    GROUP BY pt.product_id, pt.day, pt.t
  )
  SELECT pr.id, ap.day, pr.owned, max(ap.qty)::int
  FROM prods pr JOIN at_point ap ON ap.product_id = pr.id
  GROUP BY pr.id, pr.owned, ap.day
$$;
