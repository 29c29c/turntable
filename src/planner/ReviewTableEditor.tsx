import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Book, Entry, ReviewTable } from '../../server/planning';
import { editReviewTable, firstLabel, reviewColumns, type ReviewColumn } from './reviewColumns';
import type { useBook } from './useBook';

type Draft = ReviewColumn & { key: string };

export function ReviewTableEditor({
  book,
  table,
  rows,
  save,
  close,
}: {
  book: Book;
  table: ReviewTable;
  rows: Entry[];
  save: ReturnType<typeof useBook>['save'];
  close: () => void;
}) {
  const [title, setTitle] = useState(table.title);
  const [first, setFirst] = useState(firstLabel(table));
  const [columns, setColumns] = useState<Draft[]>(() =>
    reviewColumns(table, rows).map((r) => ({ ...r, from: r.days, key: String(r.days) })),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function update(key: string, change: Partial<ReviewColumn>) {
    setColumns(columns.map((c) => (c.key === key ? { ...c, ...change } : c)));
    setError('');
  }
  async function submit() {
    setError('');
    try {
      const next = columns
        .map((c) => ({ ...c, label: c.label.trim() }))
        .sort((a, b) => a.days - b.days);
      const patch = editReviewTable(book, table, title.trim(), first.trim(), next);
      const removed = reviewColumns(table, rows).filter(
        (r) => !columns.some((c) => c.from === r.days),
      );
      const added = patch.put.filter(
        (e) => e.source && !e.retired && next.some((c) => !c.from && c.days === e.roundDay),
      ).length;
      const effects = [];
      if (removed.length)
        effects.push(
          '删除「' +
            removed.map((r) => r.label + ' +' + r.days + ' 天').join('、') +
            '」，取消 ' +
            patch.remove.length +
            ' 项待办。已完成和搁置记录保留在表下方。',
        );
      if (added)
        effects.push('按原任务的实际完成日新增 ' + added + ' 项复习，可能包含过去的日期。');
      if (effects.length && !confirm(effects.join('\n') + '\n保存修改吗？')) return;
      setBusy(true);
      const applied = await save((latest) => {
        // A blur may still be saving the previous table note or a row title.
        if (latest !== book) throw Error('表格刚刚更新，请核对后再次保存');
        return patch;
      });
      if (applied) close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="review-editor rv-columns"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2>编辑复习表</h2>
      <div className="rv-fields">
        <label>
          表名
          <input
            required
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          首次任务列名
          <input
            required
            maxLength={100}
            value={first}
            onChange={(e) => setFirst(e.target.value)}
          />
        </label>
      </div>
      <h3>复习列 · {columns.length} 次</h3>
      <p>从首次完成日算起，保存后按天数自动排序。已完成、搁置、锁定和手动改期的记录保留原日期。</p>
      {columns.map((c, i) => (
        <div className="rv-column" key={c.key}>
          <input
            aria-label={'第 ' + (i + 1) + ' 次复习列名'}
            placeholder="列名"
            required
            maxLength={100}
            value={c.label}
            onChange={(e) => update(c.key, { label: e.target.value })}
          />
          <label>
            +
            <input
              aria-label={'第 ' + (i + 1) + ' 次复习天数'}
              type="number"
              min={1}
              max={3650}
              required
              value={c.days || ''}
              onChange={(e) => update(c.key, { days: Number(e.target.value) })}
            />
            天
          </label>
          <button
            type="button"
            className="danger"
            title="删除此列"
            aria-label={'删除第 ' + (i + 1) + ' 次复习'}
            onClick={() => {
              setColumns(columns.filter((k) => k !== c));
              setError('');
            }}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {!columns.length && <p>仅保留首次任务，不再自动生成复习。</p>}
      <button
        className="rv-plus"
        type="button"
        disabled={columns.length >= 30}
        onClick={() => {
          let n = columns.length + 1;
          while (columns.some((c) => c.label === '复习 ' + n)) n++;
          setColumns([
            ...columns,
            {
              key: crypto.randomUUID(),
              days: (columns.at(-1)?.days ?? 0) + 1,
              label: '复习 ' + n,
            },
          ]);
          setError('');
        }}
      >
        <Plus size={16} />
        添加复习列
      </button>
      {error && (
        <div role="alert" className="form-error">
          {error}
        </div>
      )}
      <div className="rv-actions">
        <button className="button primary" disabled={busy}>
          保存修改
        </button>
        <button type="button" disabled={busy} onClick={close}>
          取消
        </button>
      </div>
    </form>
  );
}
