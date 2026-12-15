import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Plus, Trash2 } from 'lucide-react';
import {
  columnLabel,
  subjectWheel,
  isDraft,
  type Column,
  type Layout,
  type Entry,
} from '../../server/planning';
import { parseTable } from './sheet';

export function taskColumn(title: string, subject?: string): Column {
  return {
    id: crypto.randomUUID(),
    type: 'task',
    title,
    subject,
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

function lastSubjectIndex(columns: Column[], subject?: string) {
  if (!subject) return -1;
  return columns
    .map((c) => (c.type === 'task' && !c.archivedOn ? c.subject : undefined))
    .lastIndexOf(subject);
}

export function SubjectWheelField({ layout, subject }: { layout: Layout; subject: string }) {
  const enabled = subjectWheel(layout, subject);
  return (
    <label className="inline">
      <input
        key={subject + String(enabled)}
        name="subjectWheel"
        type="checkbox"
        defaultChecked={enabled}
      />
      允许本科目加入转盘
    </label>
  );
}

export function ColumnForm({
  layout,
  editing,
  after,
  entries,
  busy,
  save,
  archive,
  remove,
  insert,
}: {
  layout: Layout;
  editing?: Column;
  after?: Column;
  entries: Entry[];
  busy: boolean;
  save: (columns: Column[], focusId: string, setting?: Layout['subjectSettings'][number]) => void;
  archive: (c: Column) => void;
  remove: (c: Column) => void;
  insert: (c: Column) => void;
}) {
  const [text, setText] = useState(editing?.title ?? '');
  const [subject, setSubject] = useState(editing?.subject ?? after?.subject ?? '');
  const [atEnd, setAtEnd] = useState(!after);
  const titles = editing
    ? [text.trim()]
    : parseTable(text)
        .flat()
        .map((s) => s.trim())
        .filter(Boolean);
  const subjects = [
    ...new Set(
      [
        ...layout.columns.filter((c) => !c.archivedOn && c.type === 'task'),
        ...layout.projects.filter((p) =>
          layout.tables.some((t) => t.project === p.id && t.kind === 'standalone'),
        ),
      ].flatMap((c) => (c.subject ? [c.subject] : [])),
    ),
  ];
  const tasks = editing ? entries.filter((e) => e.column === editing.id) : [];
  const planned = tasks.filter((e) => !isDraft(layout, e));
  const valid = titles.length > 0 && titles.every((t) => t && t.length <= 100);
  return (
    <>
      <form
        className="column-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!valid || busy) return;
          const subjectName = subject.trim() || undefined;
          const wheel = new FormData(ev.currentTarget).has('subjectWheel');
          const setting =
            subjectName && wheel !== subjectWheel(layout, subjectName)
              ? { subject: subjectName, wheel }
              : undefined;
          const columns = [...layout.columns];
          if (editing) {
            const i = columns.findIndex((c) => c.id === editing.id);
            columns[i] = { ...editing, title: titles[0], subject: subjectName };
            if (subjectName && subjectName !== editing.subject) {
              const [moved] = columns.splice(i, 1);
              const last = lastSubjectIndex(columns, subjectName);
              columns.splice(last < 0 ? i : last + 1, 0, moved);
            }
            save(columns, editing.id, setting);
            return;
          }
          const added = titles.map((t) => taskColumn(t, subjectName));
          const last = lastSubjectIndex(columns, subjectName);
          const index =
            last >= 0 && atEnd
              ? last + 1
              : after
                ? columns.findIndex((c) => c.id === after.id) + 1
                : columns.length;
          columns.splice(index, 0, ...added);
          revealColumn(columns, added[0].id);
          save(columns, added[0].id, setting);
        }}
      >
        <label>
          任务类型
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
              placeholder="例如 听力"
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
            maxLength={100}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              setAtEnd(true);
            }}
            placeholder="例如 日语"
          />
        </label>
        {subjects.length > 0 && (
          <div className="tool-wrap" aria-label="已有科目">
            {subjects.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={subject === s}
                onClick={() => {
                  setSubject(s);
                  setAtEnd(true);
                }}
              >
                {s}
              </button>
            ))}
            <button type="button" aria-pressed={!subject} onClick={() => setSubject('')}>
              无科目
            </button>
          </div>
        )}
        {subject.trim() && <SubjectWheelField layout={layout} subject={subject.trim()} />}
        {!editing && subjects.includes(subject.trim()) && (
          <small>
            {atEnd
              ? '新列将放到「' + subject.trim() + '」的最右侧。'
              : '新列将放在当前列右侧。点击科目名可改放到该科目末尾。'}
          </small>
        )}
        {titles.some((t) => t.length > 100) && <small>每个任务类型最多 100 个字。</small>}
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
            已完成 {planned.filter((e) => e.status === 'done').length} / {planned.length} 项
            {tasks.length > planned.length &&
              ' · 待安排 ' + (tasks.length - planned.length) + ' 项'}
          </div>
          <button className="column-action" disabled={busy} onClick={() => archive(editing)}>
            <Archive />
            归档此列
          </button>
          <button className="column-action danger" disabled={busy} onClick={() => remove(editing)}>
            <Trash2 />
            删除此列
          </button>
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
        placeholder="搜索科目、任务类型或内容"
        value={query}
        onChange={(ev) => setQuery(ev.target.value)}
      />
      {!columns.length && <p>没有匹配的归档列。</p>}
      {columns.map((c) => {
        const items = byColumn.get(c.id)!;
        const planned = items.filter((e) => !isDraft(layout, e));
        return (
          <section className="archive-row" key={c.id}>
            <button
              className="archive-title"
              aria-expanded={opened === c.id}
              onClick={() => setOpened(opened === c.id ? undefined : c.id)}
            >
              <strong>{columnLabel(c)}</strong>
              <small>
                {c.archivedOn} 归档 · 完成 {planned.filter((e) => e.status === 'done').length} /{' '}
                {planned.length} 项
                {items.length > planned.length &&
                  ' · 待安排 ' + (items.length - planned.length) + ' 项'}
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
                      {e.date} ·{' '}
                      {isDraft(layout, e)
                        ? '待安排'
                        : { todo: '待办', done: '已完成', skip: '搁置' }[e.status]}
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
