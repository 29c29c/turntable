-- Keep previously assigned work in its project, without applying the old
-- column default to future tasks. Do not touch explicit or framed assignments.
BEGIN;
UPDATE "PlanEntry" AS e
SET content = jsonb_set(e.content, '{project}', c.value->'project')
FROM "Planner" AS p, LATERAL jsonb_array_elements(p.layout->'columns') AS c(value)
WHERE e."userId" = p."userId" AND e.content->>'column' = c.value->>'id'
  AND c.value->>'project' IS NOT NULL AND e.content->>'project' IS NULL
  AND e.content->>'block' IS NULL AND e.content->>'source' IS NULL;

UPDATE "Planner" AS p
SET layout = jsonb_set(layout, '{columns}', (
  SELECT jsonb_agg(c.value - 'project' ORDER BY c.position)
  FROM jsonb_array_elements(p.layout->'columns') WITH ORDINALITY AS c(value, position)
)), revision = revision + 1
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p.layout->'columns') c WHERE c ? 'project');
COMMIT;
