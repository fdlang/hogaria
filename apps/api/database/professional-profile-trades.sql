CREATE TABLE professional_trades (
  trade_key text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80)
);

ALTER TABLE professional_profiles
  DROP CONSTRAINT professional_profiles_profesion_check,
  ADD CONSTRAINT professional_profiles_trade_length
    CHECK (profesion IS NULL OR char_length(btrim(profesion)) BETWEEN 1 AND 80);
