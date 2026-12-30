// Older versions and scripts stored some records without an id, without required
// fields, or pointing at a project that no longer exists. The apps cannot open,
// complete or even show such records. This gives every record a usable shape and
// changes nothing on records that are fine.
type AnyRecord = Record<string, unknown>;
type Bag = Record<string, AnyRecord>;

const isObject = (value: unknown): value is AnyRecord => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function repairedTask(id: string, task: AnyRecord, projects: Bag, sections: Bag, inbox: string): AnyRecord {
  const projectId = typeof task.projectId === "string" && projects[task.projectId] ? task.projectId : inbox;
  const section = typeof task.sectionId === "string" ? sections[task.sectionId] : undefined;
  const due = isObject(task.due) && DAY.test(text(task.due.date))
    ? { ...task.due, date: task.due.date, time: task.due.time ?? null, timezone: task.due.timezone ?? null, recurrence: task.due.recurrence ?? null }
    : null;
  return {
    ...task,
    id,
    content: text(task.content, text(task.title)).trim() || "Untitled",
    description: text(task.description),
    projectId,
    sectionId: section && section.projectId === projectId ? task.sectionId : null,
    parentId: typeof task.parentId === "string" ? task.parentId : null,
    priority: [1, 2, 3, 4].includes(task.priority as number) ? task.priority : 4,
    due,
    completedAt: typeof task.completedAt === "string" ? task.completedAt : null,
    completionContext: isObject(task.completionContext) ? task.completionContext : null,
    order: typeof task.order === "number" && Number.isFinite(task.order) ? task.order : 0,
  };
}

const same = (left: AnyRecord, right: AnyRecord) => {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return false;
  return true;
};

/**
 * Returns the repaired state and the keys it repaired. Repaired records are dated
 * `now`, so every device receives them. `only` limits the check to some records.
 */
export function repairState<T extends object>(state: T, now: string, only?: Iterable<string>): { state: T; repaired: string[] } {
  const source = state as unknown as Record<string, unknown>;
  const collections: Record<string, Bag> = {};
  const read = (name: string): Bag => (isObject(source[name]) ? (source[name] as Bag) : {});
  const projects = read("projects");
  const sections = read("sections");
  const inbox = text((source.preferences as AnyRecord | undefined)?.inboxProjectId, "project-inbox");
  const repaired: string[] = [];
  if (!projects[inbox]) return { state, repaired };
  const wanted = only ? new Set(only) : null;
  for (const name of ["projects", "sections", "filters", "tasks", "orderItems", "notes", "reminders"]) {
    for (const [id, record] of Object.entries(read(name))) {
      if (wanted && !wanted.has(`${name}:${id}`)) continue;
      const next = !isObject(record) ? null : name === "tasks" ? repairedTask(id, record, projects, sections, inbox) : { ...record, id };
      if (next && same(record, next)) continue;
      collections[name] ??= { ...read(name) };
      if (next) collections[name][id] = { ...next, createdAt: text(next.createdAt, now), updatedAt: now };
      else delete collections[name][id];
      repaired.push(`${name}:${id}`);
    }
  }
  return repaired.length ? { state: { ...state, ...collections }, repaired } : { state, repaired };
}
