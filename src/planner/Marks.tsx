import type { Book, Entry } from '../../server/planning';
import { isArchived, isEditableTask } from '../../server/planning';
import type { Save } from './Tools';

export type Mark = 'done' | 'skip' | 'white' | 'clear';
export function mark(book: Book, items: Entry[], color: Mark, save: Save) {
  const work = items.filter((e) => isEditableTask(book.layout, e) && e.date);
  if (!work.length) return;
  const reset =
    color === 'clear' || work.every((e) => (color === 'white' ? e.white : e.status === color));
  const status = reset || color === 'white' ? 'todo' : color;
  const sources = new Set(
    work.filter((e) => e.status === 'done' && status !== 'done').map((e) => e.id),
  );
  const cancel = new Set(
    book.entries
      .filter(
        (e) =>
          e.source &&
          sources.has(e.source) &&
          e.status === 'todo' &&
          !e.locked &&
          !isArchived(book.layout, e),
      )
      .map((e) => e.id),
  );
  if (
    cancel.size &&
    !confirm(
      '取消完成将同时撤回 ' + cancel.size + ' 份待复习任务。已处理和锁定的记录保留。继续吗？',
    )
  )
    return;
  save({
    put: work
      .filter((e) => !cancel.has(e.id))
      .map((e) => ({ ...e, status, white: (!reset && color === 'white') || undefined })),
    remove: [...cancel],
  });
}
const labels = {
  done: '绿色 · 已完成',
  skip: '黄色 · 搁置',
  white: '白色 · 待办',
  clear: '取消颜色',
};
export function Palette({ items, apply }: { items: Entry[]; apply: (color: Mark) => void }) {
  return (
    <div className="palette">
      {(Object.keys(labels) as Mark[]).map((key) => (
        <button
          key={key}
          type="button"
          className={key}
          aria-label={labels[key]}
          title={labels[key]}
          aria-pressed={
            key !== 'clear' && items.every((e) => (key === 'white' ? e.white : e.status === key))
          }
          onClick={() => apply(key)}
        >
          {key === 'clear' ? '×' : null}
        </button>
      ))}
    </div>
  );
}
