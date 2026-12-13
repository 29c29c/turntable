import { useMemo, useState, useEffect } from 'react';
import {
  BookOpenCheck,
  CalendarDays,
  Check,
  CircleDashed,
  Layers,
  Minus,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  addDays,
  changeDate,
  newEntry,
  projectOf,
  columnLabel,
  isArchived,
  isWork,
  inWheel,
  type Book,
  type Layout,
  type Entry,
  type ReviewTable,
} from '../../server/planning';
import { colors, type Today } from '../api';
import type { Save } from './Tools';
import { mark, Palette } from './Marks';
import './reviews.css';

type Rounds = NonNullable<Entry['rounds']>;
type Actions = { save: Save; notify: (s: string) => void };
type PageProps = Actions & {
  targetTable: string;
  selectTable: (id: string) => void;
  openReview: (id: string) => void;
  book: Book;
  today: Today;
  navigate: (view: 'planner' | 'review' | 'today') => void;
};
const intervals = (rounds: Rounds) => rounds.map((r) => r.days).join(' / ');
function parseRounds(input: string, labels = ''): Rounds {
  const offsets = input
    .trim()
    .replace(/^[/\s]+/, '')
    .split(/[,，、\s/]+/)
    .map(Number);
  if (
    offsets.length > 30 ||
    !offsets.every(
      (d, i) => Number.isInteger(d) && d > 0 && d <= 3650 && (!i || d > offsets[i - 1]),
    )
  )
    return [];
  return offsets.map((days, i) => ({
    days,
    label: labels.split(/[,，、]/)[i]?.trim() || '复习 ' + (i + 1),
  }));
}
const defaults = ['3/7/14', '1/3/7', '1/3/7/14'].map((s) => ({ title: s, rounds: parseRounds(s) }));
function Choices({ layout, choose }: { layout: Layout; choose: (r: Rounds) => void }) {
  return (
    <div className="tool-wrap">
      {[...defaults, ...layout.templates].map((t, i) => (
        <button
          type="button"
          key={i}
          title={intervals(t.rounds) + ' 天'}
          onClick={() => choose(t.rounds)}
        >
          {t.title}
        </button>
      ))}
    </div>
  );
}
export function ReviewPanel({
  layout,
  selected,
  save,
  notify,
  selectTable,
  frameId,
}: Actions & {
  frameId?: string;
  selectTable: (id: string) => void;
  layout: Layout;
  selected: Entry[];
}) {
  const usable = selected.filter(
    (e) =>
      !e.source &&
      e.status !== 'skip' &&
      layout.columns.some((c) => c.id === e.column && c.type === 'task'),
  );
  const frame = layout.blocks.find((b) => b.id === frameId);
  const project = frame
    ? layout.projects.find((p) => p.id === frame.project)
    : usable.length
      ? projectOf(layout, usable[0])
      : undefined;
  const available = layout.tables.filter(
    (t) => t.kind === 'linked' && t.rounds && t.project === project?.id,
  );
  const [tableId, setId] = useState(available[0]?.id ?? ''),
    [title, setTitle] = useState('周期回顾');
  const [days, setDays] = useState('3/7/14'),
    [labels, setLabels] = useState(''),
    [name, setName] = useState('');
  const table = available.find((t) => t.id === tableId);
  const rounds = table?.rounds ?? parseRounds(days, labels);
  if (!project) return <p>请在任务列选中需要回顾的学习内容。</p>;
  if (usable.some((e) => projectOf(layout, e).id !== project.id))
    return <p>请一次选择同一项目的任务。</p>;
  const fresh = usable.filter((e) => !e.rounds);
  if (!fresh.length && (!frame || frame.table))
    return <p>选中的任务已有安排，可在「周期复习」中跟进。</p>;
  function apply() {
    const next: ReviewTable = table ?? {
      id: crypto.randomUUID(),
      kind: 'linked',
      project: project!.id,
      title: title.trim(),
      note: '',
      rounds,
    };
    if (!table && available.some((t) => t.title === next.title))
      return notify('此名称已使用，请选择已有表或更换表名');
    if (!table && name.trim() && layout.templates.some((t) => t.title === name.trim()))
      return notify('模板名称重复');
    selectTable(next.id);
    save({
      put: fresh.map((e) => ({ ...e, table: next.id, rounds, project: next.project })),
      remove: [],
      layout:
        table && !frameId
          ? undefined
          : {
              ...layout,
              blocks: layout.blocks.map((b) => (b.id === frameId ? { ...b, table: next.id } : b)),
              tables: table ? layout.tables : [...layout.tables, next],
              templates:
                !table && name.trim()
                  ? [...layout.templates, { title: name.trim(), rounds }]
                  : layout.templates,
            },
    });
  }
  return (
    <>
      <div className="summary-line">
        {project.title} · {fresh.length} 项
        {fresh.length < usable.length ? '（已排任务自动略过）' : ''}
      </div>
      <label>
        目标复习表
        <select value={tableId} onChange={(e) => setId(e.target.value)}>
          {available.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
          <option value="">＋ 新建复习表</option>
        </select>
      </label>
      {!table && (
        <>
          <label>
            表名
            <input maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <Choices
            layout={layout}
            choose={(r) => {
              setDays(intervals(r));
              setLabels(r.map((v) => v.label).join('，'));
            }}
          />
          <label>
            复习间隔（天）
            <input value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <label>
            每轮名称（可选）
            <input
              placeholder="回看，整理，重做"
              value={labels}
              onChange={(e) => setLabels(e.target.value)}
            />
          </label>
          <label>
            另存为模板（可选）
            <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </>
      )}
      {rounds.length ? (
        <div className="preview-list">
          {rounds.map((r) => (
            <div key={r.days}>
              <time>+{r.days} 天</time>
              {r.label}　{addDays(fresh[0]?.finished ?? fresh[0]?.date ?? frame!.start, r.days)}
            </div>
          ))}
        </div>
      ) : (
        <p>请按递增顺序输入天数，如 1/3/7。</p>
      )}
      {frame && <small>以后在框内新增的任务也会自动关联这张复习表。</small>}
      <small>按实际完成日生成，后续各轮只在周期复习和当日清单中展开。</small>
      <button
        className="button primary apply"
        disabled={!rounds.length || (!table && !title.trim())}
        onClick={apply}
      >
        安排 {rounds.length} 轮复习
      </button>
    </>
  );
}

function TemplateEditor({ layout, save, notify }: Actions & { layout: Layout }) {
  const [name, setName] = useState(''),
    [input, setInput] = useState('1/3/7/14');
  const rounds = parseRounds(input);
  return (
    <section className="review-editor">
      <h2>复习模板</h2>
      <p>从首次完成日算起，每个数字代表一次回顾。</p>
      {layout.templates.map((t) => (
        <div className="rv-actions" key={t.title}>
          <strong>{t.title}</strong>
          {intervals(t.rounds)} 天
          <button
            title="删除模板"
            onClick={() => {
              if (confirm('删除模板？已安排的复习不会改变。'))
                save({
                  layout: { ...layout, templates: layout.templates.filter((v) => v !== t) },
                  put: [],
                  remove: [],
                });
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      <form
        className="rv-actions"
        onSubmit={(e) => {
          e.preventDefault();
          if (layout.templates.some((t) => t.title === name.trim())) return notify('模板名称重复');
          save({
            layout: { ...layout, templates: [...layout.templates, { title: name.trim(), rounds }] },
            put: [],
            remove: [],
          });
          setName('');
        }}
      >
        <label>
          模板名称
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如 长期巩固"
          />
        </label>
        <label>
          间隔天数
          <input value={input} onChange={(e) => setInput(e.target.value)} />
        </label>
        <button className="button primary" disabled={!rounds.length || !name.trim()}>
          保存模板
        </button>
      </form>
      {!rounds.length && <p>间隔须为递增的正整数，例如 3/7/14。</p>}
    </section>
  );
}

export function Reviews({
  book,
  save,
  notify,
  today,
  navigate,
  targetTable,
  selectTable,
}: PageProps) {
  const { layout, entries } = book;
  // Pre-existing schedules without a table remain accessible under their original project.
  const { projects, tables, roots, children } = useMemo(() => {
    const projects = new Map(layout.projects.map((p) => [p.id, p]));
    for (const t of layout.tables) {
      if (projects.has(t.project)) continue;
      const c = layout.columns.find((c) => 'default-' + c.id === t.project);
      if (c)
        projects.set(t.project, {
          id: t.project,
          title: columnLabel(c),
          category: '',
          color: '#b7d2ad',
          wheel: true,
        });
    }
    const tables = [...layout.tables],
      roots = new Map<string, Entry[]>(),
      children = new Map<string, Entry[]>();
    for (const e of entries) {
      if (e.source) {
        if (!children.has(e.source)) children.set(e.source, []);
        children.get(e.source)!.push(e);
        continue;
      }
      if (!e.table && !e.rounds) continue;
      const p = projectOf(layout, e);
      projects.set(p.id, p);
      const id = e.table ?? 'legacy-' + p.id;
      if (!roots.has(id)) {
        roots.set(id, []);
        if (!e.table && !tables.some((t) => t.id === id))
          tables.push({ id, project: p.id, kind: 'linked', title: '原有复习', note: '' });
      }
      roots.get(id)!.push(e);
    }
    return { projects: [...projects.values()], tables, roots, children };
  }, [book]);
  const [pid, select] = useState(tables.find((t) => t.id === targetTable)?.project ?? ''),
    tid = targetTable,
    tab = selectTable,
    [mode, setMode] = useState<'project' | 'table' | 'templates'>();
  const project =
    projects.find((p) => p.id === pid) ??
    projects.find((p) => tables.some((t) => t.project === p.id)) ??
    projects[0];
  const tabs = tables.filter((t) => t.project === project?.id),
    current = tabs.find((t) => t.id === tid) ?? tabs[0];
  const [days, setDays] = useState('');
  const view = mode ?? (!project ? 'project' : !current ? 'table' : undefined);
  return (
    <div className="reviews">
      <aside>
        <div className="rv-actions">
          <strong>项目</strong>
          <button title="新建项目" onClick={() => setMode('project')}>
            <Plus />
          </button>
        </div>
        {projects.map((p) => (
          <button
            key={p.id}
            aria-pressed={p === project && view !== 'templates'}
            onClick={() => {
              select(p.id);
              tab(tables.find((t) => t.project === p.id)?.id ?? '');
              setMode(undefined);
            }}
          >
            <i style={{ background: p.color }} />
            {p.title}
            <small>{tables.filter((t) => t.project === p.id).length}</small>
          </button>
        ))}
        <button
          className="templates"
          aria-pressed={view === 'templates'}
          onClick={() => setMode('templates')}
        >
          <Layers />
          复习模板
        </button>
      </aside>
      <main>
        <header className="rv-actions">
          <h1>{view === 'templates' ? '周期复习' : (project?.title ?? '周期复习')}</h1>
          {project && (
            <button
              className="rv-add"
              onClick={() => {
                setMode('table');
                setDays('');
              }}
            >
              <Plus />
              新建表
            </button>
          )}
        </header>
        {tabs.length > 0 && (
          <div className="rv-tabs">
            {tabs.map((t) => (
              <button
                key={t.id}
                aria-pressed={!view && current === t}
                onClick={() => {
                  tab(t.id);
                  setMode(undefined);
                }}
              >
                {t.kind === 'linked' ? <BookOpenCheck /> : <CalendarDays />}
                {t.title}
              </button>
            ))}
          </div>
        )}
        {view === 'templates' ? (
          <TemplateEditor {...{ layout, save, notify }} />
        ) : view === 'project' ? (
          <section key="create-project" className="review-editor">
            <h2>新建项目</h2>
            <p>在这里建立作业表，或在年表选中任务，点击「安排复习」生成回顾表。</p>
            <form
              className="rv-actions"
              onSubmit={(e) => {
                e.preventDefault();
                const title = String(new FormData(e.currentTarget).get('name')).trim();
                if (!title) return;
                const id = crypto.randomUUID();
                save({
                  layout: {
                    ...layout,
                    projects: [
                      ...layout.projects,
                      {
                        id,
                        title,
                        color: colors[projects.length % colors.length],
                        wheel: true,
                        category: '学习',
                      },
                    ],
                  },
                  put: [],
                  remove: [],
                });
                select(id);
                setMode('table');
                setDays('');
              }}
            >
              <label>
                项目名称
                <input name="name" maxLength={100} placeholder="如 408" required />
              </label>
              <button className="button primary">创建项目</button>
            </form>
          </section>
        ) : view === 'table' ? (
          <section key="create-table" className="review-editor">
            <h2>新建独立表</h2>
            <p>可以先记下作业。确定日期后，年表最右侧会自动显示这一列。</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const title = String(new FormData(e.currentTarget).get('name')).trim();
                if (!title || !project) return;
                if (tabs.some((t) => t.title === title)) return notify('请使用不同的表名');
                const t: ReviewTable = {
                  id: crypto.randomUUID(),
                  title,
                  project: project.id,
                  kind: 'standalone',
                  note: '',
                  rounds: days.trim() ? parseRounds(days) : undefined,
                };
                save({ layout: { ...layout, tables: [...layout.tables, t] }, put: [], remove: [] });
                tab(t.id);
                setMode(undefined);
              }}
            >
              <div className="rv-actions">
                <label>
                  表名
                  <input name="name" placeholder="如 课后作业" required maxLength={100} />
                </label>
                <label>
                  复习间隔（选填）
                  <input
                    value={days}
                    placeholder="留空仅记录单次任务"
                    onChange={(e) => setDays(e.target.value)}
                  />
                </label>
              </div>
              <Choices layout={layout} choose={(r) => setDays(intervals(r))} />
              <div className="rv-actions">
                <button
                  className="button primary"
                  disabled={!project || (!!days.trim() && !parseRounds(days).length)}
                >
                  创建表
                </button>
                <button type="button" onClick={() => navigate('planner')}>
                  从年表安排复习 →
                </button>
              </div>
            </form>
          </section>
        ) : (
          current && (
            <ReviewGrid
              key={current.id}
              {...{
                book,
                today,
                save,
                notify,
                childrenById: children,
                table: current,
                rows: roots.get(current.id) ?? [],
              }}
            />
          )
        )}
      </main>
    </div>
  );
}

function ReviewGrid({
  book,
  today,
  save,
  table,
  rows,
  childrenById,
}: Pick<PageProps, 'book' | 'today' | 'save'> & {
  table: ReviewTable;
  rows: Entry[];
  childrenById: Map<string, Entry[]>;
}) {
  const { layout } = book;
  const standalone = table.kind === 'standalone';
  const days = [
    ...new Set(
      rows
        .flatMap((e) => e.rounds ?? [])
        .concat(table.rounds ?? [])
        .map((r) => r.days),
    ),
  ].sort((a, b) => a - b);
  const [draft, setDraft] = useState(table.note);
  useEffect(() => setDraft(table.note), [table.note]);
  const [text, setText] = useState(''),
    [date, setDate] = useState('');
  const update = (e: Entry) => save({ put: [e], remove: [] });
  function cell(e: Entry) {
    const title = { done: '已完成', todo: '待办', skip: '跳过' }[e.status];
    return (
      <td key={e.id} className={e.status + (e.date === today.date ? ' due' : '')}>
        <div className="rv-cell">
          <button
            title={title + ' · 切换完成'}
            aria-label={e.title + ' ' + title}
            disabled={!e.date || isArchived(layout, e)}
            onClick={() => mark(book, [e], e.status === 'done' ? 'clear' : 'done', save)}
          >
            {e.status === 'done' ? <Check /> : e.status === 'skip' ? <Minus /> : <CircleDashed />}
          </button>
          {e.status === 'todo' && !e.locked && (standalone || e.source) ? (
            <input
              type="date"
              aria-label={e.title + ' 日期'}
              value={e.date}
              onChange={(ev) => {
                const d = ev.target.value;
                if (d || !e.source) update(changeDate(e, d));
              }}
            />
          ) : (
            <time>{e.date}</time>
          )}
        </div>
      </td>
    );
  }
  const all = rows.flatMap((e) => [e, ...(childrenById.get(e.id) ?? [])]);
  const planned = rows.reduce((n, e) => n + 1 + (e.rounds?.length ?? 0), 0);
  return (
    <>
      <div className="rv-summary">
        <span>
          {standalone
            ? '独立任务 · 定日后映射到年表末尾'
            : '年表联动 · 浅色日期为预计，完成后按实际日期安排'}
        </span>
        <strong>
          已完成 {all.filter((e) => e.status === 'done').length} / {planned}
        </strong>
      </div>
      {standalone && (
        <form
          className="rv-actions rv-new"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!text.trim()) return;
            update({
              ...newEntry(text.trim(), date, table.id),
              project: table.project,
              table: table.id,
              rounds: table.rounds,
            });
            setText('');
            setDate('');
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            required
            maxLength={3900}
            aria-label="新条目"
            placeholder="写下作业或任务"
          />
          <input
            type="date"
            aria-label="安排日期（可空）"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <button className="button primary">
            <Plus />
            添加条目
          </button>
        </form>
      )}
      <div className="rv-scroll">
        <table aria-label={table.title}>
          <thead>
            <tr>
              <th>条目</th>
              <th>{standalone ? '安排日期' : '首次学习'}</th>
              {days.map((d) => (
                <th key={d}>
                  {table.rounds?.find((r) => r.days === d)?.label ?? '回顾'} · +{d} 天
                </th>
              ))}
              <th>进度</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const children = childrenById.get(e.id) ?? [],
                done = [e, ...children].filter((r) => r.status === 'done').length;
              return (
                <tr key={e.id}>
                  <td>
                    <div className="rv-cell">
                      <input
                        aria-label="条目名称"
                        readOnly={isArchived(layout, e)}
                        title={isArchived(layout, e) ? '年表原任务已归档' : undefined}
                        key={e.title}
                        defaultValue={e.title}
                        onBlur={(ev) => {
                          const title = ev.target.value.trim();
                          if (!title) {
                            ev.target.value = e.title;
                            return;
                          }
                          if (title !== e.title) update({ ...e, title });
                        }}
                      />
                      {standalone && (
                        <button
                          title="删除条目"
                          onClick={() => {
                            if (confirm('删除条目及其复习安排？'))
                              save({ put: [], remove: [e.id, ...children.map((c) => c.id)] });
                          }}
                        >
                          <Trash2 />
                        </button>
                      )}
                    </div>
                  </td>
                  {cell(e)}
                  {days.map((d) => {
                    const round = e.rounds?.find((r) => r.days === d);
                    const child = children.find(
                      (r) =>
                        r.roundDay === d ||
                        (!r.roundDay && r.original === addDays(e.finished ?? e.date, d)),
                    );
                    return child ? (
                      cell(child)
                    ) : (
                      <td key={d} className="tentative">
                        {round && e.date && e.status === 'todo' ? addDays(e.date, d) : '—'}
                      </td>
                    );
                  })}
                  <td>
                    {done} / {1 + (e.rounds?.length ?? 0)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p>还没有条目，日期可以稍后再填。</p>}
      </div>
      <label className="rv-notes">
        本表备注{draft !== table.note && <small>离开输入框自动保存</small>}
        <textarea
          aria-label="本表备注"
          rows={6}
          placeholder="记下需要回看的题号、易错点或其他事项…"
          maxLength={50000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft === table.note) return;
            const next = { ...table, note: draft };
            const legacy = !layout.tables.some((t) => t.id === table.id);
            save({
              layout: {
                ...layout,
                tables: legacy
                  ? [...layout.tables, next]
                  : layout.tables.map((t) => (t.id === table.id ? next : t)),
              },
              put: [],
              remove: [],
            });
          }}
        />
      </label>
    </>
  );
}

export function TodayList({ book, today, navigate, save, openReview }: PageProps) {
  const items = book.entries.filter((e) => e.date === today.date && isWork(book.layout, e));
  const old = today.items.filter((i) => !i.planId);
  const done =
    items.filter((e) => e.status === 'done').length +
    old.filter((i) => i.status === 'COMPLETED').length;
  return (
    <main className="checklist">
      <header className="rv-actions">
        <h1>今日清单</h1>
        <span>
          {today.date}　已完成 {done} / {items.length + old.length}
        </span>
        <button className="button primary" onClick={() => navigate('today')}>
          去转盘
        </button>
      </header>
      {!items.length && !old.length && <p>今天还没有安排。</p>}
      {items.map((e) => (
        <div className={'check-row ' + e.status} key={e.id}>
          <button
            onClick={() =>
              e.source || e.table === e.column ? openReview(e.table ?? '') : navigate('planner')
            }
          >
            <small>
              {projectOf(book.layout, e).title} ·{' '}
              {e.source ? '复习' : e.table === e.column ? '独立任务' : '年表'}
              {!inWheel(book.layout, e) && ' · 不参与转盘'}
            </small>
            {e.title}
          </button>
          <Palette items={[e]} apply={(color) => mark(book, [e], color, save)} />
        </div>
      ))}
      {old.map((i) => (
        <div className="check-row" key={i.id}>
          <button onClick={() => navigate('today')}>
            <small>长期任务库</small>
            {i.title}
          </button>
          {i.status === 'COMPLETED' ? '已完成' : '转盘任务'}
        </div>
      ))}
    </main>
  );
}
