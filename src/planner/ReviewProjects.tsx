import { useState } from 'react';
import {
  projectPath,
  projectTitle,
  type Layout,
  type Project,
  type ReviewTable,
} from '../../server/planning';

export function ReviewTree({
  layout,
  projects,
  tables,
  selected,
  open,
}: {
  layout: Layout;
  projects: Project[];
  tables: ReviewTable[];
  selected?: string;
  open: (id: string, table: string) => void;
}) {
  const tree = new Map<string, Map<string, Project[]>>();
  const byProject = new Map<string, ReviewTable[]>();
  for (const t of tables) {
    const list = byProject.get(t.project) ?? [];
    list.push(t);
    byProject.set(t.project, list);
  }
  for (const p of projects) {
    if (!byProject.has(p.id)) continue;
    const path = projectPath(layout, p);
    const subject = path.subject ?? '未分类',
      type = path.taskType ?? '未设任务类型';
    const group = tree.get(subject) ?? new Map<string, Project[]>();
    const leaves = group.get(type) ?? [];
    leaves.push(p);
    group.set(type, leaves);
    tree.set(subject, group);
  }
  return (
    <>
      {[...tree].map(([subject, types]) => (
        <details className="rv-subject" key={subject} open>
          <summary>{subject}</summary>
          {[...types].map(([type, leaves]) => (
            <div className="rv-type" key={type}>
              <span>{type}</span>
              {leaves.map((p) => {
                const sheets = byProject.get(p.id)!;
                return (
                  <button
                    key={p.id}
                    aria-pressed={selected === p.id}
                    title={projectTitle(layout, p)}
                    onClick={() => open(p.id, sheets[0].id)}
                  >
                    <i style={{ background: p.color }} />
                    {p.title}
                    <small aria-label={sheets.length + ' 张表'}>{sheets.length}</small>
                  </button>
                );
              })}
            </div>
          ))}
        </details>
      ))}
    </>
  );
}

export function ProjectFields({ layout, editing }: { layout: Layout; editing?: Project }) {
  const initial = editing && projectPath(layout, editing);
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const choices = [
    ...layout.columns
      .filter((c) => c.type === 'task' && !c.archivedOn)
      .map((c) => ({ subject: c.subject, taskType: c.title })),
    ...layout.projects.filter((p) => p.taskType),
  ];
  const subjects = new Set(choices.map((c) => c.subject).filter(Boolean));
  const types = new Set(
    choices.filter((c) => !subject.trim() || c.subject === subject.trim()).map((c) => c.taskType),
  );
  return (
    <div className="rv-actions rv-path">
      <label>
        科目
        <input
          name="subject"
          list="rv-subjects"
          placeholder="如 408"
          required
          maxLength={100}
          value={subject}
          onChange={(ev) => setSubject(ev.target.value)}
        />
      </label>
      <datalist id="rv-subjects">
        {[...subjects].map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <label>
        任务类型
        <input
          name="taskType"
          list="rv-types"
          placeholder="如 作业"
          required
          maxLength={100}
          defaultValue={initial?.taskType}
        />
      </label>
      <datalist id="rv-types">
        {[...types].map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <label>
        项目名称
        <input
          name="project"
          placeholder="如 数据结构课本"
          required
          maxLength={100}
          defaultValue={editing?.title}
        />
      </label>
    </div>
  );
}
