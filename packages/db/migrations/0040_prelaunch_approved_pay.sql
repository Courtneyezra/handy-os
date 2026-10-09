DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM quote_versions v
    LEFT JOIN settings s ON s.business_id = v.business_id
      AND s.key = 'pricing.handyman_labour_share_percent'
    WHERE v.approved_by IS NOT NULL
      AND NOT (v.pricing ? 'handymanLabourSharePercent')
      AND (s.value IS NULL OR jsonb_typeof(s.value) <> 'number'
        OR s.value::text::numeric < 0 OR s.value::text::numeric > 100
        OR trunc(s.value::text::numeric) <> s.value::text::numeric)
  ) THEN
    RAISE EXCEPTION 'prelaunch approved pay backfill requires a valid recorded business labour share';
  END IF;
ALTER TABLE quote_versions DISABLE TRIGGER require_event;
UPDATE quote_versions v
SET pricing = v.pricing || jsonb_build_object('handymanLabourSharePercent', s.value)
FROM settings s
WHERE s.business_id = v.business_id
  AND s.key = 'pricing.handyman_labour_share_percent'
  AND v.approved_by IS NOT NULL
  AND NOT (v.pricing ? 'handymanLabourSharePercent');
ALTER TABLE quote_versions ENABLE TRIGGER require_event;
END;
$$;
