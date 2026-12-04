-- QA JG-06 (rest): a message about a booking follows the booking, like the other booking rows (0057):
-- visible and writable only when its order is visible in the transaction's scope. Messages with no
-- order (team notices) are unaffected. Platform paths (sending, the log) read with verticals 'all'.
CREATE POLICY messages_order_scope ON messages AS RESTRICTIVE FOR ALL TO rental_app
  USING (order_id IS NULL OR app_order_visible(order_id))
  WITH CHECK (order_id IS NULL OR app_order_visible(order_id));
