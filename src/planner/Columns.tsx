import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Plus } from 'lucide-react';
import { columnLabel, type Column, type Layout, type Entry } from '../../server/planning';
import { ProjectSelect } from './Tools';
import { parseTable } from './sheet';

export function taskColumn(title: string, subject?: string, project?: string): Column {
  return {
    id: crypto.randomUUID(),
    type: 'task',
    title,
    subject,
    project,
    width: 134,
    hidden: false,
  };
}

// A restored or newly inserted column should never disappear behind a folded section.
export function revealColumn(columns: Column[], id: string) {
  const index = columns.findIndex((c) => c.id === id);
  for (let i = index - 1; i >= 0; i--) {
    const c = columns[i];
    if (c.type === 'stage') {
      if (c.collapsed) columns[i] = { ...c, collapsed: false };
      break;
    }
  }
}

export function ColumnForm({
  layout,
  editing,
  after,
  entries,
  busy,
  save,
  archive,
  insert,
}: {
  layout: Layout;
  editing?: Column;
  after?: Column;
  entries: Entry[];
  busy: boolean;
  save: (columns: Column[], focusId: string) => void;
  archive: (c: Column) => void;
  insert: (c: Column) => void;
}) {
  const [text, setText] = useState(editing?.title ?? '');
  const [subject, setSubject] = useState(editing?.subject ?? after?.subject ?? '');
  const [project, setProject] = useState(editing?.project);
  const titles = editing
    ? [text.trim()]
    : parseTable(text)
        .flat()
        .map((s) => s.trim())
        .filter(Boolean);
  const subjects = [...new Set(layout.columns.map((c) => c.subject).filter(Boolean))];
  const tasks = editing ? entries.filter((e) => e.column === editing.id) : [];
  const valid = titles.length > 0 && titles.every((t) => t && t.length <= 100);
  return (
    <>
      <form
        className="column-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!valid || busy) return;
          const subjectName = subject.trim() || undefined;
          const columns = [...layout.columns];
          if (editing) {
            save(
              columns.map((c) =>
                c.id === editing.id ? { ...c, title: titles[0], subject: subjectName, project } : c,
              ),
              editing.id,
            );
            return;
          }
          const added = titles.map((t) => taskColumn(t, subjectName, project));
          const index = after ? columns.findIndex((c) => c.id === after.id) + 1 : columns.length;
          columns.splice(index, 0, ...added);
          revealColumn(columns, added[0].id);
          save(columns, added[0].id);
        }}
      >
        <label>
          事项名
          {editing ? (
            <input
              autoFocus
              required
              maxLength={100}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          ) : (
            <textarea
              rows={2}
              autoFocus
              required
              placeholder="例如 读新闻"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
          )}
        </label>
        {!editing && (
          <small>回车建列，Shift + Enter 换行。也可以粘贴一行或一列 Excel 表头，批量建列。</small>
        )}
        <label>
          科目（可选）
          <input
            list="column-subjects"
            maxLength={100}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="例如 日语"
          />
        </label>
        <datalist id="column-subjects">
          {subjects.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {layout.projects.length > 0 && (
          <details open={!!editing?.project}>
            <summary>关联项目（可选）</summary>
            <ProjectSelect
              layout={layout}
              value={project}
              onChange={setProject}
              placeholder="独立使用，按列统计"
            />
          </details>
        )}
        {titles.some((t) => t.length > 100) && <small>每个事项名最多 100 个字。</small>}
        <button className="button primary" disabled={busy || !valid}>
          {editing ? '保存列设置' : titles.length > 1 ? '创建 ' + titles.length + ' 列' : '创建列'}
        </button>
      </form>
      {editing && (
        <>
          <button className="column-action" onClick={() => insert(editing)}>
            <Plus />
            在右侧新建列
          </button>
          <hr />
          <div className="summary-line">
            已完成 {tasks.filter((e) => e.status === 'done').length} / {tasks.length} 项
          </div>
          <button className="column-action" disabled={busy} onClick={() => archive(editing)}>
            <Archive />
            归档此列
          </button>
          <small>保留原有记录和后续复习。归档后可在「已归档」查看和恢复。</small>
        </>
      )}
    </>
  );
}

export function ArchivePanel({
  layout,
  entries,
  restore,
  busy,
  initial,
}: {
  layout: Layout;
  entries: Entry[];
  restore: (c: Column) => void;
  busy: boolean;
  initial?: string;
}) {
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState(initial);
  const byColumn = useMemo(() => {
    const map = new Map(
      layout.columns.filter((c) => c.archivedOn).map((c) => [c.id, [] as Entry[]]),
    );
    for (const e of entries) map.get(e.column)?.push(e);
    return map;
  }, [entries, layout.columns]);
  const match = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const columns = layout.columns
    .filter(
      (c) =>
        c.archivedOn &&
        (match(columnLabel(c)) ||
          byColumn.get(c.id)?.some((e) => match(e.title) || match(e.note ?? ''))),
    )
    .sort((a, b) => b.archivedOn!.localeCompare(a.archivedOn!));
  if (!byColumn.size)
    return layout.blocks.some((b) => b.archivedOn) ? null : (
      <p>还没有归档列。点击任务列标题旁的箭头，选择「归档此列」。</p>
    );
  return (
    <>
      <input
        type="search"
        placeholder="搜索科目、事项或任务"
        value={query}
        onChange={(ev) => setQuery(ev.target.value)}
      />
      {!columns.length && <p>没有匹配的归档列。</p>}
      {columns.map((c) => {
        const items = byColumn.get(c.id)!;
        return (
          <section className="archive-row" key={c.id}>
            <button
              className="archive-title"
              aria-expanded={opened === c.id}
              onClick={() => setOpened(opened === c.id ? undefined : c.id)}
            >
              <strong>{columnLabel(c)}</strong>
              <small>
                {c.archivedOn} 归档 · 完成 {items.filter((e) => e.status === 'done').length} /{' '}
                {items.length} 项
              </small>
            </button>
            <button className="column-action" disabled={busy} onClick={() => restore(c)}>
              <ArchiveRestore />
              恢复
            </button>
            {opened === c.id && (
              <div className="archive-items">
                {!items.length && <small>这列没有任务记录。</small>}
                {items.map((e) => (
                  <div key={e.id} className={e.status}>
                    <small>
                      {e.date} · {{ todo: '待办', done: '已完成', skip: '跳过' }[e.status]}
                    </small>
                    <div>{e.title}</div>
                    {e.note && <small>{e.note}</small>}
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}
