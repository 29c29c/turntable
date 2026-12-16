import { useState } from 'react';
import { ArrowRight, ArchiveRestore } from 'lucide-react';
import {
  addDays,
  projectTitle,
  subjectWheel,
  newEntry,
  type Book,
  type Column,
  type Patch,
  type ProjectBlock,
  type Upcoming,
  type Project,
} from '../../server/planning';
import { reshape, validateBlocks, contains } from '../../server/blocks';
import { parseTable } from './sheet';
import { removeReviews } from './changes';
import type { Save } from './Tools';

const colors = ['#537fc3', '#9972bb', '#c37b41', '#348b83', '#c36588', '#637e42'];
type Props = { book: Book; save: Save; notify: (s: string) => void };
type Range = Pick<ProjectBlock, 'columns' | 'start' | 'end'>;
function build(book: Book, range: Range, title: string, color: string, wheel = true) {
  const project: Project = {
    id: crypto.randomUUID(),
    title: title.trim(),
    category: '学习',
    color,
    wheel,
  };
  const block: ProjectBlock = { ...range, id: crypto.randomUUID(), project: project.id };
  const layout = { ...book.layout, projects: [...book.layout.projects, project] };
  const patch = reshape({ ...book, layout }, block);
  return { block, patch };
}

export function BlockForm({
  book,
  range,
  save,
  notify,
  choose,
  editing,
  archive,
  review,
  move,
  unlink,
}: {
  range: Range;
  choose: (b: ProjectBlock) => void;
  editing?: ProjectBlock;
  archive: (b: ProjectBlock) => void;
  review: () => void;
  move: () => void;
  unlink: (b: ProjectBlock) => void;
} & Props) {
  const { layout } = book;
  const project = layout.projects.find((p) => p.id === editing?.project);
  const [name, setName] = useState(project?.title ?? '');
  const [color, setColor] = useState(
    project?.color ?? colors[layout.projects.length % colors.length],
  );
  const [wheel, setWheel] = useState(project?.wheel ?? true);
  const [start, setStart] = useState(range.start),
    [end, setEnd] = useState(range.end);
  const primary = layout.columns.find((c) => c.id === range.columns[0]);
  const wheelAllowed = subjectWheel(layout, primary?.subject);
  const items = editing ? book.entries.filter((e) => e.block === editing.id) : [];
  const ended = layout.tables.some((t) => t.id === editing?.table && t.archivedOn);
  const reviews = items.filter((e) => e.rounds).length;
  const fullName = [primary?.subject, primary?.title, name.trim() || '项目名称']
    .filter(Boolean)
    .join('-');
  if (
    !range.columns.length ||
    range.columns.some((id) => !layout.columns.some((c) => c.id === id && c.type === 'task'))
  )
    return <p>请在普通任务列内选中一段日期。</p>;
  return (
    <>
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          try {
            if (project && editing) {
              const projects = layout.projects.map((p) =>
                p === project ? { ...p, title: name.trim(), color, wheel } : p,
              );
              const next = { ...editing, start, end };
              save(reshape({ ...book, layout: { ...layout, projects } }, next));
              choose(next);
            } else {
              const { block, patch } = build(book, { ...range, start, end }, name, color, wheel);
              save(patch);
              choose(block);
            }
          } catch (err) {
            notify((err as Error).message);
          }
        }}
      >
        <strong className="frame-path" style={{ borderLeftColor: color }}>
          {fullName}
        </strong>
        <label>
          项目名称
          <input
            autoFocus
            value={name}
            maxLength={100}
            required
            placeholder="例如 计算机网络"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="color-options">
          {[...new Set([...colors, ...(project ? [project.color] : [])])].map((c) => (
            <button
              type="button"
              key={c}
              aria-label={'边框颜色 ' + c}
              aria-pressed={color === c}
              style={{ background: c, color: 'white' }}
              onClick={() => setColor(c)}
            >
              {color === c ? '✓' : ''}
            </button>
          ))}
        </div>
        <div className="pair">
          <label>
            框起始日
            <input
              type="date"
              value={start}
              required
              onChange={(ev) => setStart(ev.target.value)}
            />
          </label>
          <label>
            框结束日
            <input
              type="date"
              min={start}
              required
              value={end}
              onChange={(ev) => setEnd(ev.target.value)}
            />
          </label>
        </div>
        {range.columns.length > 1 && (
          <small>
            跨 {range.columns.length} 列，按首列「{primary?.title}」命名。
          </small>
        )}
        <label className="inline">
          <input
            type="checkbox"
            disabled={!wheelAllowed}
            checked={wheelAllowed && wheel}
            onChange={(e) => setWheel(e.target.checked)}
          />
          {wheelAllowed ? '自动加入转盘' : '科目已关闭转盘'}
        </label>
        <small>
          {editing
            ? '调整范围只改变任务归属。需要移动任务时，请使用调整排期。'
            : '框内任务自动归入项目，复习需另行安排。'}
        </small>
        <button className="button primary" disabled={!name.trim()}>
          {editing ? '保存项目框' : '创建项目框'}
        </button>
      </form>
      {editing && (
        <>
          <div className="summary-line">
            {items.length} 项 · 完成 {items.filter((e) => e.status === 'done').length} 项 ·{' '}
            {ended
              ? '复习已归档'
              : reviews
                ? reviews + ' 项已排复习'
                : editing.table
                  ? '已设置整框复习'
                  : '未安排复习'}
          </div>
          <div className="tool-wrap">
            <button onClick={move}>整框调整排期</button>
            <button onClick={review}>{editing.table ? '查看周期复习' : '添加周期复习'}</button>
            {(!!reviews || editing.table) && (
              <button
                onClick={() => {
                  if (confirm('取消此框的复习安排并移除各轮复习记录？原任务、计时和其他项目保留。'))
                    save(removeReviews(book, [], editing));
                }}
              >
                取消整框复习
              </button>
            )}
            <button onClick={() => archive(editing)}>归档项目框</button>
            <button onClick={() => unlink(editing)}>解除项目框</button>
          </div>
        </>
      )}
    </>
  );
}

export type Draft = Upcoming['cells'][number];
export const draftFor = (row: Upcoming, column: string): Draft =>
  row.cells.find((x) => x.column === column) ?? { column, title: '', items: [] };
export function updateDraft(book: Book, rowId: string, draft: Draft): Patch {
  const { layout } = book;
  const upcoming = layout.upcoming.map((row) => {
    if (row.id !== rowId) return row;
    const cells = row.cells.filter((x) => x.column !== draft.column);
    if (draft.title.trim()) cells.push({ ...draft, title: draft.title.trim() });
    return { ...row, cells };
  });
  return { layout: { ...layout, upcoming }, put: [], remove: [] };
}
export function NextRow({
  row,
  cols,
  top,
  edit,
  open,
  manage,
}: {
  row: Upcoming;
  cols: Column[];
  top: number;
  edit: (draft: Draft) => void;
  open: (draft: Draft) => void;
  manage: () => void;
}) {
  return (
    <div
      className="sheet-row next-row"
      style={{ top }}
      role="row"
      onKeyDown={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
      onCut={(e) => e.stopPropagation()}
    >
      <div className="frozen">
        <button title="管理接下来行" onClick={manage}>
          接下来
        </button>
      </div>
      {cols.map((c) => {
        const item = draftFor(row, c.id);
        return (
          <div key={c.id} className="draft-cell" style={{ width: c.width }}>
            {c.type === 'task' && (
              <>
                <input
                  key={item.title}
                  aria-label={c.title + ' 接下来'}
                  placeholder="待安排"
                  defaultValue={item.title}
                  maxLength={100}
                  onKeyDown={(ev) => {
                    const input = ev.currentTarget;
                    if (ev.nativeEvent.isComposing) return;
                    if (ev.key === 'Enter') input.blur();
                    if (ev.key === 'Escape') {
                      input.value = item.title;
                      input.blur();
                    }
                  }}
                  onBlur={(ev) => {
                    const title = ev.target.value.trim();
                    if (title === item.title) return;
                    if (!title && item.items.length) {
                      ev.target.value = item.title;
                      open(item);
                      return;
                    }
                    edit({ ...item, title });
                  }}
                  onPaste={(ev) => {
                    const values = parseTable(ev.clipboardData.getData('text/plain'))
                      .flat()
                      .map((t) => t.trim())
                      .filter(Boolean);
                    if (values.length < 2) return;
                    ev.preventDefault();
                    const title = ev.currentTarget.value.trim() || values.shift()!;
                    ev.currentTarget.value = item.title;
                    edit({ column: c.id, title, items: values });
                  }}
                />
                <button
                  title="补充计划或排入年表"
                  aria-label={c.title + ' 排入年表'}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(ev) => {
                    const input = ev.currentTarget.previousElementSibling as HTMLInputElement;
                    const title = input.value.trim();
                    input.value = item.title;
                    open({ ...item, title: title || item.title });
                  }}
                >
                  {item.items.length || <ArrowRight />}
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function DraftPanel({
  book,
  row,
  draft,
  notify,
  save,
  go,
}: { row: Upcoming; draft?: Draft; go: (date: string, col: string) => void } & Props) {
  const { layout, entries } = book;
  const [after, setAfter] = useState(row.after);
  const [name, setName] = useState(draft?.title ?? '');
  const [text, setText] = useState(draft?.items.join('\n') ?? '');
  const [start, setStart] = useState(() => {
    let last = row.after;
    for (const e of entries)
      if (
        e.column === draft?.column &&
        e.date > last &&
        !layout.blocks.some((b) => b.id === e.block && b.archivedOn)
      )
        last = e.date;
    for (const b of layout.blocks)
      if (draft && b.columns.includes(draft.column) && !b.archivedOn && b.end > last) last = b.end;
    return addDays(last, 1);
  });
  if (!draft)
    return (
      <>
        <label>
          显示在此日期之后
          <input type="date" value={after} onChange={(e) => setAfter(e.target.value)} />
        </label>
        <small>这行只占表格位置，不占用一天。每个任务列都能独立暂存项目。</small>
        <button
          className="button primary"
          disabled={!after}
          onClick={() =>
            save({
              layout: {
                ...layout,
                upcoming: layout.upcoming.map((r) => (r.id === row.id ? { ...r, after } : r)),
              },
              put: [],
              remove: [],
            })
          }
        >
          移动此行
        </button>
        <button
          className="column-action"
          onClick={() => {
            if (!row.cells.length || confirm('删除这行及其中的待排计划？'))
              save({
                layout: { ...layout, upcoming: layout.upcoming.filter((r) => r.id !== row.id) },
                put: [],
                remove: [],
              });
          }}
        >
          删除此行
        </button>
      </>
    );
  const items = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const column = draft.column;
  const end = start ? addDays(start, Math.max(0, items.length - 1)) : '';
  function place() {
    if (!start) return;
    try {
      const { block, patch } = build(
        book,
        { start, end, columns: [column] },
        name,
        colors[layout.projects.length % colors.length],
      );
      if (patch.put.length) throw Error('目标已有任务，请更换开始日期');
      const next = updateDraft({ ...book, layout: patch.layout! }, row.id, {
        column,
        title: '',
        items: [],
      });
      save({
        ...next,
        put: items.map((s, i) => ({
          ...newEntry(s, addDays(start, i), column),
          block: block.id,
          project: block.project,
        })),
      });
      go(start, column);
    } catch (err) {
      notify((err as Error).message);
    }
  }
  return (
    <>
      <label>
        项目名称
        <input autoFocus maxLength={100} value={name} onChange={(ev) => setName(ev.target.value)} />
      </label>
      <label>
        每日内容（选填，每行一项）
        <textarea
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="可直接粘贴一列进度"
        />
      </label>
      <button
        className="button secondary"
        disabled={!name.trim()}
        onClick={() => save(updateDraft(book, row.id, { column, title: name, items }))}
      >
        暂存计划
      </button>
      <hr />
      <label>
        开始日期
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <small>
        {items.length ? items.length + ' 项 · 至 ' + end : '仅创建空项目框，之后可拖动边角扩展。'}
      </small>
      <button className="button primary" disabled={!start || !name.trim()} onClick={place}>
        排入年表
      </button>
      <button
        className="link"
        onClick={() => save(updateDraft(book, row.id, { column, title: '', items: [] }))}
      >
        清除此占位
      </button>
    </>
  );
}

export function ArchivedBlocks({ book, save, notify }: Props) {
  const { entries, layout } = book;
  return (
    <>
      {layout.blocks
        .filter((b) => b.archivedOn)
        .map((b) => (
          <section key={b.id} className="archive-row">
            <details>
              <summary>
                项目框 ·{' '}
                {projectTitle(
                  layout,
                  layout.projects.find((p) => p.id === b.project)!,
                )}
              </summary>
              <small>
                {b.start} 至 {b.end}
              </small>
              {entries
                .filter((e) => e.block === b.id)
                .map((e) => (
                  <p key={e.id}>
                    {e.date} {e.title}
                  </p>
                ))}
            </details>
            <button
              className="column-action"
              onClick={() => {
                try {
                  const next = {
                    ...layout,
                    blocks: layout.blocks.map((k) =>
                      k === b ? { ...k, archivedOn: undefined } : k,
                    ),
                  };
                  validateBlocks(next);
                  if (
                    entries.some(
                      (e) =>
                        e.block !== b.id &&
                        contains(b, e) &&
                        !layout.blocks.some((o) => o.id === e.block && o.archivedOn),
                    )
                  )
                    throw Error('原位置已有内容，请先移开再恢复');
                  save({ layout: next, put: [], remove: [] });
                } catch (e) {
                  notify((e as Error).message);
                }
              }}
            >
              <ArchiveRestore />
              恢复项目
            </button>
          </section>
        ))}
    </>
  );
}
