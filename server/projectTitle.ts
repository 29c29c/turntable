import type { Layout, Project } from './planning.js';

// Frames own their classification. A review-only project can share an existing
// column's identity without requiring a writable column to be created.
export function projectPath(layout: Layout, p: Project) {
  const primary = layout.blocks.find((b) => b.project === p.id)?.columns[0] ?? p.typeColumn;
  const col = layout.columns.find((c) => c.id === primary && c.type === 'task');
  return {
    subject: col ? col.subject : p.subject,
    taskType: col?.title ?? p.taskType,
    title: p.title,
  };
}
export function projectTitle(layout: Layout, p: Project) {
  const { subject, taskType, title } = projectPath(layout, p);
  return [subject, taskType, title].filter(Boolean).join('-');
}

// Preserve the last path for retained reviews and timers after a frame is
// unlinked. Review-only projects can also predate their matching annual column.
export function syncProjectPaths(before: Layout, next: Layout) {
  const primary = new Map<string, string>();
  for (const b of next.blocks) if (!primary.has(b.project)) primary.set(b.project, b.columns[0]);
  const columns = next.columns.filter((c) => c.type === 'task');
  const previous = new Map(before.projects.map((p) => [p.id, p]));
  for (const p of next.projects) {
    const ref = primary.get(p.id) ?? p.typeColumn;
    const col =
      columns.find((c) => c.id === ref) ??
      (p.taskType
        ? columns.find((c) => !c.archivedOn && c.subject === p.subject && c.title === p.taskType)
        : undefined);
    if (col) {
      p.subject = col.subject;
      p.taskType = col.title;
    } else if (!p.taskType) {
      const old = previous.get(p.id);
      if (old) {
        const path = projectPath(before, old);
        p.subject = path.subject;
        p.taskType = path.taskType;
      }
    }
    p.typeColumn = col?.id;
  }
}
