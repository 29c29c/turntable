import { useMemo, useState, useEffect } from 'react';
import {
  Archive,
  ArchiveRestore,
  BookOpenCheck,
  CalendarDays,
  Check,
  CircleDashed,
  Layers,
  Minus,
  Play,
  Pencil,
  Clock3,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  addDays,
  changeDate,
  newEntry,
  projectOf,
  projectTitle,
  columnLabel,
  isArchived,
  reviewTableId,
  roundDayOf,
  reviewArchived,
  isWork,
  inWheel,
  type Book,
  type Layout,
  type Entry,
  type ReviewTable,
} from '../../server/planning';
import { colors, type Item, type TimerTarget, type Today } from '../api';
import type { Save } from './Tools';
import { mark, Palette } from './Marks';
import { removeReviews, setReviewArchive } from './changes';
import type { useBook } from './useBook';
import { reshape } from '../../server/blocks';
import { ProjectFields, ReviewTree } from './ReviewProjects';
import { ReviewTableEditor } from './ReviewTableEditor';
import { firstLabel, reviewColumns } from './reviewColumns';
import './reviews.css';

type Rounds = NonNullable<Entry['rounds']>;
type Actions = { save: Save; notify: (s: string) => void };
type PageProps = {
  save: ReturnType<typeof useBook>['save'];
  notify: Actions['notify'];
  targetTable: string;
  targetDate?: string;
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
  book,
  selected,
  save,
  notify,
  selectTable,
  frameId,
}: Actions & {
  frameId?: string;
  book: Book;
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
  const [newId] = useState(() => crypto.randomUUID());
  const [leaf, setLeaf] = useState(usable[0]?.title.slice(0, 100) ?? '');
  const unframed =
    !frame && usable.length > 0 && usable.every((e) => !e.block && !e.table && !e.rounds);
  const firstColumn = layout.columns.find((c) => c.id === usable[0]?.column);
  const project = unframed
    ? { id: newId, title: leaf, color: '#537fc3', wheel: true, category: '学习' }
    : frame
      ? layout.projects.find((p) => p.id === frame.project)
      : usable.length
        ? projectOf(layout, usable[0])
        : undefined;
  const available = layout.tables.filter(
    (t) => !t.archivedOn && t.kind === 'linked' && t.rounds && t.project === project?.id,
  );
  const [tableId, setId] = useState(available[0]?.id ?? ''),
    [title, setTitle] = useState('周期回顾');
  const [days, setDays] = useState('3/7/14'),
    [labels, setLabels] = useState(''),
    [name, setName] = useState('');
  const table = available.find((t) => t.id === tableId);
  const rounds = table?.rounds ?? parseRounds(days, labels);
  if (!project) return <p>请在任务列选中需要回顾的学习内容。</p>;
  if (unframed && usable.some((e) => e.column !== usable[0].column))
    return <p>请先把跨列选区框成项目，再安排复习。</p>;
  if (!unframed && usable.some((e) => projectOf(layout, e).id !== project.id))
    return <p>请一次选择同一项目的任务。</p>;
  if (
    (frame?.table && layout.tables.some((t) => t.id === frame.table && t.archivedOn)) ||
    (usable.length && usable.every((e) => reviewArchived(layout, e)))
  )
    return <p>该复习表已归档。需要继续时，可在「周期复习」的「已归档」中恢复。</p>;
  const fresh = usable.filter((e) => !e.rounds && !e.table);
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
    let base = layout,
      targets = fresh;
    if (unframed) {
      const dates = usable.map((e) => e.date).sort();
      const block = {
        id: crypto.randomUUID(),
        start: dates[0],
        end: dates.at(-1)!,
        columns: [usable[0].column],
        project: newId,
      };
      try {
        const patch = reshape(
          { ...book, layout: { ...layout, projects: [...layout.projects, project!] } },
          block,
        );
        if (patch.put.length !== fresh.length)
          return notify('区间内还有其他任务，请先框成项目，再选择要复习的任务');
        base = patch.layout!;
        targets = patch.put;
      } catch (err) {
        return notify((err as Error).message);
      }
    }
    selectTable(next.id);
    save({
      put: targets.map((e) => ({ ...e, table: next.id, rounds, project: next.project })),
      remove: [],
      layout:
        table && !frameId
          ? undefined
          : {
              ...base,
              blocks: base.blocks.map((b) => (b.id === frameId ? { ...b, table: next.id } : b)),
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
        {unframed
          ? columnLabel(firstColumn!)
          : projectTitle(layout, layout.projects.find((p) => p.id === project.id) ?? project)}{' '}
        · {fresh.length} 项{fresh.length < usable.length ? '（已排任务自动略过）' : ''}
      </div>
      {unframed && (
        <label>
          项目名称
          <input maxLength={100} value={leaf} onChange={(e) => setLeaf(e.target.value)} />
          <small>所选任务尚未框成项目，确认后会同时创建项目框。</small>
        </label>
      )}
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
        disabled={!rounds.length || (unframed && !leaf.trim()) || (!table && !title.trim())}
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
  targetDate,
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
      if (e.retired) continue;
      if (e.source) {
        if (!children.has(e.source)) children.set(e.source, []);
        children.get(e.source)!.push(e);
        continue;
      }
      if (!e.table && !e.rounds) continue;
      const p = projectOf(layout, e);
      if (!projects.has(p.id)) projects.set(p.id, p);
      const id = reviewTableId(layout, e)!;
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
    [mode, setMode] = useState<'project' | 'table' | 'templates' | 'edit' | 'columns'>();
  const frames = layout.blocks.filter(
    (b) =>
      !b.archivedOn &&
      b.columns.some((id) => layout.columns.some((c) => c.id === id && !c.archivedOn)),
  );
  const [source, setSource] = useState<'annual' | 'new'>(frames.length ? 'annual' : 'new');
  const [frameId, setFrameId] = useState('');
  const frame = frames.find((b) => b.id === frameId) ?? frames.find((b) => !b.table) ?? frames[0];
  const [focus, setFocus] = useState(targetDate);
  const [highlight, setHighlight] = useState<string>();
  function open(id: string, table: string) {
    select(id);
    tab(table);
    setMode(undefined);
  }
  const archived = tables.filter((t) => t.archivedOn);
  const browsingArchive = archived.some((t) => t.id === tid);
  const visibleTables = browsingArchive ? archived : tables.filter((t) => !t.archivedOn);
  const project =
    projects.find(
      (p) => p.id === pid && (mode === 'table' || visibleTables.some((t) => t.project === p.id)),
    ) ?? projects.find((p) => visibleTables.some((t) => t.project === p.id));
  const tabs = visibleTables.filter((t) => t.project === project?.id),
    current = tabs.find((t) => t.id === tid) ?? tabs[0];
  const [days, setDays] = useState('');
  function archive(all: boolean) {
    if (!current || !project) return;
    const targets = all ? tabs : [current];
    const name = all
      ? '「' + project.title + '」下的 ' + tabs.length + ' 张表'
      : '「' + current.title + '」';
    const prompt = browsingArchive
      ? '恢复' + name + '？未完成的任务将按原日期重新显示。'
      : '归档' +
        name +
        '？未完成的复习和独立任务也将停止提醒，相关计时会停止。年表原任务、备注和历史记录保留。';
    if (!confirm(prompt)) return;
    save((latest) => setReviewArchive(latest, targets, browsingArchive ? undefined : today.date));
    tab(browsingArchive ? current.id : '');
    setHighlight(undefined);
    setFocus(undefined);
  }
  function discard(all: boolean) {
    if (!current || !project) return;
    const targets = all ? tabs : [current];
    const patch = removeReviews(book, targets);
    const name = all
      ? '「' + project.title + '」下的 ' + tabs.length + ' 张表'
      : '「' + current.title + '」';
    if (
      !confirm(
        '从周期复习移除' +
          name +
          '？表内备注、独立作业和复习记录将一并删除（共 ' +
          patch.remove.length +
          ' 条）。年表项目框、原任务及计时历史保留。',
      )
    )
      return;
    save(patch);
    tab('');
    setMode(undefined);
  }
  const view = mode ?? (!project ? 'project' : !current ? 'table' : undefined);
  const creating = view === 'project' && source === 'new';
  const editing = view === 'edit';
  const day = focus || today.date;
  const scheduled = browsingArchive
    ? []
    : tabs.flatMap((t) =>
        (roots.get(t.id) ?? []).flatMap((root) =>
          [root, ...(children.get(root.id) ?? [])]
            .filter((e) => e.date === day)
            .map((e) => ({ t, e, root })),
        ),
      );
  useEffect(() => {
    const table = document.querySelector('.reviews .rv-scroll');
    if (!table) return;
    const due = highlight
      ? document.getElementById('review-' + highlight)
      : table.querySelector('td.due');
    if (!due || !table.contains(due)) return;
    const rect = due.getBoundingClientRect();
    const view = table.getBoundingClientRect();
    table.scrollTop += rect.top - view.top - 55;
    if (rect.right > view.right) table.scrollLeft += rect.right - view.right;
    if (rect.left < view.left) table.scrollLeft = 0;
  }, [current?.id, day, highlight, view]);
  const ordered = scheduled.sort((a, b) => Number(!!a.e.source) - Number(!!b.e.source));

  return (
    <div className="reviews">
      <aside>
        <div className="rv-actions">
          <button
            className="rv-create"
            onClick={() => {
              tab('');
              setMode('project');
              setDays('');
              setSource(frames.length ? 'annual' : 'new');
              setFrameId('');
            }}
          >
            <Plus size={17} /> 添加项目
          </button>
        </div>
        {archived.length > 0 && (
          <button
            className="rv-archive"
            aria-pressed={browsingArchive}
            onClick={() => {
              const first = browsingArchive ? tables.find((t) => !t.archivedOn) : archived[0];
              open(first?.project ?? '', first?.id ?? '');
              setFocus(undefined);
            }}
          >
            <Archive size={17} />
            {browsingArchive ? '返回进行中' : '已归档'}
            {!browsingArchive && <small aria-hidden="true">{archived.length}</small>}
          </button>
        )}
        <ReviewTree
          layout={layout}
          projects={projects}
          tables={visibleTables}
          selected={view === 'project' || view === 'templates' ? undefined : project?.id}
          open={(id, t) => {
            setFocus(undefined);
            open(id, t);
          }}
        />
        <button
          className="templates"
          aria-pressed={view === 'templates'}
          onClick={() => {
            tab('');
            setMode('templates');
          }}
        >
          <Layers />
          复习模板
        </button>
      </aside>
      <main>
        <header className="rv-actions">
          <h1>
            {view === 'project'
              ? '添加复习项目'
              : view === 'templates' || !project
                ? '周期复习'
                : projectTitle(layout, project)}
          </h1>
          {current &&
            project &&
            !view &&
            !browsingArchive &&
            layout.projects.includes(project) &&
            !layout.blocks.some((b) => b.project === project.id) && (
              <button onClick={() => setMode('edit')}>编辑项目</button>
            )}
          {current && !view && !browsingArchive && (
            <button onClick={() => setMode('columns')}>
              <Pencil size={15} />
              编辑此表
            </button>
          )}
          {current && !view && (
            <>
              <button onClick={() => archive(false)}>
                {browsingArchive ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                {browsingArchive ? '恢复此表' : '归档此表'}
              </button>
              {tabs.length > 1 && (
                <button onClick={() => archive(true)}>
                  {browsingArchive ? '恢复项目' : '归档项目'}
                </button>
              )}
            </>
          )}
          {current && !view && !browsingArchive && (
            <>
              <button className="danger" onClick={() => discard(false)}>
                <Trash2 size={15} />
                删除此表
              </button>
              <button className="danger" onClick={() => discard(true)}>
                移出周期复习
              </button>
            </>
          )}
          {project && !browsingArchive && view !== 'columns' && view !== 'project' && !editing && (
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
        {tabs.length > 0 && view !== 'project' && !editing && (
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
        {view === 'columns' && current && !browsingArchive ? (
          <ReviewTableEditor
            key={current.id}
            book={book}
            table={current}
            rows={roots.get(current.id) ?? []}
            save={save}
            close={() => setMode(undefined)}
          />
        ) : view === 'templates' ? (
          <TemplateEditor {...{ layout, save, notify }} />
        ) : view === 'project' || view === 'table' || editing ? (
          <section key={view + (project?.id ?? '')} className="review-editor">
            {view === 'project' ? (
              <div className="rv-actions rv-switch">
                <button aria-pressed={source === 'annual'} onClick={() => setSource('annual')}>
                  从年表添加
                </button>
                <button aria-pressed={source === 'new'} onClick={() => setSource('new')}>
                  新建复习项目
                </button>
              </div>
            ) : (
              <h2>{editing ? '编辑项目' : '新建独立表'}</h2>
            )}
            {view === 'project' && source === 'annual' ? (
              <div className="rv-link">
                {frame ? (
                  <>
                    <p>选择年表里的项目框。原任务留在年表，后续复习在这里展开。</p>
                    <label>
                      年表项目
                      <select value={frame.id} onChange={(ev) => setFrameId(ev.target.value)}>
                        {frames.map((b) => (
                          <option key={b.id} value={b.id}>
                            {projectTitle(
                              layout,
                              layout.projects.find((p) => p.id === b.project)!,
                            )}{' '}
                            · {b.start} 至 {b.end}
                            {b.table ? '（已添加）' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {frame.table ? (
                      <button
                        className="button primary"
                        onClick={() => open(frame.project, frame.table!)}
                      >
                        查看周期复习
                      </button>
                    ) : (
                      <ReviewPanel
                        key={frame.id}
                        frameId={frame.id}
                        book={book}
                        layout={layout}
                        selected={entries.filter((e) => e.block === frame.id)}
                        notify={notify}
                        selectTable={tab}
                        save={(patch) => {
                          save(patch);
                          select(frame.project);
                          setMode(undefined);
                          setFocus(undefined);
                        }}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <p>年表里还没有项目框。先在年表选中一段日期，点击「框成项目」。</p>
                    <button className="button primary" onClick={() => navigate('planner')}>
                      前往个人年表
                    </button>
                  </>
                )}
              </div>
            ) : (
              <form
                key={view}
                onSubmit={(ev) => {
                  ev.preventDefault();
                  const form = new FormData(ev.currentTarget);
                  const value = (key: string) => String(form.get(key) ?? '').trim();
                  const id = creating ? crypto.randomUUID() : project?.id;
                  if (!id) return;
                  let next = layout.projects;
                  if (creating || editing) {
                    const fields = {
                      subject: value('subject'),
                      taskType: value('taskType'),
                      title: value('project'),
                      typeColumn: undefined,
                    };
                    if (!fields.subject || !fields.taskType || !fields.title)
                      return notify('请填写科目、任务类型和项目名称');
                    if (editing) {
                      save({
                        layout: {
                          ...layout,
                          projects: next.map((p) => (p.id === id ? { ...p, ...fields } : p)),
                        },
                        put: [],
                        remove: [],
                      });
                      setMode(undefined);
                      return;
                    }
                    next = [
                      ...next,
                      {
                        id,
                        ...fields,
                        color: colors[projects.length % colors.length],
                        wheel: true,
                        category: '学习',
                      },
                    ];
                  }
                  const title = value('name');
                  if (!title) return notify('请填写表名');
                  if (!creating && tabs.some((t) => t.title === title))
                    return notify('请使用不同的表名');
                  const t: ReviewTable = {
                    id: crypto.randomUUID(),
                    title,
                    project: id,
                    kind: 'standalone',
                    note: '',
                    rounds: days.trim() ? parseRounds(days) : undefined,
                  };
                  save({
                    layout: { ...layout, projects: next, tables: [...layout.tables, t] },
                    put: [],
                    remove: [],
                  });
                  setFocus(undefined);
                  open(id, t.id);
                }}
              >
                <p>
                  定好日期后，年表会在对应任务类型右侧用虚线显示项目名。点击即可回到当天的复习安排。
                </p>
                {(creating || editing) && (
                  <ProjectFields layout={layout} editing={editing ? project : undefined} />
                )}
                {!editing && (
                  <>
                    <div className="rv-actions">
                      <label>
                        表名
                        <input
                          name="name"
                          placeholder="如 课后作业"
                          defaultValue={creating ? '课后作业' : ''}
                          required
                          maxLength={100}
                        />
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
                  </>
                )}
                <div className="rv-actions">
                  <button
                    className="button primary"
                    disabled={!editing && !!days.trim() && !parseRounds(days).length}
                  >
                    {creating ? '创建项目' : editing ? '保存项目' : '创建表'}
                  </button>
                  {current && (
                    <button type="button" onClick={() => setMode(undefined)}>
                      取消
                    </button>
                  )}
                </div>
              </form>
            )}
          </section>
        ) : (
          current && (
            <>
              {!browsingArchive && (
                <section className="rv-day" aria-label="当日安排">
                  <div className="rv-actions">
                    <input
                      type="date"
                      aria-label="查看日期"
                      value={day}
                      onChange={(ev) => {
                        setHighlight(undefined);
                        setFocus(ev.target.value);
                      }}
                    />
                    <button
                      onClick={() => {
                        setHighlight(undefined);
                        setFocus(undefined);
                      }}
                    >
                      今天
                    </button>
                    {ordered.length === 0 && <span>当天没有安排</span>}
                    {ordered.map(({ t, e, root }) => (
                      <button
                        key={e.id}
                        title={t.title}
                        className={'rv-due ' + e.status}
                        onClick={() => {
                          tab(t.id);
                          setHighlight(root.id);
                        }}
                      >
                        <small>{e.source ? '复习' : t.kind === 'linked' ? '新学' : '任务'}</small>
                        {root.title}
                        {e.status === 'done' && <Check size={14} />}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <ReviewGrid
                key={current.id}
                {...{
                  book,
                  save,
                  notify,
                  childrenById: children,
                  day,
                  table: current,
                  rows: roots.get(current.id) ?? [],
                }}
              />
            </>
          )
        )}
      </main>
    </div>
  );
}

function ReviewGrid({
  book,
  save,
  table,
  rows,
  childrenById,
  day,
}: Pick<PageProps, 'book' | 'save'> & {
  table: ReviewTable;
  rows: Entry[];
  day: string;
  childrenById: Map<string, Entry[]>;
}) {
  const { layout } = book;
  const archived = !!table.archivedOn;
  const standalone = table.kind === 'standalone';
  const columns = reviewColumns(table, rows);
  const rowIds = new Set(rows.map((e) => e.id));
  const history = book.entries.filter((e) => e.retired && e.source && rowIds.has(e.source));
  const [draft, setDraft] = useState(table.note);
  useEffect(() => setDraft(table.note), [table.note]);
  const [text, setText] = useState(''),
    [date, setDate] = useState('');
  const update = (e: Entry) => save({ put: [e], remove: [] });
  function cell(e: Entry) {
    const title = { done: '已完成', todo: '待办', skip: '搁置' }[e.status];
    return (
      <td key={e.id} className={e.status + (!archived && e.date === day ? ' due' : '')}>
        <div className="rv-cell">
          <button
            title={title + ' · 切换完成'}
            aria-label={e.title + ' ' + title}
            disabled={archived || !e.date || isArchived(layout, e)}
            onClick={() => mark(book, [e], e.status === 'done' ? 'clear' : 'done', save)}
          >
            {e.status === 'done' ? <Check /> : e.status === 'skip' ? <Minus /> : <CircleDashed />}
          </button>
          {!archived && e.status === 'todo' && !e.locked && (standalone || e.source) ? (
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
          {archived
            ? table.archivedOn + ' 已归档 · 已停止提醒'
            : standalone
              ? '独立任务 · 年表仅显示已定日的项目名'
              : '年表联动 · 浅色日期为预计，完成后按实际日期安排'}
        </span>
        <strong>
          已完成 {all.filter((e) => e.status === 'done').length} / {planned}
        </strong>
      </div>
      {!archived && standalone && (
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
              <th>{firstLabel(table)}</th>
              {columns.map(({ days: d, label }) => (
                <th key={d}>
                  {label} · +{d} 天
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
                <tr key={e.id} id={'review-' + e.id}>
                  <td>
                    <div className="rv-cell">
                      <input
                        aria-label="条目名称"
                        readOnly={archived || isArchived(layout, e)}
                        title={
                          archived
                            ? '复习表已归档'
                            : isArchived(layout, e)
                              ? '年表原任务已归档'
                              : undefined
                        }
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
                      {!archived && !standalone && (
                        <button
                          title="取消此项复习"
                          onClick={() => {
                            if (confirm('取消此项的复习安排并移除各轮记录？年表原任务保留。'))
                              save(removeReviews(book, [], undefined, [e]));
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                      {!archived && standalone && (
                        <button
                          title="删除条目"
                          onClick={() => {
                            if (confirm('删除条目及其复习安排？'))
                              save({
                                put: [],
                                remove: [
                                  e.id,
                                  ...book.entries.filter((r) => r.source === e.id).map((c) => c.id),
                                ],
                              });
                          }}
                        >
                          <Trash2 />
                        </button>
                      )}
                    </div>
                  </td>
                  {cell(e)}
                  {columns.map(({ days: d }) => {
                    const round = e.rounds?.find((r) => r.days === d);
                    const child = children.find((r) => roundDayOf(e, r) === d);
                    return child ? (
                      cell(child)
                    ) : (
                      <td key={d} className="tentative">
                        {!archived && round && e.date && e.status === 'todo'
                          ? addDays(e.date, d)
                          : '—'}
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
      {history.length > 0 && (
        <details className="rv-history">
          <summary>已删除列的记录（{history.length}）</summary>
          {history.map((e) => (
            <p key={e.id}>
              {e.finished ?? e.date}　{e.status === 'done' ? '已完成' : '搁置'}　{e.title}
            </p>
          ))}
        </details>
      )}
      <label className="rv-notes">
        本表备注{draft !== table.note && <small>离开输入框自动保存</small>}
        <textarea
          aria-label="本表备注"
          readOnly={archived}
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

export function TodayList({
  book,
  today,
  navigate,
  save,
  openReview,
  startTimer,
  timerDisabled,
}: PageProps & {
  startTimer: (target: TimerTarget) => void;
  timerDisabled: boolean;
}) {
  const items = book.entries.filter((e) => e.date === today.date && isWork(book.layout, e));
  const old = today.items.filter((i) => !i.planId);
  const byPlan = new Map(today.items.map((i) => [i.planId, i]));
  const active = today.items.find((i) => i.status === 'RUNNING' || i.status === 'PAUSED');
  function timer(target: TimerTarget, item?: Item) {
    if (item?.status === 'COMPLETED') return null;
    const running = item?.status === 'RUNNING';
    const paused = item?.status === 'PAUSED';
    const locked = active && active.id !== item?.id;
    return (
      <button
        className="check-timer"
        disabled={!!locked || (!running && timerDisabled)}
        title={locked ? '请先完成当前任务或返回转盘' : undefined}
        onClick={() =>
          running ? navigate('today') : startTimer(paused ? { resumeId: item.id } : target)
        }
      >
        {running ? <Clock3 size={15} /> : <Play size={15} />}
        {running ? '查看计时' : paused ? '继续计时' : '开始计时'}
      </button>
    );
  }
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
      {items.map((e) => {
        const eligible = inWheel(book.layout, e);
        const current = byPlan.get(e.id);
        return (
          <div className={'check-row ' + e.status} key={e.id}>
            <button
              onClick={() =>
                e.source || e.table === e.column ? openReview(e.table ?? '') : navigate('planner')
              }
            >
              <small>
                {e.project && projectOf(book.layout, e).title + ' · '}
                {e.source ? '复习' : e.table === e.column ? '独立任务' : '年表'}
                {!eligible && ' · 不参与转盘，不计时'}
              </small>
              {e.title}
            </button>
            {active?.planId !== e.id && (
              <Palette items={[e]} apply={(color) => mark(book, [e], color, save)} />
            )}
            {eligible && e.status === 'todo' && timer({ planId: e.id }, current)}
          </div>
        );
      })}
      {old.map((i) => (
        <div className={i.status === 'COMPLETED' ? 'check-row done' : 'check-row'} key={i.id}>
          <button onClick={() => navigate('today')}>
            <small>长期任务库</small>
            {i.title}
          </button>
          {i.status === 'COMPLETED' ? (
            <span>已完成</span>
          ) : (
            i.taskId && timer({ taskId: i.taskId }, i)
          )}
        </div>
      ))}
    </main>
  );
}
