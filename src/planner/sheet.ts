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
// Parse only whole-cell dates. Use the row as the year reference for M/D,
// including news dates on the other side of New Year.
function fillDate(text: string, reference?: string) {
  const match = text.match(/^(?:(\d{4})([/-]))?(\d{1,2})([/-])(\d{1,2})$/);
  if (!match) return;
  const [, year, firstSeparator, month, separator, day] = match;
  if (year && firstSeparator !== separator) return;
  let yyyy = year;
  if (!year) {
    if (!reference || separator !== '/') return;
    const gap = Number(month) - Number(reference.slice(5, 7));
    yyyy = String(Number(reference.slice(0, 4)) + (gap < -6 ? 1 : gap > 6 ? -1 : 0));
  }
  const iso = [yyyy, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const date = new Date(iso);
  // Do not turn an invalid date into a numeric series in the batch panel.
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  const padded =
    month.length === 2 &&
    day.length === 2 &&
    (separator === '-' || month.startsWith('0') || day.startsWith('0'));
  return {
    iso,
    yearless: !year,
    shift(offset: number) {
      if (!Number.isInteger(offset)) return text;
      const next = new Date(date);
      next.setUTCDate(next.getUTCDate() + offset);
      if (!(next.getUTCFullYear() >= 1 && next.getUTCFullYear() <= 9999)) return text;
      const [y, m, d] = next.toISOString().slice(0, 10).split('-');
      return (
        (year ? y + separator : '') +
        (padded || month.startsWith('0') ? m : Number(m)) +
        separator +
        (padded || day.startsWith('0') ? d : Number(d))
      );
    },
  };
}
export function fillValue(text: string, i: number, step: number, reference?: string) {
  if (!step || !i) return text;
  const date = fillDate(text, reference);
  if (date === null) return text;
  if (date) return date.shift(step * i);
  const m = text.match(/^(.*?)(\d+)([^\d]*)$/s);
  if (!m) return text;
  const value = Number(m[2]) + step * i;
  return m[1] + (m[2].startsWith('0') ? String(value).padStart(m[2].length, '0') : value) + m[3];
}
export function inferStep(a: string, b?: string, reference?: string) {
  const first = fillDate(a, reference);
  if (first) {
    if (!b) return 1;
    const second = fillDate(b, first.iso);
    return second && second.yearless === first.yearless ? distance(first.iso, second.iso) : 0;
  }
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
      { done: '已完成', skip: '搁置', todo: '待办' }[e.status],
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
