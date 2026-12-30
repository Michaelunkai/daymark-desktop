// Generated from src/core by scripts/build-server.mjs. Do not edit.

// src/core/records.ts
var RECORD_COLLECTIONS = [
  "projects",
  "sections",
  "filters",
  "tasks",
  "orderItems",
  "notes",
  "diaryEntries",
  "reminders"
];
var SYNC_COLLECTIONS = [...RECORD_COLLECTIONS, "syncTombstones"];
function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value && typeof value === "object") {
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = cloneJson(value[key]);
    return copy;
  }
  return value;
}
function deepEqual(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right;
    return left.length === other.length && left.every((entry, index) => deepEqual(entry, other[index]));
  }
  const a = left;
  const b = right;
  for (const key of Object.keys(a)) if (a[key] !== void 0 && !deepEqual(a[key], b[key])) return false;
  for (const key of Object.keys(b)) if (b[key] !== void 0 && a[key] === void 0) return false;
  return true;
}
function isBag(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function bag(state, collection) {
  const value = state?.[collection];
  return isBag(value) ? value : {};
}
function stateDigest(state) {
  let sum = 0;
  let count = 0;
  for (const collection of RECORD_COLLECTIONS) {
    const records = bag(state, collection);
    for (const id of Object.keys(records)) {
      const record = records[id];
      const text2 = `${collection}:${id}:${record?.updatedAt ?? ""}:${record?.completedAt ?? ""}`;
      let hash = 2166136261;
      for (let index = 0; index < text2.length; index += 1) {
        hash = Math.imul(hash ^ text2.charCodeAt(index), 16777619);
      }
      sum = sum + (hash >>> 0) >>> 0;
      count += 1;
    }
  }
  return `${count}.${sum.toString(16)}`;
}

// src/core/types.ts
var CURRENT_SCHEMA_VERSION = 6;

// src/core/sample-data.ts
var INBOX_PROJECT_ID = "project-inbox";
function createSampleState(now = (/* @__PURE__ */ new Date()).toISOString(), clientId = createId("client")) {
  const inbox = {
    id: INBOX_PROJECT_ID,
    name: "Inbox",
    description: "A quick place to capture work before organizing it.",
    color: "charcoal",
    parentId: null,
    layout: "list",
    order: 0,
    isFavorite: true,
    isArchived: false,
    createdAt: now,
    updatedAt: now
  };
  const personal = {
    id: "project-personal",
    name: "Personal",
    description: "Small things worth keeping visible.",
    color: "teal",
    parentId: null,
    layout: "list",
    order: 1,
    isFavorite: false,
    isArchived: false,
    createdAt: now,
    updatedAt: now
  };
  const next = {
    id: "section-next",
    projectId: personal.id,
    name: "Next",
    order: 0,
    isCollapsed: false,
    createdAt: now,
    updatedAt: now
  };
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: 0,
    clientId,
    updatedAt: now,
    projects: { [inbox.id]: inbox, [personal.id]: personal },
    sections: { [next.id]: next },
    filters: {
      "filter-priority": {
        id: "filter-priority",
        name: "Priority",
        color: "red",
        query: "p1 | p2",
        order: 0,
        isFavorite: false,
        createdAt: now,
        updatedAt: now
      }
    },
    tasks: {
      "task-welcome": {
        id: "task-welcome",
        content: "Make this workspace your own",
        description: "Add a task, update its details, and complete it when ready.",
        projectId: personal.id,
        sectionId: next.id,
        parentId: null,
        priority: 2,
        due: null,
        completedAt: null,
        completionContext: null,
        order: 0,
        createdAt: now,
        updatedAt: now
      }
    },
    orderItems: {
      "order-welcome": {
        id: "order-welcome",
        title: "Choose the next useful step",
        details: "Keep this list small enough to act on.",
        lane: "now",
        relationId: null,
        priority: 2,
        status: "open",
        order: 0,
        createdAt: now,
        updatedAt: now
      }
    },
    notes: {},
    diaryEntries: {},
    reminders: {},
    preferences: {
      inboxProjectId: inbox.id,
      activeProjectId: inbox.id,
      onboardingDismissed: false,
      theme: "system",
      showCompleted: false
    },
    undoStack: [],
    syncTombstones: {}
  };
}
function createId(prefix) {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}
function createEmptyState(clientId = createId("client")) {
  const epoch = (/* @__PURE__ */ new Date(0)).toISOString();
  const sample = createSampleState(epoch, clientId);
  return {
    ...sample,
    projects: { [INBOX_PROJECT_ID]: sample.projects[INBOX_PROJECT_ID] },
    sections: {},
    filters: {},
    tasks: {},
    orderItems: {},
    notes: {},
    diaryEntries: {},
    reminders: {},
    undoStack: [],
    preferences: { ...sample.preferences, activeProjectId: INBOX_PROJECT_ID, onboardingDismissed: true }
  };
}

// src/core/store.ts
var MAX_UNDO_ENTRIES = 20;
function reduce(state, action, now = (/* @__PURE__ */ new Date()).toISOString()) {
  const draft = cloneJson(state);
  const result = apply(draft, action, now);
  if (!result.ok) return result;
  draft.revision = state.revision + 1;
  draft.updatedAt = now;
  return { ok: true, state: draft };
}
function apply(state, action, now, recordUndo = true) {
  if (action.type === "undo") {
    const entry = state.undoStack.pop();
    return entry ? apply(state, entry.inverse, now, false) : invalid("There is no action to undo.");
  }
  const result = mutate(state, action, now);
  if (!result.ok) return result;
  if (recordUndo && result.changed !== false && isUserAction(action) && action.type !== "task.delete") {
    state.undoStack.push(createUndoEntry(result.inverse, now));
    state.undoStack = state.undoStack.slice(-MAX_UNDO_ENTRIES);
  }
  return { ok: true, state };
}
function mutate(state, action, now) {
  switch (action.type) {
    case "task.add": {
      if (!action.input.content.trim()) return invalid("A task needs a name.");
      const id = action.input.id ?? createId("task");
      if (state.tasks[id]) return invalid("That task already exists.");
      const task = {
        id,
        content: action.input.content.trim(),
        description: action.input.description ?? "",
        projectId: action.input.projectId ?? state.preferences.inboxProjectId,
        sectionId: action.input.sectionId ?? null,
        parentId: action.input.parentId ?? null,
        priority: action.input.priority ?? 4,
        due: action.input.due ?? null,
        completedAt: null,
        completionContext: null,
        order: action.input.order ?? nextOrder(state.tasks),
        createdAt: now,
        updatedAt: now
      };
      if (!isValidTaskLocation(state, task.projectId, task.sectionId)) return invalid("The task section does not belong to its project.");
      state.tasks[id] = task;
      clearTombstone(state, "tasks", id);
      return { ok: true, inverse: { type: "task.remove", taskId: id } };
    }
    case "task.restore": {
      const restoredTask = { ...cloneJson(action.task), updatedAt: now };
      state.tasks[restoredTask.id] = restoredTask;
      clearTombstone(state, "tasks", restoredTask.id);
      return { ok: true, inverse: { type: "task.remove", taskId: restoredTask.id } };
    }
    case "task.remove":
    case "task.delete": {
      const task = state.tasks[action.taskId];
      if (!task) return invalid("The task no longer exists.");
      delete state.tasks[action.taskId];
      markTombstone(state, "tasks", action.taskId, now, task.updatedAt);
      return { ok: true, inverse: { type: "task.restore", task: cloneJson(task) } };
    }
    case "task.transferToOrder": {
      const task = state.tasks[action.taskId];
      if (!task) return invalid("The task no longer exists.");
      const orderItemResult = createOrderItem(state, action.input, now);
      if (!orderItemResult.ok) return orderItemResult;
      state.orderItems[orderItemResult.item.id] = orderItemResult.item;
      clearTombstone(state, "orderItems", orderItemResult.item.id);
      delete state.tasks[action.taskId];
      markTombstone(state, "tasks", action.taskId, now, task.updatedAt);
      return {
        ok: true,
        inverse: {
          type: "task.transfer.restore",
          task: cloneJson(task),
          orderItemId: orderItemResult.item.id
        }
      };
    }
    case "task.transfer.restore": {
      const orderItem = state.orderItems[action.orderItemId];
      if (!orderItem) return invalid("The transferred Order item no longer exists.");
      if (state.tasks[action.task.id]) return invalid("The original task already exists.");
      delete state.orderItems[action.orderItemId];
      markTombstone(state, "orderItems", action.orderItemId, now);
      clearOrderRelations(state, action.orderItemId);
      state.tasks[action.task.id] = { ...cloneJson(action.task), updatedAt: now };
      clearTombstone(state, "tasks", action.task.id);
      return {
        ok: true,
        inverse: {
          type: "task.transfer.restore",
          task: cloneJson(action.task),
          orderItemId: action.orderItemId
        }
      };
    }
    case "task.update": {
      const task = state.tasks[action.taskId];
      if (!task) return invalid("The task no longer exists.");
      const nextProjectId = action.patch.projectId ?? task.projectId;
      const nextSectionId = action.patch.sectionId === void 0 ? task.sectionId : action.patch.sectionId;
      if (!isValidTaskLocation(state, nextProjectId, nextSectionId)) return invalid("The task section does not belong to its project.");
      const before = pick(task, action.patch);
      const wasCompleted = task.completedAt;
      const reopenedBefore = task.reopenedAt ?? null;
      Object.assign(task, action.patch, {
        updatedAt: now
      });
      if (wasCompleted && !task.completedAt) task.reopenedAt = now;
      if (!wasCompleted && task.completedAt) {
        task.reopenedAt = reopenedBefore;
        if (reopenedBefore && reopenedBefore >= task.completedAt) task.completedAt = now;
      }
      return { ok: true, inverse: { type: "task.update", taskId: task.id, patch: before } };
    }
    case "task.complete":
    case "task.uncomplete": {
      const task = state.tasks[action.taskId];
      if (!task) return invalid("The task no longer exists.");
      const before = {
        completedAt: task.completedAt,
        reopenedAt: task.reopenedAt ?? null,
        completionContext: task.completionContext,
        projectId: task.projectId,
        sectionId: task.sectionId,
        order: task.order
      };
      if (action.type === "task.complete") {
        if (task.completedAt) {
          return { ok: true, changed: false, inverse: { type: "task.update", taskId: task.id, patch: {} } };
        }
        task.completedAt = now;
        task.completionContext = {
          projectId: task.projectId,
          sectionId: task.sectionId,
          order: task.order
        };
      } else {
        if (!task.completedAt) {
          return { ok: true, changed: false, inverse: { type: "task.update", taskId: task.id, patch: {} } };
        }
        const context = task.completionContext;
        task.completedAt = null;
        task.reopenedAt = now;
        if (context && isValidTaskLocation(state, context.projectId, context.sectionId)) {
          task.projectId = context.projectId;
          task.sectionId = context.sectionId;
          placeTaskAtOrder(state, task, context.sectionId, context.order, now);
        }
        task.completionContext = null;
      }
      task.updatedAt = now;
      return {
        ok: true,
        inverse: {
          type: "task.update",
          taskId: task.id,
          patch: {
            completedAt: before.completedAt,
            reopenedAt: before.reopenedAt,
            completionContext: before.completionContext,
            projectId: before.projectId,
            sectionId: before.sectionId,
            order: before.order
          }
        }
      };
    }
    case "task.reorder": {
      const task = state.tasks[action.input.taskId];
      if (!task) return invalid("The task no longer exists.");
      if (task.completedAt) return invalid("Completed tasks cannot be reordered.");
      if (!Number.isFinite(action.input.order) || action.input.order < 0) {
        return invalid("Task order must be a non-negative number.");
      }
      if (!isValidTaskLocation(state, task.projectId, action.input.sectionId)) {
        return invalid("The task section does not belong to its project.");
      }
      const before = { sectionId: task.sectionId, order: task.order };
      const siblings = Object.values(state.tasks).filter(
        (candidate) => candidate.projectId === task.projectId && candidate.completedAt === null && (candidate.sectionId ?? null) === (action.input.sectionId ?? null)
      ).sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).filter((candidate) => candidate.id !== task.id);
      const targetIndex = Math.min(Math.floor(action.input.order), siblings.length);
      siblings.splice(targetIndex, 0, task);
      for (const [index, sibling] of siblings.entries()) {
        sibling.sectionId = action.input.sectionId;
        sibling.order = index;
        sibling.updatedAt = now;
      }
      return {
        ok: true,
        inverse: {
          type: "task.reorder",
          input: { taskId: task.id, sectionId: before.sectionId, order: before.order }
        }
      };
    }
    case "project.add": {
      if (!action.input.name.trim()) return invalid("A project needs a name.");
      const id = action.input.id ?? createId("project");
      if (state.projects[id]) return invalid("That project already exists.");
      const parentId = action.input.parentId ?? null;
      if (parentId && !state.projects[parentId]) return invalid("The parent project does not exist.");
      const project = {
        id,
        name: action.input.name.trim(),
        description: action.input.description ?? "",
        color: action.input.color ?? "charcoal",
        parentId,
        layout: action.input.layout ?? "list",
        order: action.input.order ?? nextOrder(state.projects),
        isFavorite: action.input.isFavorite ?? false,
        isArchived: false,
        createdAt: now,
        updatedAt: now
      };
      state.projects[id] = project;
      clearTombstone(state, "projects", id);
      return { ok: true, inverse: { type: "project.remove", projectId: id } };
    }
    case "project.restore": {
      const restoredProject = { ...cloneJson(action.project), updatedAt: now };
      state.projects[restoredProject.id] = restoredProject;
      clearTombstone(state, "projects", restoredProject.id);
      return { ok: true, inverse: { type: "project.remove", projectId: restoredProject.id } };
    }
    case "project.remove": {
      const project = state.projects[action.projectId];
      if (!project) return invalid("The project no longer exists.");
      delete state.projects[action.projectId];
      markTombstone(state, "projects", action.projectId, now);
      return { ok: true, inverse: { type: "project.restore", project: cloneJson(project) } };
    }
    case "project.delete": {
      const project = state.projects[action.projectId];
      if (!project) return invalid("The project no longer exists.");
      if (project.id === state.preferences.inboxProjectId) return invalid("Inbox cannot be deleted.");
      if (Object.values(state.projects).some((candidate) => candidate.parentId === project.id)) {
        return invalid("Move or delete child projects before deleting this project.");
      }
      const sections = Object.values(state.sections).filter((section) => section.projectId === project.id);
      const tasks = Object.values(state.tasks).filter((task) => task.projectId === project.id);
      const taskSnapshot = cloneJson(tasks);
      for (const task of tasks) {
        task.projectId = state.preferences.inboxProjectId;
        task.sectionId = null;
        task.updatedAt = now;
      }
      for (const section of sections) {
        delete state.sections[section.id];
        markTombstone(state, "sections", section.id, now);
      }
      delete state.projects[project.id];
      markTombstone(state, "projects", project.id, now);
      if (state.preferences.activeProjectId === project.id) {
        state.preferences.activeProjectId = state.preferences.inboxProjectId;
      }
      return {
        ok: true,
        inverse: {
          type: "project.restoreBundle",
          project: cloneJson(project),
          sections: cloneJson(sections),
          tasks: taskSnapshot
        }
      };
    }
    case "project.restoreBundle": {
      state.projects[action.project.id] = { ...cloneJson(action.project), updatedAt: now };
      clearTombstone(state, "projects", action.project.id);
      for (const section of action.sections) {
        state.sections[section.id] = { ...cloneJson(section), updatedAt: now };
        clearTombstone(state, "sections", section.id);
      }
      for (const task of action.tasks) state.tasks[task.id] = cloneJson(task);
      return { ok: true, inverse: { type: "project.delete", projectId: action.project.id } };
    }
    case "project.update": {
      const project = state.projects[action.projectId];
      if (!project) return invalid("The project no longer exists.");
      if (action.patch.parentId && (!state.projects[action.patch.parentId] || action.patch.parentId === project.id)) return invalid("The project parent is invalid.");
      const before = pick(project, action.patch);
      Object.assign(project, action.patch, { updatedAt: now });
      return { ok: true, inverse: { type: "project.update", projectId: project.id, patch: before } };
    }
    case "project.archive": {
      const project = state.projects[action.projectId];
      if (!project) return invalid("The project no longer exists.");
      const before = project.isArchived;
      project.isArchived = action.archived;
      project.updatedAt = now;
      return { ok: true, inverse: { type: "project.update", projectId: project.id, patch: { isArchived: before } } };
    }
    case "order.add": {
      if (!action.input.title.trim()) return invalid("An Order item needs a title.");
      const id = action.input.id ?? createId("order");
      if (state.orderItems[id]) return invalid("That Order item already exists.");
      const relationId = action.input.relationId ?? null;
      if (relationId && !state.orderItems[relationId]) return invalid("The related Order item does not exist.");
      const item = {
        id,
        title: action.input.title.trim(),
        details: action.input.details?.trim() ?? "",
        lane: action.input.lane ?? "now",
        relationId,
        priority: action.input.priority ?? 4,
        status: action.input.status ?? "open",
        order: action.input.order ?? nextOrder(state.orderItems),
        createdAt: now,
        updatedAt: now
      };
      state.orderItems[id] = item;
      clearTombstone(state, "orderItems", id);
      if (action.input.status === "done") return completeOrderItem(state, item, now);
      return { ok: true, inverse: { type: "order.remove", itemId: id } };
    }
    case "order.update": {
      const item = state.orderItems[action.itemId];
      if (!item) return invalid("The Order item no longer exists.");
      if (action.patch.title !== void 0 && !action.patch.title.trim()) return invalid("An Order item needs a title.");
      if (action.patch.relationId && !state.orderItems[action.patch.relationId]) return invalid("The related Order item does not exist.");
      if (action.patch.relationId === item.id) return invalid("An Order item cannot relate to itself.");
      const before = pick(item, action.patch);
      Object.assign(item, action.patch, { updatedAt: now });
      if (action.patch.status === "done") return completeOrderItem(state, item, now);
      return { ok: true, inverse: { type: "order.update", itemId: item.id, patch: before } };
    }
    case "order.complete":
    case "order.delete": {
      const item = state.orderItems[action.itemId];
      if (!item) return invalid("The Order item no longer exists.");
      return completeOrderItem(state, item, now);
    }
    case "order.remove": {
      const item = state.orderItems[action.itemId];
      if (!item) return invalid("The Order item no longer exists.");
      delete state.orderItems[action.itemId];
      markTombstone(state, "orderItems", action.itemId, now);
      clearOrderRelations(state, item.id);
      return { ok: true, inverse: { type: "order.add", input: cloneJson(item) } };
    }
    case "order.transferToTask": {
      const item = state.orderItems[action.itemId];
      if (!item) return invalid("The Order item no longer exists.");
      const taskResult = createTask(state, action.input, now);
      if (!taskResult.ok) return taskResult;
      state.tasks[taskResult.task.id] = taskResult.task;
      clearTombstone(state, "tasks", taskResult.task.id);
      delete state.orderItems[action.itemId];
      markTombstone(state, "orderItems", action.itemId, now);
      clearOrderRelations(state, action.itemId);
      return {
        ok: true,
        inverse: {
          type: "order.transfer.restore",
          orderItem: cloneJson(item),
          taskId: taskResult.task.id
        }
      };
    }
    case "order.transfer.restore": {
      const task = state.tasks[action.taskId];
      if (!task) return invalid("The transferred task no longer exists.");
      if (state.orderItems[action.orderItem.id]) return invalid("The original Order item already exists.");
      delete state.tasks[action.taskId];
      markTombstone(state, "tasks", action.taskId, now, task.updatedAt);
      state.orderItems[action.orderItem.id] = { ...cloneJson(action.orderItem), updatedAt: now };
      clearTombstone(state, "orderItems", action.orderItem.id);
      return {
        ok: true,
        inverse: {
          type: "order.transfer.restore",
          orderItem: cloneJson(action.orderItem),
          taskId: action.taskId
        }
      };
    }
    case "note.add": {
      const id = action.input.id ?? createId("note");
      if (state.notes[id]) return invalid("That note already exists.");
      const title = action.input.title ?? "";
      const body = action.input.body ?? "";
      const note = {
        id,
        title,
        body,
        completedAt: null,
        order: action.input.order ?? nextOrder(state.notes),
        createdAt: now,
        updatedAt: now
      };
      state.notes[id] = note;
      clearTombstone(state, "notes", id);
      return { ok: true, inverse: { type: "note.remove", noteId: id } };
    }
    case "note.restore":
      state.notes[action.note.id] = { ...cloneJson(action.note), updatedAt: now };
      clearTombstone(state, "notes", action.note.id);
      return { ok: true, inverse: { type: "note.remove", noteId: action.note.id } };
    case "note.remove":
    case "note.delete": {
      const note = state.notes[action.noteId];
      if (!note) return invalid("The note no longer exists.");
      delete state.notes[action.noteId];
      markTombstone(state, "notes", action.noteId, now);
      return { ok: true, inverse: { type: "note.restore", note: cloneJson(note) } };
    }
    case "note.update": {
      const note = state.notes[action.noteId];
      if (!note) return invalid("The note no longer exists.");
      const before = pick(note, action.patch);
      const nextTitle = action.patch.title === void 0 ? note.title : action.patch.title;
      const nextBody = action.patch.body === void 0 ? note.body : action.patch.body;
      if (!nextTitle.trim() && !nextBody.trim()) return invalid("A note needs a title or body.");
      Object.assign(note, action.patch, {
        title: nextTitle,
        body: nextBody,
        updatedAt: now
      });
      return { ok: true, inverse: { type: "note.update", noteId: note.id, patch: before } };
    }
    case "note.complete":
    case "note.uncomplete": {
      const note = state.notes[action.noteId];
      if (!note) return invalid("The note no longer exists.");
      const before = { completedAt: note.completedAt };
      const nextCompletedAt = action.type === "note.complete" ? now : null;
      if (note.completedAt === nextCompletedAt) {
        return { ok: true, changed: false, inverse: { type: "note.update", noteId: note.id, patch: {} } };
      }
      note.completedAt = nextCompletedAt;
      note.updatedAt = now;
      return {
        ok: true,
        inverse: { type: "note.update", noteId: note.id, patch: before }
      };
    }
    case "diary.upsert": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(action.date)) return invalid("Diary entries need a valid date.");
      const before = state.diaryEntries[action.date];
      if (!action.body.trim()) {
        if (!before) return { ok: true, changed: false, inverse: { type: "diary.remove", date: action.date } };
        delete state.diaryEntries[action.date];
        markTombstone(state, "diaryEntries", action.date, now);
        return { ok: true, inverse: { type: "diary.restore", entry: cloneJson(before) } };
      }
      const entry = {
        date: action.date,
        body: action.body,
        morning: before?.morning ?? "",
        highlights: before?.highlights ?? "",
        reflection: before?.reflection ?? "",
        tomorrow: before?.tomorrow ?? "",
        mood: before?.mood ?? "",
        updatedAt: now
      };
      state.diaryEntries[action.date] = entry;
      clearTombstone(state, "diaryEntries", action.date);
      return {
        ok: true,
        inverse: before ? { type: "diary.restore", entry: cloneJson(before) } : { type: "diary.remove", date: action.date }
      };
    }
    case "diary.restore":
      state.diaryEntries[action.entry.date] = { ...cloneJson(action.entry), updatedAt: now };
      clearTombstone(state, "diaryEntries", action.entry.date);
      return { ok: true, inverse: { type: "diary.remove", date: action.entry.date } };
    case "diary.update": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(action.date)) return invalid("Diary entries need a valid date.");
      const before = state.diaryEntries[action.date];
      const next = {
        date: action.date,
        body: before?.body ?? "",
        morning: before?.morning ?? "",
        highlights: before?.highlights ?? "",
        reflection: before?.reflection ?? "",
        tomorrow: before?.tomorrow ?? "",
        mood: before?.mood ?? "",
        updatedAt: now,
        ...action.patch
      };
      const hasContent = [next.body, next.morning, next.highlights, next.reflection, next.tomorrow, next.mood].some((value) => value.trim());
      if (!hasContent) {
        if (!before) return { ok: true, changed: false, inverse: { type: "diary.update", date: action.date, patch: {} } };
        delete state.diaryEntries[action.date];
        markTombstone(state, "diaryEntries", action.date, now);
        return { ok: true, inverse: { type: "diary.restore", entry: cloneJson(before) } };
      }
      state.diaryEntries[action.date] = next;
      clearTombstone(state, "diaryEntries", action.date);
      return {
        ok: true,
        inverse: before ? { type: "diary.restore", entry: cloneJson(before) } : { type: "diary.remove", date: action.date }
      };
    }
    case "diary.remove": {
      const entry = state.diaryEntries[action.date];
      if (!entry) return invalid("The diary entry no longer exists.");
      delete state.diaryEntries[action.date];
      markTombstone(state, "diaryEntries", action.date, now);
      return { ok: true, inverse: { type: "diary.restore", entry: cloneJson(entry) } };
    }
    case "reminder.upsert": {
      const reminderResult = createReminder(state, action.reminder, now);
      if (!reminderResult.ok) return reminderResult;
      const before = state.reminders[reminderResult.reminder.id];
      state.reminders[reminderResult.reminder.id] = reminderResult.reminder;
      clearTombstone(state, "reminders", reminderResult.reminder.id);
      return {
        ok: true,
        inverse: before ? { type: "reminder.restore", reminder: cloneJson(before) } : { type: "reminder.remove", reminderId: reminderResult.reminder.id }
      };
    }
    case "reminder.restore":
      state.reminders[action.reminder.id] = { ...cloneJson(action.reminder), updatedAt: now };
      clearTombstone(state, "reminders", action.reminder.id);
      return { ok: true, inverse: { type: "reminder.remove", reminderId: action.reminder.id } };
    case "reminder.remove":
    case "reminder.delete": {
      const reminder = state.reminders[action.reminderId];
      if (!reminder) return invalid("The reminder no longer exists.");
      delete state.reminders[action.reminderId];
      markTombstone(state, "reminders", action.reminderId, now);
      return { ok: true, inverse: { type: "reminder.restore", reminder: cloneJson(reminder) } };
    }
    case "section.add": {
      if (!action.input.name.trim() || !state.projects[action.input.projectId]) return invalid("A section needs a valid project and name.");
      const id = action.input.id ?? createId("section");
      if (state.sections[id]) return invalid("That section already exists.");
      const section = {
        id,
        projectId: action.input.projectId,
        name: action.input.name.trim(),
        order: action.input.order ?? nextOrder(state.sections),
        isCollapsed: action.input.isCollapsed ?? false,
        createdAt: now,
        updatedAt: now
      };
      state.sections[id] = section;
      clearTombstone(state, "sections", id);
      return { ok: true, inverse: { type: "section.remove", sectionId: id } };
    }
    case "section.restore":
      state.sections[action.section.id] = { ...cloneJson(action.section), updatedAt: now };
      clearTombstone(state, "sections", action.section.id);
      return { ok: true, inverse: { type: "section.remove", sectionId: action.section.id } };
    case "section.remove": {
      const section = state.sections[action.sectionId];
      if (!section) return invalid("The section no longer exists.");
      delete state.sections[action.sectionId];
      markTombstone(state, "sections", action.sectionId, now);
      return { ok: true, inverse: { type: "section.restore", section: cloneJson(section) } };
    }
    case "section.update": {
      const section = state.sections[action.sectionId];
      if (!section) return invalid("The section no longer exists.");
      const before = pick(section, action.patch);
      Object.assign(section, action.patch, { updatedAt: now });
      return { ok: true, inverse: { type: "section.update", sectionId: section.id, patch: before } };
    }
    case "filter.add": {
      if (!action.input.name.trim() || !action.input.query.trim()) return invalid("A filter needs a name and query.");
      const id = action.input.id ?? createId("filter");
      if (state.filters[id]) return invalid("That filter already exists.");
      const filter = {
        id,
        name: action.input.name.trim(),
        color: action.input.color ?? "charcoal",
        query: action.input.query.trim(),
        order: action.input.order ?? nextOrder(state.filters),
        isFavorite: action.input.isFavorite ?? false,
        createdAt: now,
        updatedAt: now
      };
      state.filters[id] = filter;
      clearTombstone(state, "filters", id);
      return { ok: true, inverse: { type: "filter.remove", filterId: id } };
    }
    case "filter.restore":
      state.filters[action.filter.id] = { ...cloneJson(action.filter), updatedAt: now };
      clearTombstone(state, "filters", action.filter.id);
      return { ok: true, inverse: { type: "filter.remove", filterId: action.filter.id } };
    case "filter.remove": {
      const filter = state.filters[action.filterId];
      if (!filter) return invalid("The filter no longer exists.");
      delete state.filters[action.filterId];
      markTombstone(state, "filters", action.filterId, now);
      return { ok: true, inverse: { type: "filter.restore", filter: cloneJson(filter) } };
    }
    case "filter.update": {
      const filter = state.filters[action.filterId];
      if (!filter) return invalid("The filter no longer exists.");
      const before = pick(filter, action.patch);
      Object.assign(filter, action.patch, { updatedAt: now });
      return { ok: true, inverse: { type: "filter.update", filterId: filter.id, patch: before } };
    }
    case "preferences.update": {
      const before = pick(state.preferences, action.patch);
      Object.assign(state.preferences, action.patch);
      return { ok: true, inverse: { type: "preferences.update", patch: before } };
    }
  }
}
function isUserAction(action) {
  return !action.type.endsWith(".restore") && !action.type.endsWith(".remove");
}
function createTask(state, input, now) {
  if (!input.content.trim()) return invalid("A task needs a name.");
  const id = input.id ?? createId("task");
  if (state.tasks[id]) return invalid("That task already exists.");
  const task = {
    id,
    content: input.content.trim(),
    description: input.description ?? "",
    projectId: input.projectId ?? state.preferences.inboxProjectId,
    sectionId: input.sectionId ?? null,
    parentId: input.parentId ?? null,
    priority: input.priority ?? 4,
    due: input.due ?? null,
    completedAt: null,
    completionContext: null,
    order: input.order ?? nextOrder(state.tasks),
    createdAt: now,
    updatedAt: now
  };
  if (!isValidTaskLocation(state, task.projectId, task.sectionId)) {
    return invalid("The task section does not belong to its project.");
  }
  return { ok: true, task };
}
function createOrderItem(state, input, now) {
  if (!input.title.trim()) return invalid("An Order item needs a title.");
  const id = input.id ?? createId("order");
  if (state.orderItems[id]) return invalid("That Order item already exists.");
  const relationId = input.relationId ?? null;
  if (relationId && !state.orderItems[relationId]) {
    return invalid("The related Order item does not exist.");
  }
  const item = {
    id,
    title: input.title.trim(),
    details: input.details?.trim() ?? "",
    lane: input.lane ?? "now",
    relationId,
    priority: input.priority ?? 4,
    status: input.status ?? "open",
    order: input.order ?? nextOrder(state.orderItems),
    createdAt: now,
    updatedAt: now
  };
  return { ok: true, item };
}
function createReminder(state, input, now) {
  const id = input.id?.trim();
  const title = input.title?.trim();
  const eventAt = typeof input.eventAt === "string" && Number.isFinite(Date.parse(input.eventAt)) ? new Date(input.eventAt).toISOString() : "";
  const target = input.target;
  const offsets = Array.isArray(input.offsets) ? input.offsets : [];
  if (!id || !title || !eventAt || !target || !offsets.length) {
    return invalid("Add a title, valid date and time, and at least one alert.");
  }
  if (!["diary", "project", "order"].includes(target.kind) || target.kind === "project" && !target.projectId || target.kind === "order" && !target.orderLane || !offsets.every(
    (offset) => Boolean(offset.id) && Number.isInteger(offset.minutes) && offset.minutes >= 0 && (offset.direction === "before" || offset.direction === "after") && (offset.sound === "soft" || offset.sound === "alert" || offset.sound === "alarm")
  )) {
    return invalid("The reminder details are invalid.");
  }
  const existing = state.reminders[id];
  return {
    ok: true,
    reminder: {
      id,
      title,
      details: input.details?.trim() ?? "",
      eventAt,
      target: cloneJson(target),
      offsets: cloneJson(offsets),
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now
    }
  };
}
function clearOrderRelations(state, itemId) {
  Object.values(state.orderItems).forEach((candidate) => {
    if (candidate.relationId === itemId) candidate.relationId = null;
  });
}
function completeOrderItem(state, item, now) {
  const taskResult = createTask(state, {
    content: item.title,
    description: item.details,
    projectId: state.preferences.inboxProjectId,
    sectionId: null,
    priority: item.priority
  }, now);
  if (!taskResult.ok) return taskResult;
  taskResult.task.completedAt = now;
  taskResult.task.completionContext = {
    projectId: taskResult.task.projectId,
    sectionId: taskResult.task.sectionId,
    order: taskResult.task.order
  };
  state.tasks[taskResult.task.id] = taskResult.task;
  clearTombstone(state, "tasks", taskResult.task.id);
  delete state.orderItems[item.id];
  markTombstone(state, "orderItems", item.id, now);
  clearOrderRelations(state, item.id);
  return {
    ok: true,
    inverse: {
      type: "order.transfer.restore",
      orderItem: {
        ...cloneJson(item),
        status: item.status === "done" ? "open" : item.status
      },
      taskId: taskResult.task.id
    }
  };
}
function createUndoEntry(inverse, createdAt) {
  return { id: createId("undo"), label: inverse.type, inverse, createdAt };
}
function markTombstone(state, collection, id, deletedAt, deletedRecordUpdatedAt) {
  state.syncTombstones ??= {};
  const key = `${collection}:${id}`;
  const current = state.syncTombstones[key];
  if (!current || deletedAt >= current.deletedAt) {
    state.syncTombstones[key] = deletedRecordUpdatedAt !== void 0 ? { deletedAt, deletedRecordUpdatedAt } : { deletedAt };
  }
}
function clearTombstone(state, collection, id) {
  if (!state.syncTombstones) return;
  delete state.syncTombstones[`${collection}:${id}`];
}
function isValidTaskLocation(state, projectId, sectionId) {
  return Boolean(state.projects[projectId]) && (!sectionId || state.sections[sectionId]?.projectId === projectId);
}
function nextOrder(collection) {
  return Object.values(collection).reduce((largest, value) => Math.max(largest, value.order), -1) + 1;
}
function pick(source, patch) {
  return Object.keys(patch).reduce((result, key) => {
    const typedKey = key;
    result[typedKey] = source[typedKey];
    return result;
  }, {});
}
function invalid(message) {
  return { ok: false, reason: "invalid", message };
}
function placeTaskAtOrder(state, task, sectionId, requestedOrder, now) {
  const siblings = Object.values(state.tasks).filter(
    (candidate) => candidate.id !== task.id && candidate.projectId === task.projectId && candidate.completedAt === null && (candidate.sectionId ?? null) === (sectionId ?? null)
  ).sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const targetIndex = Math.min(Math.max(Math.floor(requestedOrder), 0), siblings.length);
  siblings.splice(targetIndex, 0, task);
  for (const [index, sibling] of siblings.entries()) {
    sibling.sectionId = sectionId;
    sibling.order = index;
    sibling.updatedAt = now;
  }
}

// src/core/repair.ts
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text = (value, fallback = "") => typeof value === "string" ? value : fallback;
var DAY = /^\d{4}-\d{2}-\d{2}$/;
function repairedTask(id, task, projects, sections, inbox) {
  const projectId = typeof task.projectId === "string" && projects[task.projectId] ? task.projectId : inbox;
  const section = typeof task.sectionId === "string" ? sections[task.sectionId] : void 0;
  const due = isObject(task.due) && DAY.test(text(task.due.date)) ? { ...task.due, date: task.due.date, time: task.due.time ?? null, timezone: task.due.timezone ?? null, recurrence: task.due.recurrence ?? null } : null;
  return {
    ...task,
    id,
    content: text(task.content, text(task.title)).trim() || "Untitled",
    description: text(task.description),
    projectId,
    sectionId: section && section.projectId === projectId ? task.sectionId : null,
    parentId: typeof task.parentId === "string" ? task.parentId : null,
    priority: [1, 2, 3, 4].includes(task.priority) ? task.priority : 4,
    due,
    completedAt: typeof task.completedAt === "string" ? task.completedAt : null,
    completionContext: isObject(task.completionContext) ? task.completionContext : null,
    order: typeof task.order === "number" && Number.isFinite(task.order) ? task.order : 0
  };
}
var same = (left, right) => {
  const keys = /* @__PURE__ */ new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return false;
  return true;
};
function repairState(state, now, only) {
  const source = state;
  const collections = {};
  const read = (name) => isObject(source[name]) ? source[name] : {};
  const projects = read("projects");
  const sections = read("sections");
  const inbox = text(source.preferences?.inboxProjectId, "project-inbox");
  const repaired = [];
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
export {
  SYNC_COLLECTIONS,
  cloneJson,
  createEmptyState,
  deepEqual,
  reduce,
  repairState,
  stateDigest
};
