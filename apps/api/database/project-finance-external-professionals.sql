-- The original check has a PostgreSQL-generated name. Identify it by the
-- two columns it constrains, leaving the independent kind check in place.
DO $$
DECLARE previous_check text;
BEGIN
  SELECT c.conname INTO STRICT previous_check
  FROM pg_constraint c
  WHERE c.conrelid = 'financial_parties'::regclass
    AND c.contype = 'c'
    AND cardinality(c.conkey) = 2
    AND c.conkey @> ARRAY(
      SELECT attnum FROM pg_attribute
      WHERE attrelid = c.conrelid AND attname IN ('kind', 'user_id')
    );

  EXECUTE format('ALTER TABLE financial_parties DROP CONSTRAINT %I', previous_check);
END $$;

ALTER TABLE financial_parties
  ADD CONSTRAINT financial_parties_user_link_check CHECK (
    (kind = 'client' AND user_id IS NOT NULL) OR
    kind = 'professional' OR
    (kind IN ('supplier', 'other') AND user_id IS NULL)
  );
