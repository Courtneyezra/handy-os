-- An offer must already have a priced standing quote, including synthetic seeds.
CREATE FUNCTION handy_offer_requires_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM quotes q JOIN quote_versions v ON v.business_id = q.business_id AND v.quote_id = q.id
    WHERE q.business_id = NEW.business_id AND q.job_id = NEW.job_id
      AND v.status IN ('draft', 'approved', 'sent', 'accepted')
      AND EXISTS (SELECT 1 FROM quote_lines l WHERE l.business_id = v.business_id AND l.quote_version_id = v.id)
  ) THEN
    RAISE EXCEPTION 'offer_requires_priced_quote';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER offers_require_price BEFORE INSERT ON offers FOR EACH ROW EXECUTE FUNCTION handy_offer_requires_price();
