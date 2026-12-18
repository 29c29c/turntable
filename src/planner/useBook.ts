import { useEffect, useState, useRef, useCallback } from 'react';
import { applyPatch, byOrder, inverse, type Book, type Patch } from '../../server/planning';
import { api, ApiError } from '../api';

export function useBook(
  today: string,
  revision: number,
  notify: (s: string) => void,
  refreshToday: () => void,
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
    try {
      const data = await api<Book>('/planner');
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
      if (
        document.querySelector(
          '.plan-panel, .sheet-cell textarea, .sticky-note textarea, .reviews input:focus, .reviews textarea:focus',
        )
      ) {
        setError('其他设备已修改计划，请重新加载并核对选区');
      } else {
        notify('年表已在其他位置更新，正在同步');
        void load();
      }
    }
  }, [revision, book, saving, load, notify]);
  const save = useCallback(
    (change?: Patch | ((book: Book) => Patch | undefined), direction?: 'undo' | 'redo') => {
      let applied = false;
      const token = version.current;
      count.current++;
      setSaving(true);
      queue.current = queue.current
        .then(async () => {
          if (token !== version.current || !current.current) return;
          const before = current.current;
          const h = history.current;
          try {
            const patch = direction
              ? h[direction].at(-1)
              : typeof change === 'function'
                ? change(before)
                : change;
            if (!patch) return;
            const result = await api<{ patch: Patch; revision: number; timerStopped: boolean }>(
              '/planner',
              'PATCH',
              {
                revision: before.revision,
                patch,
              },
            );
            if (direction) h[direction].pop();
            else h.redo = [];
            const stack = h[direction === 'undo' ? 'redo' : 'undo'];
            stack.push(inverse(before, result.patch));
            if (stack.length > 50) stack.shift();
            current.current = applyPatch(before, result.patch);
            setBook(current.current);
            applied = true;
            setError('');
            if (result.timerStopped) {
              notify('任务已退出转盘，计时已停止，已计时长保留');
              refreshToday();
            }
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
          }
        });
      return queue.current.then(() => applied);
    },
    [notify, refreshToday],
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
