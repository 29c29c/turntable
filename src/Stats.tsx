import { useEffect, useState } from 'react';
import { ArrowUpRight, CalendarDays, CheckCheck, Clock3, Flame } from 'lucide-react';
import { api, minutes, type Stats as StatsData } from './api';

export default function Stats({ todayDate }: { todayDate: string }) {
  const currentYear = +todayDate.slice(0, 4);
  const currentMonth = +todayDate.slice(5, 7);
  const [period, setPeriod] = useState<'month' | 'year'>('month'),
    [year, setYear] = useState(currentYear),
    [month, setMonth] = useState(currentMonth),
    [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [data, setStats] = useState<StatsData | null>(null),
    [error, setError] = useState(''),
    [chartStats, setChartStats] = useState<StatsData | null>(null);
  useEffect(() => {
    let alive = true;
    setError('');
    setStats(null);
    api<StatsData>(
      `/stats?year=${year}${period === 'month' ? `&month=${month}` : ''}${selectedDay !== null ? `&day=${selectedDay}` : ''}`,
    )
      .then((result) => {
        if (alive) {
          setStats(result);
          if (selectedDay === null) setChartStats(result);
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [year, month, period, selectedDay]);
  const stats =
    data?.year === year &&
    data.month === (period === 'month' ? month : null) &&
    data.day === selectedDay
      ? data
      : null;
  const chartData =
    chartStats?.year === year && chartStats.month === (period === 'month' ? month : null)
      ? chartStats
      : null;
  const periodLabel = `${year} 年${period === 'month' ? ` ${month} 月` : ''}`;
  const scopeLabel = `${periodLabel}${selectedDay !== null ? ` ${selectedDay} 日` : ''}`;
  function selectBucket(index: number) {
    if (period === 'year') {
      setPeriod('month');
      setMonth(index + 1);
      setSelectedDay(null);
    } else {
      setSelectedDay((current) => (current === index + 1 ? null : index + 1));
    }
  }
  const count = period === 'month' ? new Date(year, month, 0).getDate() : 12;
  const buckets = Array.from({ length: count }, (_, i) => {
    const prefix =
      period === 'month'
        ? `${year}-${String(month).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`
        : `${year}-${String(i + 1).padStart(2, '0')}`;
    const days = chartData?.days.filter((d) => d.date.startsWith(prefix)) ?? [];
    return {
      label: String(i + 1),
      dateLabel: `${year}年${period === 'month' ? `${month}月${i + 1}日` : `${i + 1}月`}`,
      completed: days.reduce((s, d) => s + d.completed, 0),
      seconds: days.reduce((s, d) => s + d.seconds, 0),
    };
  });
  const max = Math.max(3, ...buckets.map((b) => b.completed));
  const totalDistribution = stats?.distribution.reduce((s, d) => s + d.seconds, 0) ?? 0;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>
            小小进步，也算数<span className="heading-dot">.</span>
          </h1>
          <p>转盘计时实时统计，手动标记的完成情况在次日凌晨 4 点结算。</p>
        </div>
        <div className="period-controls">
          <div className="tabs compact">
            <button
              className={period === 'month' ? 'selected' : ''}
              onClick={() => {
                setPeriod('month');
                setSelectedDay(null);
              }}
            >
              月度
            </button>
            <button
              className={period === 'year' ? 'selected' : ''}
              onClick={() => {
                setPeriod('year');
                setSelectedDay(null);
              }}
            >
              年度
            </button>
          </div>
          <select
            aria-label="统计年份"
            value={year}
            onChange={(e) => {
              setYear(+e.target.value);
              setSelectedDay(null);
            }}
          >
            {Array.from(
              { length: Math.max(5, currentYear - 2020 + 1) },
              (_, i) => currentYear - i,
            ).map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
          {period === 'month' && (
            <select
              aria-label="统计月份"
              value={month}
              onChange={(e) => {
                setMonth(+e.target.value);
                setSelectedDay(null);
              }}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} 月
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {chartData && (
        <section className="trend-section">
          <div className="section-heading">
            <div>
              <h2>行动留下的痕迹</h2>
              <p className="muted">
                {periodLabel} · 每{period === 'month' ? '天' : '月'}完成任务数
              </p>
            </div>
            <span className="chart-legend">
              <i />
              完成任务
            </span>
          </div>
          <p className="chart-hint muted">
            每天按北京时间 04:00 换日。{' '}
            {period === 'month'
              ? '点击日期柱，查看当天的全部数据；再次点击可取消筛选。'
              : '点击月份柱，进入该月，再按日期查看每天的数据。'}
          </p>
          <div className="chart-scroll">
            <svg
              viewBox="0 0 900 235"
              className="trend-chart"
              role="group"
              aria-label={`${period === 'month' ? '每日' : '每月'}完成任务趋势`}
            >
              {[0, 1, 2, 3].map((i) => (
                <g key={i}>
                  <line
                    x1="30"
                    x2="880"
                    y1={190 - i * 55}
                    y2={190 - i * 55}
                    stroke="#e8ece7"
                    strokeDasharray={i ? '4 5' : undefined}
                  />
                  <text x="18" y={194 - i * 55} textAnchor="end">
                    {Math.round((max * i) / 3)}
                  </text>
                </g>
              ))}
              {buckets.map((b, i) => {
                const width = 830 / count,
                  h = (b.completed / max) * 165;
                return (
                  <g
                    key={i}
                    className="chart-bucket"
                    role="button"
                    tabIndex={0}
                    aria-label={`${b.dateLabel}，完成 ${b.completed} 件，${minutes(b.seconds)}`}
                    aria-pressed={period === 'month' ? selectedDay === i + 1 : undefined}
                    onClick={() => selectBucket(i)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectBucket(i);
                      }
                    }}
                  >
                    <rect
                      className="chart-hit-area"
                      x={35 + i * width}
                      y="20"
                      width={width}
                      height="210"
                      rx="5"
                      fill={selectedDay === i + 1 ? '#edf3e8' : 'transparent'}
                    />
                    <rect
                      aria-hidden="true"
                      x={40 + i * width}
                      y={190 - Math.max(h, 3)}
                      width={width * 0.56}
                      height={Math.max(h, 3)}
                      rx="4"
                      fill={selectedDay === i + 1 ? '#5d7650' : b.completed ? '#8daa85' : '#e9ede6'}
                    >
                      <title>
                        {b.dateLabel}：{b.completed}件，
                        {minutes(b.seconds)}
                      </title>
                    </rect>
                    {(count <= 12 || i % 3 === 0 || i === count - 1 || selectedDay === i + 1) && (
                      <text
                        aria-hidden="true"
                        x={40 + i * width + width * 0.28}
                        y="218"
                        textAnchor="middle"
                      >
                        {b.label}
                        {period === 'year' ? '月' : ''}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        </section>
      )}
      <div className="stats-scope" aria-live="polite">
        <div>
          <h2>{scopeLabel}</h2>
          <p className="muted">
            {selectedDay !== null ? '当天数据' : '本期汇总'} · 历史仅展示投入超过 1 分钟的事
          </p>
        </div>
        {selectedDay !== null && (
          <button className="button secondary small" onClick={() => setSelectedDay(null)}>
            查看整月
          </button>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!stats && !error ? (
        <div className="loading-inline">正在整理你的小小进步…</div>
      ) : (
        stats && (
          <>
            <div className="stats-band">
              <div>
                <CheckCheck size={20} />
                <span>完成任务</span>
                <strong>
                  {stats.totals.completed}
                  <small> 件</small>
                </strong>
              </div>
              <div>
                <Clock3 size={20} />
                <span>投入时间</span>
                <strong>
                  {Math.floor(stats.totals.seconds / 60)}
                  <small> 分钟</small>
                </strong>
              </div>
              <div>
                <CalendarDays size={20} />
                <span>活跃天数</span>
                <strong>
                  {stats.totals.activeDays}
                  <small> 天</small>
                </strong>
              </div>
              <div>
                <Flame size={20} />
                <span>{selectedDay !== null ? '截至当天连续活跃' : '当前连续活跃'}</span>
                <strong>
                  {stats.totals.activeStreak}
                  <small> 天</small>
                </strong>
              </div>
            </div>
            {stats.planning && <PlanStats data={stats.planning} today={todayDate} />}
            <div className="stats-bottom">
              <section>
                <div className="section-heading">
                  <h2>时间花在哪里</h2>
                  <ArrowUpRight size={18} />
                </div>
                {stats.distribution.length ? (
                  stats.distribution.map((d) => (
                    <div className="distribution-row" key={d.taskId}>
                      <div>
                        <span className="task-color" style={{ background: d.color }} />
                        <strong>{d.title}</strong>
                        <span>
                          {minutes(d.seconds)}
                          {d.reviewSeconds > 0 ? '（复习 ' + minutes(d.reviewSeconds) + '）' : ''}
                        </span>
                      </div>
                      <div className="distribution-track">
                        <i
                          style={{
                            background: d.color,
                            width: `${totalDistribution ? (d.seconds / totalDistribution) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="empty-copy">开始第一件事后，时间就会在这里留下痕迹。</p>
                )}
              </section>
              <section className="goal-summary">
                <h2>按自己的节奏</h2>
                <p>
                  {selectedDay !== null ? '截至当天连续达标' : '连续达标'}{' '}
                  <strong>{stats.totals.goalStreak}</strong> 天
                </p>
                <p>
                  {selectedDay !== null ? '当天达标' : '本期达标'}{' '}
                  <strong>{stats.totals.achievedDays}</strong> / {stats.totals.goalDays} 天
                </p>
                <div className="goal-track">
                  <i
                    style={{
                      width: `${stats.totals.goalDays ? (stats.totals.achievedDays / stats.totals.goalDays) * 100 : 0}%`,
                    }}
                  />
                </div>
                <small>
                  {stats.totals.goalDays
                    ? `达标率 ${Math.round((stats.totals.achievedDays / stats.totals.goalDays) * 100)}%`
                    : selectedDay !== null
                      ? '当天没有设置目标。'
                      : '设置一个温和的目标，下次 04:00 换日起记录。'}
                  <br />
                  至少完成一件，就是活跃的一天。
                </small>
              </section>
            </div>
            <section className="history-section">
              <div className="section-heading">
                <h2>那些开始过的事</h2>
                <span className="muted">
                  {selectedDay !== null ? '当天历史' : '本期历史'} · {stats.history.length} 条
                </span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>任务</th>
                      <th>投入时间</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.history.map((h) => (
                      <tr key={h.id}>
                        <td>{h.date}</td>
                        <td>
                          <span className="task-color" style={{ background: h.color }} />
                          {h.title}
                        </td>
                        <td>{minutes(h.seconds)}</td>
                        <td>
                          <span className={`status-tag ${h.status === 'COMPLETED' ? 'done' : ''}`}>
                            {
                              (
                                {
                                  COMPLETED: '已完成',
                                  RUNNING: '进行中',
                                  PAUSED: '已暂停',
                                  EXPIRED: '未完成',
                                  PENDING: '已返回转盘',
                                } as Record<string, string>
                              )[h.status]
                            }
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!stats.history.length && (
                  <p className="empty-copy">
                    {selectedDay !== null
                      ? '这一天还没有投入超过 1 分钟的记录。'
                      : '投入超过 1 分钟后，记录会出现在这里。'}
                  </p>
                )}
              </div>
            </section>
          </>
        )
      )}
    </>
  );
}
function PlanStats({ data, today }: { data: StatsData['planning']; today: string }) {
  const rows = data.progress;
  if (!rows.length && !data.deadlines.length) return null;
  const done = rows.filter((r) => r.status === 'done').length;
  const reviews = rows.filter((r) => r.review);
  return (
    <section className="plan-stats">
      <h2>年表进度</h2>
      <p>
        完成 {done} / {rows.length} 份（{rows.length ? Math.round((done / rows.length) * 100) : 0}
        %）　搁置 {rows.filter((r) => r.status === 'skip').length} 份　待补排{' '}
        {rows.filter((r) => r.date < today && r.status === 'todo' && !r.archived).length} 份
      </p>
      <p>
        新学及其他 {minutes(data.studySeconds)}　复习 {minutes(data.reviewSeconds)}　复习完成{' '}
        {reviews.filter((r) => r.status === 'done').length} / {reviews.length} 份
      </p>
      {data.deadlines.map((d, i) => (
        <p key={i}>
          {d.date}　{d.title}　
          {d.date >= today
            ? '还剩 ' + (Date.parse(d.date) - Date.parse(today)) / 86400000 + ' 天'
            : '已截止'}
        </p>
      ))}
      {[...new Set(rows.map((r) => r.projectKey))].map((key) => {
        const items = rows.filter((r) => r.projectKey === key);
        const total = items.reduce((s, e) => s + (e.units ?? 0), 0);
        const completed = items.reduce((s, e) => s + (e.status === 'done' ? (e.units ?? 0) : 0), 0);
        return (
          <details key={key}>
            <summary>
              <span>{items[0].project}</span>
              {total > 0 && (
                <span>
                  累计进度 {completed}/{total}
                </span>
              )}
              <span>
                完成 {items.filter((r) => r.status === 'done').length}/{items.length}
              </span>
              <span>剩余 {items.filter((r) => r.status === 'todo' && !r.archived).length} 份</span>
              延期 {items.reduce((n, r) => n + r.delays, 0)} 次
            </summary>
            <ul>
              {items.map((e) => (
                <li key={e.date + e.id}>
                  {e.date}　{e.title}　
                  {e.delays ? '原定 ' + e.original + '，延期 ' + e.delays + ' 次　' : ''}
                  {e.finished
                    ? e.finished + ' 完成'
                    : e.status === 'skip'
                      ? '搁置'
                      : e.archived
                        ? '已归档'
                        : '待办'}
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </section>
  );
}
