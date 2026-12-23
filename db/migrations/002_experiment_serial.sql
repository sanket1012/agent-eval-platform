-- Human-friendly experiment numbers (EXP-001, EXP-002, ...). The UUID stays the real key; `seq` is what people say out loud.
-- Existing rows are numbered in the order they were created.
ALTER TABLE experiments ADD COLUMN seq int;
UPDATE experiments e SET seq = s.rn FROM (SELECT id, row_number() OVER (ORDER BY created_at) AS rn FROM experiments) s WHERE e.id = s.id;
CREATE SEQUENCE experiments_seq_seq OWNED BY experiments.seq;
SELECT setval('experiments_seq_seq', coalesce((SELECT max(seq) FROM experiments), 0) + 1, false);
ALTER TABLE experiments ALTER COLUMN seq SET DEFAULT nextval('experiments_seq_seq');
ALTER TABLE experiments ALTER COLUMN seq SET NOT NULL;
ALTER TABLE experiments ADD CONSTRAINT experiments_seq_key UNIQUE (seq);
