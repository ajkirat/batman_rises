-- Integrity rules enforced by the database itself, so no bug in application code can break them.

-- 1. Amounts are positive whole paise; a posting is a debit or a credit, never both, never negative.
ALTER TABLE "Transaction" ADD CONSTRAINT "txn_amount_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "Posting" ADD CONSTRAINT "posting_one_sided" CHECK ("debitMinor" >= 0 AND "creditMinor" >= 0 AND ("debitMinor" = 0 OR "creditMinor" = 0));

-- 2. Double entry: at commit time, the postings of every transaction must balance (debits = credits).
CREATE OR REPLACE FUNCTION check_postings_balance() RETURNS trigger AS $$
DECLARE
  d bigint;
  c bigint;
  tid text;
BEGIN
  tid := COALESCE(NEW."transactionId", OLD."transactionId");
  SELECT COALESCE(SUM("debitMinor"), 0), COALESCE(SUM("creditMinor"), 0) INTO d, c FROM "Posting" WHERE "transactionId" = tid;
  IF d <> c THEN
    RAISE EXCEPTION 'Postings for transaction % do not balance (debit %, credit %)', tid, d, c USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER posting_balance
  AFTER INSERT OR UPDATE OR DELETE ON "Posting"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_postings_balance();

-- 3. Postings of a confirmed transaction are immutable (a correction is a reversal, never an edit).
CREATE OR REPLACE FUNCTION block_posting_change() RETURNS trigger AS $$
BEGIN
  IF current_setting('namma.allow_destructive', true) = 'on' THEN
    RETURN COALESCE(OLD, NEW);
  END IF;
  RAISE EXCEPTION 'Postings cannot be changed or deleted; post a reversal instead' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER posting_immutable
  BEFORE UPDATE OR DELETE ON "Posting"
  FOR EACH ROW EXECUTE FUNCTION block_posting_change();

-- 4. The audit log is append-only. Only a full account deletion (which sets namma.allow_destructive for its own transaction) may remove rows.
CREATE OR REPLACE FUNCTION block_audit_change() RETURNS trigger AS $$
BEGIN
  IF current_setting('namma.allow_destructive', true) = 'on' THEN
    RETURN COALESCE(OLD, NEW);
  END IF;
  RAISE EXCEPTION 'The audit log is append-only' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_append_only
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION block_audit_change();
