-- SPEC §5.2: brief cache validity digest = sha256 of canonical JSON
-- {promptVersion, briefType, language, lookbackDays, fresh WindowStats, sanitized note snippets}.
-- Nullable: rows without a digest are never reused from the cache.
ALTER TABLE generated_briefs ADD COLUMN input_digest TEXT;
