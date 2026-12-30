// Every action an agent can take on the workspace, as one list. The MCP server and
// the plain HTTP API both serve exactly this list, and every write runs through the
// same reducer the apps use, so an agent cannot create data the apps reject.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const LANES = ["now", "later", "after"];
const LANE_NAMES = { now: "Do now", later: "Later", after: "After" };
const PREVIEW = 280;

const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const int = (description, extra = {}) => ({ type: "integer", description, ...extra });
const PRIORITY = int("1 is the highest, 4 is normal.", { minimum: 1, maximum: 4 });
const PROJECT = str("Project name or id.");
const SECTION = str("Section name or id inside the project. Empty string means no section.");
const DUE_DATE = str("YYYY-MM-DD, or today, tomorrow, or a weekday name. Empty string removes the date.");
const DUE_TIME = str("HH:MM in 24-hour local time. Empty string removes the time.");
const KIND = { type: "string", enum: ["task", "project", "section", "note", "order_item", "reminder", "diary"], description: "What kind of item it is." };
const PAGE = { limit: int("How many to return. Default 50, at most 250.", { minimum: 1, maximum: 250 }), offset: int("How many to skip.", { minimum: 0 }) };

export class ToolError extends Error {}
const fail = (message) => { throw new ToolError(message); };

const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
export function parseDay(value, now = new Date()) {
  const text = String(value).trim().toLowerCase();
  if (DAY.test(text)) {
    const [year, month, day] = text.split("-").map(Number);
    const real = new Date(year, month - 1, day);
    if (real.getMonth() !== month - 1 || real.getDate() !== day) fail(`"${value}" is not a real date.`);
    return text;
  }
  const shift = (days) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  if (text === "today") return shift(0);
  if (text === "tomorrow") return shift(1);
  if (text === "yesterday") return shift(-1);
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const wanted = names.findIndex((name) => name === text || name.slice(0, 3) === text);
  if (wanted >= 0) return shift(((wanted - now.getDay() + 7) % 7) || 7);
  return fail(`"${value}" is not a date. Use YYYY-MM-DD, today, tomorrow or a weekday name.`);
}
function parseTime(value) {
  const text = String(value).trim();
  if (!TIME.test(text)) fail(`"${value}" is not a time. Use HH:MM, for example 09:30.`);
  return text.padStart(5, "0");
}

/**
 * @param {{ getState: () => any, apply: (action: object) => { ok: boolean, message?: string, undoId?: string } }} workspace
 */
export function createTools(workspace) {
  const state = () => workspace.getState();
  const run = (action) => {
    const result = workspace.apply(action);
    if (!result.ok) fail(result.message ?? "Daymark refused this change.");
    return result;
  };
  const values = (collection) => Object.values(state()[collection] ?? {});
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""));

  const pick = (list, wanted, nameOf, what) => {
    const text = String(wanted).trim();
    const exact = list.find((entry) => entry.id === text);
    if (exact) return exact;
    const lower = text.toLowerCase();
    const same = list.filter((entry) => nameOf(entry).toLowerCase() === lower);
    if (same.length === 1) return same[0];
    const close = same.length ? same : list.filter((entry) => nameOf(entry).toLowerCase().includes(lower));
    if (close.length === 1) return close[0];
    if (!close.length) return fail(`No ${what} matches "${text}".`);
    return fail(`Several ${what}s match "${text}": ${close.slice(0, 8).map((entry) => `${nameOf(entry)} (${entry.id})`).join(", ")}. Use the id.`);
  };
  const findProject = (wanted) => pick(values("projects"), wanted, (entry) => entry.name, "project");
  const findSection = (wanted, projectId) => pick(values("sections").filter((entry) => entry.projectId === projectId), wanted, (entry) => entry.name, "section");
  const get = (collection, id, what) => state()[collection]?.[id] ?? fail(`No ${what} has the id "${id}".`);
  const newId = (kind) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const shorten = (text, full) => {
    const value = String(text ?? "");
    return full || value.length <= PREVIEW ? value : `${value.slice(0, PREVIEW)}… [${value.length} characters in total, use get_item for all of it]`;
  };
  const viewTask = (task, full = false) => ({
    id: task.id,
    title: task.content,
    ...(task.description ? { description: shorten(task.description, full) } : {}),
    project: state().projects[task.projectId]?.name ?? null,
    project_id: task.projectId,
    ...(task.sectionId ? { section: state().sections[task.sectionId]?.name ?? null, section_id: task.sectionId } : {}),
    ...(task.parentId ? { parent_id: task.parentId } : {}),
    priority: task.priority,
    ...(task.due ? { due_date: task.due.date, ...(task.due.time ? { due_time: task.due.time } : {}), ...(task.due.recurrence ? { repeats: task.due.recurrence } : {}) } : {}),
    status: task.completedAt ? "completed" : "open",
    ...(task.completedAt ? { completed_at: task.completedAt } : {}),
    ...(full ? { created_at: task.createdAt, updated_at: task.updatedAt } : {}),
  });
  const viewProject = (project) => ({
    id: project.id,
    name: project.name,
    ...(project.description ? { description: project.description } : {}),
    color: project.color,
    favorite: Boolean(project.isFavorite),
    archived: Boolean(project.isArchived),
    open_tasks: values("tasks").filter((task) => task.projectId === project.id && !task.completedAt).length,
    sections: values("sections").filter((section) => section.projectId === project.id).sort(byOrder).map((section) => ({ id: section.id, name: section.name })),
  });
  const viewNote = (note, full = false) => ({ id: note.id, title: note.title, body: shorten(note.body, full), status: note.completedAt ? "completed" : "open", updated_at: note.updatedAt });
  const viewOrder = (item, full = false) => ({ id: item.id, title: item.title, ...(item.details ? { details: shorten(item.details, full) } : {}), lane: item.lane, lane_name: LANE_NAMES[item.lane] ?? item.lane, priority: item.priority, status: item.status });
  const viewReminder = (reminder) => ({
    id: reminder.id,
    title: reminder.title,
    ...(reminder.details ? { details: reminder.details } : {}),
    at: reminder.eventAt,
    alerts: reminder.offsets.map((offset) => ({ minutes: offset.minutes, when: offset.direction, sound: offset.sound })),
  });
  const viewDiary = (entry) => entry && ({ date: entry.date, body: entry.body, morning: entry.morning, highlights: entry.highlights, reflection: entry.reflection, tomorrow: entry.tomorrow, mood: entry.mood });
  const page = (list, { limit = 50, offset = 0 } = {}) => ({ total: list.length, offset, ...(offset + limit < list.length ? { next_offset: offset + limit } : {}), items: list.slice(offset, offset + limit) });
  const dueSort = (a, b) => `${a.due?.date ?? "9999"}${a.due?.time ?? "99"}`.localeCompare(`${b.due?.date ?? "9999"}${b.due?.time ?? "99"}`) || a.priority - b.priority || byOrder(a, b);

  const dueFrom = (args, current = null) => {
    if (args.due_date === undefined && args.due_time === undefined) return undefined;
    if (args.due_date === "") return null;
    const date = args.due_date !== undefined ? parseDay(args.due_date) : current?.date ?? localDate();
    const time = args.due_time === undefined ? current?.time ?? null : args.due_time === "" ? null : parseTime(args.due_time);
    return { date, time, timezone: current?.timezone ?? null, recurrence: current?.recurrence ?? null };
  };

  const tools = [
    {
      name: "get_overview",
      title: "Workspace overview",
      description: "Start here. Shows today's date, all projects with their sections and open task counts, tasks that are due today or overdue, the Order lanes, and how many notes and reminders there are.",
      readOnly: true,
      input: {},
      run() {
        const today = localDate();
        const open = values("tasks").filter((task) => !task.completedAt);
        return {
          today,
          projects: values("projects").sort(byOrder).map(viewProject),
          due_today: open.filter((task) => task.due?.date === today).sort(dueSort).map((task) => viewTask(task)),
          overdue: open.filter((task) => task.due && task.due.date < today).sort(dueSort).slice(0, 50).map((task) => viewTask(task)),
          order: Object.fromEntries(LANES.map((lane) => [lane, values("orderItems").filter((item) => item.lane === lane).sort(byOrder).map((item) => viewOrder(item))])),
          counts: { open_tasks: open.length, completed_tasks: values("tasks").length - open.length, notes: values("notes").length, reminders: values("reminders").length },
        };
      },
    },
    {
      name: "list_tasks",
      title: "List tasks",
      description: "Lists tasks, soonest due first. Filter by project, section, status, due date, priority or text. Long descriptions are shortened; get_item returns them in full.",
      readOnly: true,
      input: {
        project: PROJECT, section: SECTION,
        status: { type: "string", enum: ["open", "completed", "all"], description: "Default is open." },
        due: str("today, overdue, upcoming, any, none, or one date (YYYY-MM-DD)."),
        priority: PRIORITY, text: str("Only tasks whose title or description contains this text."), ...PAGE,
      },
      run(args) {
        const today = localDate();
        const project = args.project ? findProject(args.project) : null;
        const section = args.section && project ? findSection(args.section, project.id) : null;
        if (args.section && !project) fail("To filter by section, also give the project.");
        const status = args.status ?? "open";
        const text = args.text?.toLowerCase();
        const due = args.due?.toLowerCase();
        const matchesDue = !due ? () => true
          : due === "today" ? (task) => task.due?.date === today
          : due === "overdue" ? (task) => Boolean(task.due) && task.due.date < today
          : due === "upcoming" ? (task) => Boolean(task.due) && task.due.date > today
          : due === "any" ? (task) => Boolean(task.due)
          : due === "none" ? (task) => !task.due
          : ((day) => (task) => task.due?.date === day)(parseDay(due));
        const found = values("tasks").filter((task) => (status === "all" || (status === "completed") === Boolean(task.completedAt))
          && (!project || task.projectId === project.id) && (!section || task.sectionId === section.id)
          && (!args.priority || task.priority === args.priority) && matchesDue(task)
          && (!text || `${task.content}\n${task.description}`.toLowerCase().includes(text)));
        found.sort(status === "completed" ? (a, b) => String(b.completedAt).localeCompare(String(a.completedAt)) : dueSort);
        const { items, ...rest } = page(found, args);
        return { ...rest, tasks: items.map((task) => viewTask(task)) };
      },
    },
    {
      name: "search",
      title: "Search everything",
      description: "Finds tasks (open and completed), notes, Order items, projects, reminders and diary entries that contain all the given words.",
      readOnly: true,
      input: { query: str("Words to look for."), ...PAGE },
      required: ["query"],
      run(args) {
        const words = args.query.toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) fail("Give at least one word to search for.");
        const hit = (...parts) => { const text = parts.join("\n").toLowerCase(); return words.every((word) => text.includes(word)); };
        const found = [
          ...values("projects").filter((entry) => hit(entry.name, entry.description)).map((entry) => ({ kind: "project", id: entry.id, name: entry.name })),
          ...values("orderItems").filter((entry) => hit(entry.title, entry.details)).map((entry) => ({ kind: "order_item", ...viewOrder(entry) })),
          ...values("tasks").filter((entry) => hit(entry.content, entry.description)).sort((a, b) => Number(Boolean(a.completedAt)) - Number(Boolean(b.completedAt)) || String(b.updatedAt).localeCompare(String(a.updatedAt))).map((entry) => ({ kind: "task", ...viewTask(entry) })),
          ...values("notes").filter((entry) => hit(entry.title, entry.body)).map((entry) => ({ kind: "note", ...viewNote(entry) })),
          ...values("reminders").filter((entry) => hit(entry.title, entry.details)).map((entry) => ({ kind: "reminder", ...viewReminder(entry) })),
          ...values("diaryEntries").filter((entry) => hit(entry.body, entry.morning, entry.highlights, entry.reflection, entry.tomorrow)).map((entry) => ({ kind: "diary", date: entry.date, body: shorten(entry.body) })),
        ];
        return page(found, args);
      },
    },
    {
      name: "get_item",
      title: "Read one item in full",
      description: "Returns one item with its complete text. For the diary, the id is the date (YYYY-MM-DD).",
      readOnly: true,
      input: { kind: KIND, id: str("The id of the item.") },
      required: ["kind", "id"],
      run({ kind, id }) {
        if (kind === "task") {
          const task = get("tasks", id, "task");
          return { task: { ...viewTask(task, true), subtasks: values("tasks").filter((entry) => entry.parentId === id).sort(byOrder).map((entry) => viewTask(entry)) } };
        }
        if (kind === "project") return { project: viewProject(get("projects", id, "project")) };
        if (kind === "section") return { section: get("sections", id, "section") };
        if (kind === "note") return { note: viewNote(get("notes", id, "note"), true) };
        if (kind === "order_item") return { order_item: viewOrder(get("orderItems", id, "Order item"), true) };
        if (kind === "reminder") return { reminder: viewReminder(get("reminders", id, "reminder")) };
        return { diary: viewDiary(get("diaryEntries", parseDay(id), "diary entry")) };
      },
    },
    {
      name: "add_task",
      title: "Add a task",
      description: "Creates a task. Without a project it goes to the Inbox.",
      input: { title: str("What has to be done."), description: str("Details, any length."), project: PROJECT, section: SECTION, due_date: DUE_DATE, due_time: DUE_TIME, priority: PRIORITY, parent_id: str("Id of the task this is a subtask of.") },
      required: ["title"],
      run(args) {
        const parent = args.parent_id ? get("tasks", args.parent_id, "task") : null;
        const project = args.project ? findProject(args.project) : parent ? state().projects[parent.projectId] : state().projects[state().preferences.inboxProjectId];
        const sectionId = args.section ? findSection(args.section, project.id).id : parent && !args.project ? parent.sectionId : null;
        const id = newId("task");
        const { undoId } = run({ type: "task.add", input: { id, content: args.title, description: args.description ?? "", projectId: project.id, sectionId, parentId: parent?.id ?? null, priority: args.priority ?? 4, due: dueFrom(args) ?? null } });
        return { task: viewTask(state().tasks[id]), undo_id: undoId };
      },
    },
    {
      name: "update_task",
      title: "Change a task",
      description: "Changes only the fields you give. Use it to rename, move, reschedule or re-prioritize a task.",
      idempotent: true,
      input: { id: str("The task id."), title: str("New title."), description: str("New description. Replaces the old one."), project: PROJECT, section: SECTION, due_date: DUE_DATE, due_time: DUE_TIME, priority: PRIORITY },
      required: ["id"],
      run(args) {
        const task = get("tasks", args.id, "task");
        const patch = {};
        if (args.title !== undefined) patch.content = args.title;
        if (args.description !== undefined) patch.description = args.description;
        if (args.priority !== undefined) patch.priority = args.priority;
        if (args.project !== undefined) {
          patch.projectId = findProject(args.project).id;
          if (patch.projectId !== task.projectId) patch.sectionId = null;
        }
        if (args.section !== undefined) patch.sectionId = args.section === "" ? null : findSection(args.section, patch.projectId ?? task.projectId).id;
        const due = dueFrom(args, task.due);
        if (due !== undefined) patch.due = due;
        if (!Object.keys(patch).length) fail("Give at least one field to change.");
        const { undoId } = run({ type: "task.update", taskId: task.id, patch });
        return { task: viewTask(state().tasks[task.id], true), undo_id: undoId };
      },
    },
    {
      name: "set_completed",
      title: "Complete or reopen",
      description: "Marks a task or note as completed, or open again. Completing an Order item moves it to the completed tasks.",
      idempotent: true,
      input: { kind: { type: "string", enum: ["task", "note", "order_item"], description: "What kind of item it is." }, id: str("The id of the item."), completed: { type: "boolean", description: "true completes it, false opens it again. Default is true." } },
      required: ["kind", "id"],
      run({ kind, id, completed = true }) {
        if (kind === "order_item") {
          get("orderItems", id, "Order item");
          if (!completed) fail("An Order item in a lane is already open. To bring back a completed one, use undo with the undo_id you got.");
          return { completed: true, undo_id: run({ type: "order.complete", itemId: id }).undoId };
        }
        const collection = kind === "task" ? "tasks" : "notes";
        const record = get(collection, id, kind);
        if (Boolean(record.completedAt) === completed) return { [kind]: kind === "task" ? viewTask(record) : viewNote(record), changed: false };
        const { undoId } = run(kind === "task" ? { type: completed ? "task.complete" : "task.uncomplete", taskId: id } : { type: completed ? "note.complete" : "note.uncomplete", noteId: id });
        const next = state()[collection][id];
        return { [kind]: kind === "task" ? viewTask(next) : viewNote(next), changed: true, undo_id: undoId };
      },
    },
    {
      name: "delete_item",
      title: "Delete an item",
      description: "Deletes one item. Deleting a project also deletes its sections and tasks. Returns an undo_id that brings it back with the undo tool.",
      destructive: true,
      input: { kind: KIND, id: str("The id of the item. For the diary, the date.") },
      required: ["kind", "id"],
      run({ kind, id }) {
        const actions = {
          task: () => (get("tasks", id, "task"), { type: "task.delete", taskId: id }),
          project: () => (get("projects", id, "project"), { type: "project.delete", projectId: id }),
          section: () => (get("sections", id, "section"), { type: "section.remove", sectionId: id }),
          note: () => (get("notes", id, "note"), { type: "note.delete", noteId: id }),
          order_item: () => (get("orderItems", id, "Order item"), { type: "order.remove", itemId: id }),
          reminder: () => (get("reminders", id, "reminder"), { type: "reminder.delete", reminderId: id }),
          diary: () => (get("diaryEntries", parseDay(id), "diary entry"), { type: "diary.remove", date: parseDay(id) }),
        };
        const action = actions[kind]();
        if (kind === "section") for (const task of values("tasks").filter((entry) => entry.sectionId === id)) run({ type: "task.update", taskId: task.id, patch: { sectionId: null } });
        return { deleted: true, kind, id, undo_id: run(action).undoId };
      },
    },
    {
      name: "undo",
      title: "Undo a change",
      description: "Reverts one earlier change, using the undo_id that the change returned. Only recent changes can be undone.",
      input: { undo_id: str("The undo_id returned by the change.") },
      required: ["undo_id"],
      run({ undo_id }) {
        run({ type: "undo", undoId: undo_id });
        return { undone: true };
      },
    },
    {
      name: "save_project",
      title: "Create or change a project",
      description: "Without an id it creates a project. With an id it changes the given fields.",
      input: { id: str("Id of the project to change."), name: str("Project name."), description: str("What the project is for."), color: str("Color name, for example teal, amber, indigo or charcoal."), favorite: { type: "boolean", description: "Keep it at the top." }, archived: { type: "boolean", description: "Hide it without deleting it." } },
      run(args) {
        const patch = {};
        for (const [from, to] of [["name", "name"], ["description", "description"], ["color", "color"], ["favorite", "isFavorite"]]) if (args[from] !== undefined) patch[to] = args[from];
        let id = args.id;
        let undoId;
        if (id) {
          get("projects", id, "project");
          if (Object.keys(patch).length) ({ undoId } = run({ type: "project.update", projectId: id, patch }));
        } else {
          if (!args.name) fail("A new project needs a name.");
          id = newId("project");
          ({ undoId } = run({ type: "project.add", input: { id, ...patch } }));
        }
        if (args.archived !== undefined && Boolean(state().projects[id].isArchived) !== args.archived) ({ undoId } = run({ type: "project.archive", projectId: id, archived: args.archived }));
        return { project: viewProject(state().projects[id]), undo_id: undoId };
      },
    },
    {
      name: "save_section",
      title: "Create or rename a section",
      description: "Without an id it adds a section to a project. With an id it renames the section.",
      input: { id: str("Id of the section to rename."), project: PROJECT, name: str("Section name.") },
      required: ["name"],
      run(args) {
        if (args.id) {
          get("sections", args.id, "section");
          const { undoId } = run({ type: "section.update", sectionId: args.id, patch: { name: args.name } });
          return { section: { id: args.id, name: args.name }, undo_id: undoId };
        }
        if (!args.project) fail("A new section needs a project.");
        const id = newId("section");
        const { undoId } = run({ type: "section.add", input: { id, projectId: findProject(args.project).id, name: args.name } });
        return { section: { id, name: args.name }, undo_id: undoId };
      },
    },
    {
      name: "list_notes",
      title: "List notes",
      description: "Lists notes. Long notes are shortened; get_item returns the full text.",
      readOnly: true,
      input: { status: { type: "string", enum: ["open", "completed", "all"], description: "Default is open." }, ...PAGE },
      run(args) {
        const status = args.status ?? "open";
        const { items, ...rest } = page(values("notes").filter((note) => status === "all" || (status === "completed") === Boolean(note.completedAt)).sort(byOrder), args);
        return { ...rest, notes: items.map((note) => viewNote(note)) };
      },
    },
    {
      name: "save_note",
      title: "Create or change a note",
      description: "Without an id it creates a note. With an id it changes the given fields. Set append to add the text to the end of the note.",
      input: { id: str("Id of the note to change."), title: str("Note title."), body: str("Note text."), append: { type: "boolean", description: "Add the text to the end instead of replacing the note." } },
      run(args) {
        if (args.title === undefined && args.body === undefined) fail("Give a title or a body.");
        if (!args.id) {
          const id = newId("note");
          const { undoId } = run({ type: "note.add", input: { id, title: args.title ?? "", body: args.body ?? "" } });
          return { note: viewNote(state().notes[id]), undo_id: undoId };
        }
        const note = get("notes", args.id, "note");
        const patch = {};
        if (args.title !== undefined) patch.title = args.title;
        if (args.body !== undefined) patch.body = args.append && note.body ? `${note.body}\n${args.body}` : args.body;
        const { undoId } = run({ type: "note.update", noteId: note.id, patch });
        return { note: viewNote(state().notes[note.id], true), undo_id: undoId };
      },
    },
    {
      name: "save_order_item",
      title: "Create, change or move an Order item",
      description: "Order is the short sequence of next actions, in three lanes: now (Do now), later (Later) and after (After). Without an id it adds an item. With an id it changes the given fields or moves it to another lane.",
      input: { id: str("Id of the item to change."), title: str("What to do."), details: str("Details."), lane: { type: "string", enum: LANES, description: "Default for a new item is now." }, priority: PRIORITY, status: { type: "string", enum: ["open", "blocked"], description: "Mark it blocked, or open again." } },
      run(args) {
        const patch = {};
        for (const field of ["title", "details", "lane", "priority", "status"]) if (args[field] !== undefined) patch[field] = args[field];
        if (args.id) {
          get("orderItems", args.id, "Order item");
          if (!Object.keys(patch).length) fail("Give at least one field to change.");
          const { undoId } = run({ type: "order.update", itemId: args.id, patch });
          return { order_item: viewOrder(state().orderItems[args.id], true), undo_id: undoId };
        }
        if (!args.title) fail("A new Order item needs a title.");
        const id = newId("order");
        const { undoId } = run({ type: "order.add", input: { id, ...patch } });
        return { order_item: viewOrder(state().orderItems[id]), undo_id: undoId };
      },
    },
    {
      name: "read_diary",
      title: "Read the diary",
      description: "Returns the diary entries between two dates, newest first. Without dates it returns the latest entries.",
      readOnly: true,
      input: { from: str("First date, YYYY-MM-DD."), to: str("Last date, YYYY-MM-DD."), ...PAGE },
      run(args) {
        const from = args.from ? parseDay(args.from) : "0000";
        const to = args.to ? parseDay(args.to) : "9999";
        const { items, ...rest } = page(values("diaryEntries").filter((entry) => entry.date >= from && entry.date <= to).sort((a, b) => b.date.localeCompare(a.date)), args);
        return { ...rest, entries: items.map(viewDiary) };
      },
    },
    {
      name: "write_diary",
      title: "Write in the diary",
      description: "Sets the given parts of one day's diary entry. Set append to add to the body instead of replacing it.",
      input: { date: str("YYYY-MM-DD, today or yesterday. Default is today."), body: str("Main text."), morning: str("Morning part."), highlights: str("Highlights."), reflection: str("Reflection."), tomorrow: str("Plan for tomorrow."), mood: str("Mood."), append: { type: "boolean", description: "Add the body text to the end of the entry." } },
      run(args) {
        const date = parseDay(args.date ?? "today");
        const patch = {};
        for (const field of ["body", "morning", "highlights", "reflection", "tomorrow", "mood"]) if (args[field] !== undefined) patch[field] = args[field];
        if (!Object.keys(patch).length) fail("Give at least one part to write.");
        const before = state().diaryEntries[date]?.body;
        if (args.append && patch.body !== undefined && before) patch.body = `${before}\n${patch.body}`;
        const { undoId } = run({ type: "diary.update", date, patch });
        return { diary: viewDiary(state().diaryEntries[date]) ?? null, undo_id: undoId };
      },
    },
    {
      name: "list_reminders",
      title: "List reminders",
      description: "Lists reminders by time. Reminders ring on the phone and speak on the PC.",
      readOnly: true,
      input: { include_past: { type: "boolean", description: "Also show reminders whose time has passed." }, ...PAGE },
      run(args) {
        const now = Date.now();
        const { items, ...rest } = page(values("reminders").filter((entry) => args.include_past || Date.parse(entry.eventAt) >= now).sort((a, b) => a.eventAt.localeCompare(b.eventAt)), args);
        return { ...rest, reminders: items.map(viewReminder) };
      },
    },
    {
      name: "add_reminder",
      title: "Add a reminder",
      description: "Creates a reminder that rings on the phone and speaks on the PC. By default it alerts at the time itself.",
      input: { title: str("What to be reminded of."), details: str("Details."), date: str("YYYY-MM-DD, today, tomorrow or a weekday name."), time: str("HH:MM in 24-hour local time."), minutes_before: { type: "array", items: { type: "integer", minimum: 0, maximum: 43200 }, description: "Alert this many minutes before, for example [30, 10, 0].", maxItems: 10 }, sound: { type: "string", enum: ["soft", "alert", "alarm"], description: "Default is alert." } },
      required: ["title", "date", "time"],
      run(args) {
        const [year, month, day] = parseDay(args.date).split("-").map(Number);
        const [hour, minute] = parseTime(args.time).split(":").map(Number);
        const eventAt = new Date(year, month - 1, day, hour, minute);
        if (eventAt.getTime() <= Date.now()) fail("That time has already passed.");
        const id = newId("reminder");
        const minutes = args.minutes_before?.length ? [...new Set(args.minutes_before)] : [0];
        const offsets = minutes.map((value, index) => ({ id: `offset-${index + 1}`, minutes: value, direction: "before", sound: args.sound ?? "alert" }));
        const { undoId } = run({ type: "reminder.upsert", reminder: { id, title: args.title, details: args.details ?? "", eventAt: eventAt.toISOString(), offsets, target: { kind: "project", projectId: state().preferences.inboxProjectId, sectionId: null, orderLane: null } } });
        return { reminder: viewReminder(state().reminders[id]), undo_id: undoId };
      },
    },
  ];

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    list: () => tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: { type: "object", properties: tool.input, ...(tool.required ? { required: tool.required } : {}), additionalProperties: false },
      annotations: { title: tool.title, readOnlyHint: Boolean(tool.readOnly), destructiveHint: Boolean(tool.destructive), idempotentHint: Boolean(tool.readOnly || tool.idempotent), openWorldHint: false },
    })),
    has: (name) => byName.has(name),
    call(name, args = {}) {
      const tool = byName.get(name) ?? fail(`There is no tool named "${name}".`);
      validate(tool, args);
      return tool.run(args);
    },
  };
}

function validate(tool, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) fail("The arguments must be an object.");
  for (const name of tool.required ?? []) if (args[name] === undefined || args[name] === null || (typeof args[name] === "string" && !args[name].trim())) fail(`"${name}" is required.`);
  for (const [name, value] of Object.entries(args)) {
    const rule = tool.input[name];
    if (!rule) fail(`Unknown argument "${name}". Allowed: ${Object.keys(tool.input).join(", ") || "none"}.`);
    if (value === null) { delete args[name]; continue; }
    const okay = rule.type === "integer" ? Number.isInteger(value) : rule.type === "array" ? Array.isArray(value) && value.every((entry) => rule.items.type !== "integer" || Number.isInteger(entry)) : typeof value === rule.type;
    if (!okay) fail(`"${name}" must be ${rule.type === "array" ? "a list of whole numbers" : rule.type === "integer" ? "a whole number" : rule.type === "boolean" ? "true or false" : "text"}.`);
    if (rule.enum && !rule.enum.includes(value)) fail(`"${name}" must be one of: ${rule.enum.join(", ")}.`);
    if (rule.minimum !== undefined && value < rule.minimum) fail(`"${name}" must be at least ${rule.minimum}.`);
    if (rule.maximum !== undefined && value > rule.maximum) fail(`"${name}" must be at most ${rule.maximum}.`);
  }
}
