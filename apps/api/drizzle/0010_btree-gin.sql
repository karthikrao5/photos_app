-- Multi-column GIN indexes that lead with library_id (row-level security, ADR-0010 D10.5)
-- need btree_gin, a trusted extension the database owner can create.
CREATE EXTENSION IF NOT EXISTS btree_gin;
