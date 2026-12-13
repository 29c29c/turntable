import { useEffect, useState, useRef, useCallback } from 'react';
import { applyPatch, byOrder, inverse, type Book, type Patch } from '../../server/planning';
import { api, ApiError } from '../api';

export function useBook(
  today: string,
  revision: number,
  notify: (s: string) => void,
  refresh: () => Promise<void>,
) {
  const [book, setBook] = useState<Book>();
  const current = useRef<Book | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const history = useRef<{ undo: Patch[]; redo: Patch[] }>({ undo: [], redo: [] });
  const queue = useRef(Promise.resolve()),
    count = useRef(0),
    version = useRef(0);
  const load = useCallback(async () => {
    const token = ++version.current;
    const year = +today.slice(0, 4);
    const ranges = ['?from=' + year + '-01-01&to=' + year + '-12-31'];
    if (year > 2000) ranges.push('?to=' + (year - 1) + '-12-31');
    if (year < 2100) ranges.push('?from=' + (year + 1) + '-01-01');
    try {
      const books = await Promise.all(ranges.map((r) => api<Book>('/planner' + r)));
      if (token !== version.current || count.current) return;
      const data = books.every((b) => b.revision === books[0].revision)
        ? { ...books[0], entries: books.flatMap((b) => b.entries) }
        : await api<Book>('/planner');
      if (token !== version.current || count.current) return;
      data.entries.sort(byOrder);
      history.current = { undo: [], redo: [] };
      current.current = data;
      setBook(data);
      setError('');
    } catch (err) {
      if (token === version.current) setError((err as Error).message);
    }
  }, [today]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (book && !saving && revision > book.revision) {
      if (document.querySelector('.plan-panel, .sheet-cell textarea')) {
        setError('其他设备已修改计划，请重新加载并核对选区');
      } else {
        notify('年表已在其他位置更新，正在同步');
        void load();
      }
    }
  }, [revision, book, saving, load, notify]);
  const save = useCallback(
    (change?: Patch, direction?: 'undo' | 'redo') => {
      const token = version.current;
      count.current++;
      setSaving(true);
      queue.current = queue.current
        .then(async () => {
          if (token !== version.current || !current.current) return;
          const before = current.current;
          const h = history.current;
          const patch = direction ? h[direction].at(-1) : change;
          if (!patch) return;
          try {
            const result = await api<{ patch: Patch; revision: number }>('/planner', 'PATCH', {
              revision: before.revision,
              patch,
            });
            if (direction) h[direction].pop();
            else h.redo = [];
            const stack = h[direction === 'undo' ? 'redo' : 'undo'];
            stack.push(inverse(before, result.patch));
            if (stack.length > 50) stack.shift();
            current.current = applyPatch(before, result.patch);
            setBook(current.current);
            setError('');
          } catch (err) {
            notify((err as Error).message);
            if (err instanceof ApiError && err.status === 409 && err.message.includes('其他设备')) {
              version.current++;
              setError('年表版本已变化，请重新加载后再编辑');
            } else if (!(err instanceof ApiError) || err.status === 0)
              setError('未保存，请恢复连接后重试');
          }
        })
        .finally(() => {
          count.current--;
          if (!count.current) {
            setSaving(false);
            void refresh();
          }
        });
      return queue.current;
    },
    [notify, refresh],
  );
  return {
    book,
    save,
    load,
    error,
    saving,
    canUndo: !!history.current.undo.length,
    canRedo: !!history.current.redo.length,
  };
}
