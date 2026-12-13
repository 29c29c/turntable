import { useMemo, useState, type FormEvent } from 'react';
import { Plus, Trash2, ChevronUp, ChevronDown, Eye, EyeOff } from 'lucide-react';
import { api, colors } from '../api';
import {
  addDays,
  distance,
  schedule,
  reviews,
  projectOf,
  type Entry,
  type Column,
  type Layout,
  type Schedule,
  type Patch,
  newEntry,
} from '../../server/planning';
import { fillValue, inferStep } from './sheet';
export type Save = (patch: Patch) => void;
type Context = {
  layout: Layout;
  save: Save;
  notify: (s: string) => void;
  date: string;
  column: Column;
  selected: Entry[];
};
const short = (s: string) => s.slice(5).replace('-', '/');
const uid = () => crypto.randomUUID();
export function ProjectSelect({
  layout,
  value,
  onChange,
  placeholder = '沿用列设置',
}: {
  layout: Layout;
  value?: string;
  onChange: (v: string | undefined) => void;
  placeholder?: string;
}) {
  return (
    <select
      aria-label="所属项目"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      <option value="">{placeholder}</option>
      {layout.projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.category ? p.category + ' / ' : ''}
          {p.title}
        </option>
      ))}
    </select>
  );
}
export function Dates({
  start,
  end,
  setStart,
  setEnd,
  endLabel = '截止日期',
}: {
  start: string;
  end: string;
  setStart: (s: string) => void;
  setEnd?: (s: string) => void;
  endLabel?: string;
}) {
  return (
    <div className="pair">
      <label>
        开始日期
        <input required type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      {setEnd && (
        <label>
          {endLabel}
          <input type="date" required value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      )}
    </div>
  );
}
export function SchedulePanel({
  layout,
  save,
  notify,
  selected,
  entries,
  today,
  active,
}: { entries: Entry[]; today: string; active?: string } & Pick<
  Context,
  'layout' | 'save' | 'notify' | 'selected'
>) {
  const eligible = selected.filter(
    (e) =>
      e.status === 'todo' &&
      !e.locked &&
      e.id !== active &&
      layout.columns.some((c) => c.id === e.column && c.type !== 'note' && c.type !== 'stage'),
  );
  const keys = new Set(eligible.map((e) => projectOf(layout, e).id));
  const first = eligible[0]?.date ?? today;
  const due = layout.deadlines
    .filter((d) => d.date >= first && (!d.projects.length || d.projects.some((k) => keys.has(k))))
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  const [mode, setMode] = useState<Schedule['mode']>('shift'),
    [start, setStart] = useState(first < today ? today : addDays(first, 1)),
    [end, setEnd] = useState(due?.date ?? eligible.at(-1)?.date ?? today);
  const [capacity, setCapacity] = useState<Record<string, number>>({}),
    [cumulative, setCumulative] = useState(false),
    [from, setFrom] = useState(0),
    [to, setTo] = useState(100),
    [prefix, setPrefix] = useState(''),
    [checking, setChecking] = useState(false);
  const spec: Schedule = {
    mode,
    start,
    end,
    ids: eligible.map((e) => e.id),
    capacity,
    ...(cumulative && mode === 'spread' ? { amount: { from, to, prefix } } : {}),
  };
  const preview = useMemo(() => {
    if (!start || !end) return { error: '请选择日期' };
    try {
      return { patch: schedule(eligible, spec, active) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [JSON.stringify(spec), entries, active]);
  if (!eligible.length) return <p>请选择待办任务。已完成、跳过、锁定和正在计时的任务不会移动。</p>;
  const rows = new Map<string, string[]>();
  const movingIds = new Set(spec.ids);
  const occupied = new Set(
    entries.filter((e) => !movingIds.has(e.id)).map((e) => e.date + e.column),
  );
  let clash = false;
  for (const e of preview.patch?.put ?? []) {
    if (occupied.has(e.date + e.column)) clash = true;
    rows.set(e.date, [...(rows.get(e.date) ?? []), e.title]);
  }
  const dates = [...rows.keys()].sort();
  const count = distance(start, end) + 1;
  async function submit() {
    setChecking(true);
    try {
      save(await api<Patch>('/planner/preview', 'POST', spec));
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setChecking(false);
    }
  }
  return (
    <>
      <div className="summary-line">
        {[...new Set(eligible.map((e) => projectOf(layout, e).title))].join('、')} · 已选{' '}
        {eligible.length} 项
      </div>
      {(['shift', 'spread', 'capacity'] as const).map((m, i) => (
        <label className="inline" key={m}>
          <input type="radio" checked={mode === m} onChange={() => setMode(m)} />
          {['整体顺延', '固定 DDL 均摊', '指定双倍日'][i]}
        </label>
      ))}
      <Dates
        start={start}
        end={end}
        setStart={setStart}
        setEnd={mode === 'shift' ? undefined : setEnd}
      />
      {mode === 'shift' ? (
        <small>
          从 {first} 起移动 {start ? distance(first, start) : 0} 天，保留原有间隔。
        </small>
      ) : (
        <>
          {mode === 'spread' && (
            <>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={cumulative}
                  onChange={(e) => setCumulative(e.target.checked)}
                />
                按累计进度重新计算
              </label>
              {cumulative && (
                <>
                  <label>
                    进度前缀
                    <input
                      value={prefix}
                      onChange={(e) => setPrefix(e.target.value)}
                      placeholder="如：已学到第"
                    />
                  </label>
                  <div className="pair">
                    <label>
                      已完成量
                      <input
                        type="number"
                        min={0}
                        value={from}
                        onChange={(e) => setFrom(+e.target.value)}
                      />
                    </label>
                    <label>
                      目标总量
                      <input type="number" value={to} onChange={(e) => setTo(+e.target.value)} />
                    </label>
                  </div>
                  <small>原选区会替换为每天的累计终点。</small>
                </>
              )}
            </>
          )}
          {count > 0 && count <= 3660 && (
            <details open={mode === 'capacity'}>
              <summary>{mode === 'capacity' ? '每日份数（0 为休息）' : '设置休息日'}</summary>
              <div className="capacity">
                {Array.from({ length: count }, (_, i) => addDays(start, i)).map((d) => (
                  <label key={d}>
                    {short(d)}
                    {mode === 'capacity' ? (
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={capacity[d] ?? 1}
                        onChange={(e) => setCapacity({ ...capacity, [d]: +e.target.value })}
                      />
                    ) : (
                      <input
                        type="checkbox"
                        checked={capacity[d] === 0}
                        onChange={(e) =>
                          setCapacity({ ...capacity, [d]: e.target.checked ? 0 : 1 })
                        }
                      />
                    )}
                  </label>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      <hr />
      <h3>调整预览</h3>
      {preview.error && <p className="form-error">{preview.error}</p>}
      <div className="preview-list">
        {dates.map((date) => (
          <div key={date}>
            <time>{short(date)}</time>
            <span>{rows.get(date)?.join('、')}</span>
          </div>
        ))}
      </div>
      {preview.patch && (
        <small>
          {preview.patch.put.length} 项任务，{dates.length} 天完成 · 结束于 {dates.at(-1)}
        </small>
      )}
      {due && dates.at(-1)! > due.date && (
        <p className="form-error">将超过「{due.title}」的 DDL，截止日期不会改变。</p>
      )}
      {clash && <p className="form-error">目标位置已有内容。应用后将在同格追加，保留原有内容。</p>}
      <button
        className="button primary apply"
        disabled={!preview.patch || checking}
        onClick={submit}
      >
        应用调整
      </button>
    </>
  );
}
export function FillPanel({
  save,
  date,
  column,
  selected,
  notify,
  entries,
}: { entries: Entry[] } & Context) {
  const [start, setStart] = useState(date),
    [end, setEnd] = useState(
      selected.at(-1)?.date !== date && selected.length ? selected.at(-1)!.date : addDays(date, 6),
    );
  const [mode, setMode] = useState('step'),
    [title, setTitle] = useState(selected[0]?.title ?? ''),
    [step, setStep] = useState(
      selected.length ? inferStep(selected[0].title, selected[1]?.title) : 1,
    ),
    [total, setTotal] = useState(100);
  const [week, setWeek] = useState([0, 1, 2, 3, 4, 5, 6]),
    [exclude, setExclude] = useState<string[]>([]);
  const count = distance(start, end) + 1;
  const days =
    count > 0 && count <= 3660
      ? Array.from({ length: count }, (_, i) => addDays(start, i)).filter((d) =>
          week.includes(new Date(d).getUTCDay()),
        )
      : [];
  const dates = days.filter((d) => !exclude.includes(d));
  const put = dates
    .map((d, i) => {
      const a = Math.ceil((i * total) / dates.length),
        b = Math.ceil(((i + 1) * total) / dates.length);
      const text =
        mode === 'range'
          ? title + (a + 1) + (a + 1 === b ? '' : '～' + b)
          : fillValue(title, i, mode === 'step' ? step : 0);
      return {
        ...newEntry(text, d, column.id),
        units: mode === 'range' ? b - a : undefined,
        project: selected[0]?.project,
      };
    })
    .filter(
      (e, i) =>
        mode !== 'range' ||
        Math.ceil(((i + 1) * total) / dates.length) > Math.ceil((i * total) / dates.length),
    );
  function submit(e: FormEvent) {
    e.preventDefault();
    const cells = entries.filter(
      (e) => e.column === column.id && put.some((p) => e.date === p.date),
    );
    const same = new Set(cells.map((e) => e.date + '|' + e.title));
    const additions = put.filter((e) => !same.has(e.date + '|' + e.title));
    if (!additions.length) return notify('没有需要填充的新内容');
    if (
      cells.some((e) => additions.some((p) => p.date === e.date)) &&
      !confirm('已有任务的单元格将追加内容，保留原任务。继续吗？')
    )
      return;
    save({ put: additions, remove: [] });
  }
  return (
    <form onSubmit={submit}>
      <div className="summary-line">{column.title}</div>
      <label>
        填充方式
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="step">序列递增</option>
          <option value="repeat">重复填充</option>
          <option value="range">总量按天分配</option>
        </select>
      </label>
      <label>
        {mode === 'range' ? '前缀（可选）' : '首项内容'}
        <input
          required={mode !== 'range'}
          value={title}
          placeholder="例如 阅读01"
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {mode === 'step' && (
        <label>
          数字步长
          <input type="number" value={step} onChange={(e) => setStep(+e.target.value)} />
        </label>
      )}
      {mode === 'range' && (
        <label>
          总量
          <input type="number" min="1" value={total} onChange={(e) => setTotal(+e.target.value)} />
        </label>
      )}
      <Dates start={start} end={end} setStart={setStart} setEnd={setEnd} />
      <div className="week-buttons">
        {[1, 2, 3, 4, 5, 6, 0].map((i) => (
          <button
            key={i}
            type="button"
            aria-pressed={week.includes(i)}
            onClick={() => setWeek(week.includes(i) ? week.filter((w) => w !== i) : [...week, i])}
          >
            {'日一二三四五六'[i]}
          </button>
        ))}
      </div>
      <h3>预览 · {put.length} 份</h3>
      <small>取消勾选即可跳过某一天</small>
      <div className="preview-list">
        {days.map((d) => (
          <label key={d} className="inline">
            <input
              type="checkbox"
              checked={!exclude.includes(d)}
              onChange={(e) =>
                setExclude(e.target.checked ? exclude.filter((v) => v !== d) : [...exclude, d])
              }
            />
            {short(d)} {put.find((p) => p.date === d)?.title}
          </label>
        ))}
      </div>
      <button className="button primary apply" disabled={!put.length}>
        填充到年表
      </button>
    </form>
  );
}
export function ReviewPanel({ layout, selected, save, notify }: Context) {
  const [days, setDays] = useState('3,7,14'),
    [labels, setLabels] = useState(''),
    [name, setName] = useState(''),
    [note, setNote] = useState('');
  const offsets = days
    .trim()
    .split(/[,，、\s/]+/)
    .map(Number);
  const rounds = offsets.map((days, i) => ({
    days,
    label: labels.split(/[,，、]/)[i]?.trim() || '复习 ' + (i + 1),
  }));
  const valid =
    rounds.length <= 30 &&
    offsets.every(
      (d, i) => Number.isInteger(d) && d > 0 && d <= 3650 && (!i || d > offsets[i - 1]),
    );
  const usable = selected.filter(
    (e) =>
      e.status !== 'skip' &&
      layout.columns.some((c) => c.id === e.column && (c.type === 'task' || c.type === 'review')),
  );
  if (!usable.length) return <p>请先选中需要回顾的学习任务，再安排复习。</p>;
  function apply() {
    const put: Entry[] = [];
    for (const e of usable) {
      const updated = { ...e, rounds, note: note || e.note };
      put.push(updated, ...reviews(layout, updated));
    }
    if (
      usable.some((e) => e.status === 'done' && e.rounds) &&
      !confirm('此任务已有复习安排，是否额外生成一轮？')
    )
      return;
    if (name && layout.templates.some((t) => t.title === name)) return notify('模板名称重复');
    save({
      put,
      remove: [],
      layout: name
        ? { ...layout, templates: [...layout.templates, { title: name, rounds }] }
        : undefined,
    });
  }
  return (
    <>
      <div className="summary-line">已选 {usable.length} 项 · 从实际完成日计算</div>
      <div className="tool-wrap">
        {['3,7,14', '1,3,7', '1,2,7,15,30,60'].map((s) => (
          <button
            key={s}
            onClick={() => {
              setDays(s);
              setLabels('');
            }}
          >
            {s.replaceAll(',', ' / ')}
          </button>
        ))}
        {layout.templates.map((t) => (
          <button
            key={t.title}
            onClick={() => {
              setDays(t.rounds.map((r) => r.days).join(','));
              setLabels(t.rounds.map((r) => r.label).join(','));
            }}
          >
            {t.title}
          </button>
        ))}
      </div>
      <label>
        复习间隔（天）
        <input value={days} onChange={(e) => setDays(e.target.value)} />
      </label>
      <label>
        每轮名称（可选）
        <input
          value={labels}
          placeholder="回看，整理，重做"
          onChange={(e) => setLabels(e.target.value)}
        />
      </label>
      <label>
        错题备注
        <textarea
          rows={3}
          placeholder="可记录题号和易错点"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <label>
        另存为模板（可选）
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {valid ? (
        <div className="preview-list">
          {rounds.map((r) => (
            <div key={r.days}>
              <time>+{r.days} 天</time>
              {r.label}　{addDays(usable[0].finished ?? usable[0].date, r.days)}
            </div>
          ))}
        </div>
      ) : (
        <p>请用逗号分隔递增的正整数。</p>
      )}
      <small>未完成任务显示预计日期，完成后自动写入复习列。</small>
      <button className="button primary apply" disabled={!valid} onClick={apply}>
        安排 {rounds.length} 轮复习
      </button>
    </>
  );
}
export function Structure({
  layout,
  save,
  date,
  column,
  entries,
  selected,
  notify,
  initial,
}: { entries: Entry[]; initial: string } & Context) {
  const [mode, setMode] = useState(initial),
    [title, setTitle] = useState(''),
    [when, setWhen] = useState(date),
    [end, setEnd] = useState(selected.at(-1)?.date ?? date),
    [project, setProject] = useState<string>(),
    [projects, setProjects] = useState<string[]>([]);
  const [category, setCategory] = useState('学习'),
    [wheel, setWheel] = useState(true),
    [color, setColor] = useState(colors[layout.projects.length % colors.length]),
    [edit, setEdit] = useState('');
  function update(columns: Column[]) {
    save({ put: [], remove: [], layout: { ...layout, columns } });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const id = edit || uid();
    if (mode === 'project') {
      const p = { id, title, category, wheel, color };
      const list = edit
        ? layout.projects.map((item) => (item.id === edit ? p : item))
        : [...layout.projects, p];
      const columns =
        !edit && !selected.length && column.type === 'task'
          ? layout.columns.map((c) => (c.id === column.id ? { ...c, project: id } : c))
          : layout.columns;
      save({
        layout: { ...layout, columns, projects: list },
        put: !edit ? selected.filter((e) => !e.source).map((e) => ({ ...e, project: id })) : [],
        remove: [],
      });
    } else if (mode === 'ddl') {
      save({
        layout: {
          ...layout,
          deadlines: [...layout.deadlines, { id, date: when, title, projects }],
        },
        put: [],
        remove: [],
      });
    } else if (mode === 'stage' && column.type === 'stage') {
      if (end < when) return notify('结束日期早于开始日期');
      if (entries.some((e) => e.column === column.id && e.date <= end && (e.end ?? e.date) >= when))
        return notify('此区间已有阶段');
      save({ put: [{ ...newEntry(title, when, column.id), end }], remove: [] });
    } else {
      const columns = [...layout.columns];
      columns.splice(columns.findIndex((c) => c.id === column.id) + (mode === 'stage' ? 0 : 1), 0, {
        id,
        title,
        project,
        type: mode as Column['type'],
        hidden: false,
        width: mode === 'stage' ? 88 : 134,
      });
      update(columns);
    }
  }
  const stage = mode === 'stage' && column.type === 'stage';
  return (
    <>
      <label>
        操作
        <select
          value={mode}
          onChange={(e) => {
            setMode(e.target.value);
            setTitle('');
            setEdit('');
          }}
        >
          <option value="task">插入任务列</option>
          <option value="stage">
            {column.type === 'stage' ? '添加阶段区间' : '插入分类 / 阶段列'}
          </option>
          <option value="note">插入备注列</option>
          <option value="ddl">插入 DDL 行</option>
          <option value="project">项目管理</option>
          <option value="columns">管理所有列</option>
        </select>
      </label>
      {mode === 'columns' ? (
        layout.columns.map((c, i) => (
          <div className="col-edit" key={c.id}>
            <input
              aria-label="列名"
              key={c.title}
              defaultValue={c.title}
              onBlur={(e) => {
                const title = e.target.value.trim();
                if (title && title !== c.title)
                  update(layout.columns.map((k) => (k === c ? { ...k, title } : k)));
              }}
            />
            {[-1, 1].map((d) => (
              <button
                key={d}
                title={d < 0 ? '左移' : '右移'}
                disabled={!layout.columns[i + d]}
                onClick={() => {
                  const cols = [...layout.columns];
                  cols.splice(i, 1);
                  cols.splice(i + d, 0, c);
                  update(cols);
                }}
              >
                {d < 0 ? <ChevronUp /> : <ChevronDown />}
              </button>
            ))}
            <button
              title={c.hidden ? '显示列' : '隐藏列'}
              onClick={() =>
                update(layout.columns.map((k) => (k === c ? { ...k, hidden: !c.hidden } : k)))
              }
            >
              {c.hidden ? <EyeOff /> : <Eye />}
            </button>
            {c.type !== 'review' && (
              <button
                title="删除列"
                onClick={() => {
                  const removed = entries.filter((e) => e.column === c.id);
                  if (confirm('删除「' + c.title + '」和其中的 ' + removed.length + ' 条记录？'))
                    save({
                      put: [],
                      remove: removed.map((e) => e.id),
                      layout: { ...layout, columns: layout.columns.filter((k) => k !== c) },
                    });
                }}
              >
                <Trash2 />
              </button>
            )}
            {c.type === 'task' && (
              <ProjectSelect
                layout={layout}
                placeholder="按本列独立统计"
                value={c.project}
                onChange={(project) =>
                  update(layout.columns.map((k) => (k === c ? { ...k, project } : k)))
                }
              />
            )}
          </div>
        ))
      ) : (
        <form onSubmit={submit}>
          {mode === 'project' && (
            <select
              aria-label="选择项目"
              value={edit}
              onChange={(e) => {
                const p = layout.projects.find((p) => p.id === e.target.value);
                setEdit(e.target.value);
                setTitle(p?.title ?? '');
                setCategory(p?.category ?? '学习');
                setWheel(p?.wheel ?? true);
                setColor(p?.color ?? colors[0]);
              }}
            >
              <option value="">新建项目</option>
              {layout.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
          <label>
            名称
            <input
              autoFocus
              required
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          {mode === 'task' && (
            <label>
              默认项目
              <ProjectSelect
                layout={layout}
                value={project}
                onChange={setProject}
                placeholder="按本列独立统计"
              />
            </label>
          )}
          {mode === 'ddl' && (
            <>
              <label>
                截止日期
                <input
                  type="date"
                  required
                  value={when}
                  onChange={(e) => setWhen(e.target.value)}
                />
              </label>
              <h3>关联项目</h3>
              {layout.projects.map((p) => (
                <label key={p.id} className="inline">
                  <input
                    type="checkbox"
                    checked={projects.includes(p.id)}
                    onChange={(e) =>
                      setProjects(
                        e.target.checked ? [...projects, p.id] : projects.filter((k) => k !== p.id),
                      )
                    }
                  />
                  {p.title}
                </label>
              ))}
              <small>不选项目时作为全局截止日期。</small>
            </>
          )}
          {stage && <Dates start={when} end={end} setStart={setWhen} setEnd={setEnd} />}
          {mode === 'project' && (
            <>
              <label>
                分类
                <input
                  list="categories"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                    setWheel(!['生活', '娱乐', '运动', '杂项'].includes(e.target.value));
                  }}
                />
              </label>
              <datalist id="categories">
                {[
                  ...new Set([
                    '学习',
                    '生活',
                    '娱乐',
                    '运动',
                    '杂项',
                    ...layout.projects.map((p) => p.category),
                  ]),
                ].map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              <div className="color-options">
                {colors.map((c) => (
                  <button
                    aria-label={'颜色 ' + c}
                    type="button"
                    key={c}
                    style={{ background: c }}
                    onClick={() => setColor(c)}
                  >
                    {color === c ? '✓' : ''}
                  </button>
                ))}
              </div>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={wheel}
                  onChange={(e) => setWheel(e.target.checked)}
                />
                自动加入转盘
              </label>
              {!edit && (
                <small>
                  {selected.length
                    ? '所选任务将归入新项目。'
                    : column.type === 'task'
                      ? '将作为「' + column.title + '」列的默认项目。'
                      : '保存后可在管理列中关联项目。'}
                </small>
              )}
            </>
          )}
          <button className="button primary">
            <Plus size={16} />
            {mode === 'project' ? '保存项目' : stage ? '添加阶段' : '插入'}
          </button>
          {mode === 'ddl' &&
            layout.deadlines.map((d) => (
              <div className="deadline-edit" key={d.id}>
                {d.date} {d.title}
                <button
                  type="button"
                  title="删除 DDL"
                  onClick={() =>
                    save({
                      put: [],
                      remove: [],
                      layout: { ...layout, deadlines: layout.deadlines.filter((k) => k !== d) },
                    })
                  }
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
        </form>
      )}
    </>
  );
}
