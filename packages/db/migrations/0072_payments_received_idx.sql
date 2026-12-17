-- Payments by date (QA AC-06): the payments, deposits and processor reports filter on received_at. Without this
-- index every report read all of a workspace's payments.
CREATE INDEX payments_received_idx ON payments (tenant_id, received_at);
