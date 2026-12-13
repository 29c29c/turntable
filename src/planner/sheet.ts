import {
  annualView,
  columnLabel,
  isArchived,
  isDraft,
  addDays,
  distance,
  projectOf,
  type Book,
  type Entry,
} from '../../server/planning';
export function parseTable(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    value = '',
    quoted = false;
  text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = false;
    } else if (!value && c === '"' && text.indexOf('"', i + 1) !== -1) quoted = true;
    else if (c === '\t' || c === '\n') {
      row.push(value);
      value = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else value += c;
  }
  row.push(value);
  rows.push(row);
  return rows;
}
export const quote = (s: string) => (/[\t\n"]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);
export function fillValue(text: string, i: number, step: number) {
  const m = text.match(/^(.*?)(\d+)([^\d]*)$/s);
  if (!m || !step) return text;
  const value = Number(m[2]) + step * i;
  return m[1] + (m[2].startsWith('0') ? String(value).padStart(m[2].length, '0') : value) + m[3];
}
export function inferStep(a: string, b?: string) {
  const m = a.match(/^(\D*)(\d{1,5})(\D*)$/);
  if (!m) return 0;
  if (!b) return 1;
  const n = b.match(/^(\D*)(\d{1,5})(\D*)$/);
  return n && n[1] === m[1] && n[3] === m[3] ? Number(n[2]) - Number(m[2]) : 0;
}
export function entryIndex(entries: Entry[]) {
  const result = new Map<string, Entry[]>();
  for (const e of entries) {
    const k = e.date + ':' + e.column;
    const cell = result.get(k) ?? [];
    cell.push(e);
    result.set(k, cell);
  }
  return result;
}
export async function exportSheet({ entries, layout }: Book, year: number) {
  const { utils, writeFile } = await import('xlsx');
  const workbook = utils.book_new(),
    index = entryIndex(entries.filter((e) => !isArchived(layout, e)));
  const { deadlines } = layout;
  const { columns, links } = annualView(layout, entries);
  const rows = [['日期', '星期', ...columns.map(columnLabel)]];
  const labels = { todo: '', done: '✓ ', skip: '− ' };
  const first = year + '-01-01';
  for (let i = 0; i <= distance(first, year + '-12-31'); i++) {
    const date = addDays(first, i);
    rows.push([
      date,
      '日一二三四五六'[new Date(date).getUTCDay()],
      ...columns.map((c) =>
        c.type === 'review'
          ? (links.get(date + ':' + c.id) ?? []).map((link) => link.title).join('\n')
          : (index.get(date + ':' + c.id) ?? [])
              .map((e) => labels[e.status] + e.title + (e.end ? ' 至 ' + e.end : ''))
              .join('\n'),
      ),
    ]);
    for (const d of deadlines.filter((d) => d.date === date)) rows.push([date, 'DDL', d.title]);
    for (const row of layout.upcoming.filter((r) => r.after === date))
      rows.push([
        '',
        '接下来',
        ...columns.map((c) => {
          const item = row.cells.find((k) => k.column === c.id);
          return item ? [item.title, ...item.items].join('\n') : '';
        }),
      ]);
  }
  const sheet = utils.aoa_to_sheet(rows);
  sheet['!cols'] = [
    { wch: 15 },
    { wch: 7 },
    ...columns.map((c) => ({ wch: Math.ceil(c.width / 7) })),
  ];
  utils.book_append_sheet(workbook, sheet, '个人年表');
  const detail = entries
    .filter((e) => e.date.startsWith(String(year)))
    .map((e) => [
      e.date,
      e.title,
      isDraft(layout, e) ? '' : projectOf(layout, e).title,
      e.note ?? '',
      e.original,
      e.finished ?? '',
      e.delays ?? 0,
      isDraft(layout, e) ? '待安排' : e.source ? '复习' : '',
      { done: '已完成', skip: '跳过', todo: '待办' }[e.status],
    ]);
  utils.book_append_sheet(
    workbook,
    utils.aoa_to_sheet([
      ['日期', '任务', '项目', '备注', '原计划', '完成日期', '延期次数', '类型', '状态'],
      ...detail,
    ]),
    '明细',
  );
  writeFile(workbook, year + '个人年表.xlsx', { compression: true });
}
