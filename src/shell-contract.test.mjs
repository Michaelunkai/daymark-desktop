import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const app = await readFile(new URL('./App.jsx', import.meta.url), 'utf8')
const taskEditor = await readFile(
  new URL('./features/task-editor/TaskEditor.tsx', import.meta.url),
  'utf8',
)
const orderWorkspace = await readFile(
  new URL('./features/order/OrderWorkspace.jsx', import.meta.url),
  'utf8',
)
const orderStyles = await readFile(
  new URL('./features/order/order.css', import.meta.url),
  'utf8',
)
const styles = await readFile(new URL('./styles/app-shell.css', import.meta.url), 'utf8')
const quickCapture = await readFile(
  new URL('./features/capture/QuickCaptureSheet.jsx', import.meta.url),
  'utf8',
)
const quickCaptureStyles = await readFile(
  new URL('./features/capture/quick-capture.css', import.meta.url),
  'utf8',
)
const reminderStyles = await readFile(
  new URL('./features/reminders/reminder-planner.css', import.meta.url),
  'utf8',
)
const quickCaptureModel = await readFile(
  new URL('./features/capture/quick-capture-model.ts', import.meta.url),
  'utf8',
)
const main = await readFile(new URL('./main.jsx', import.meta.url), 'utf8')
const scrollModule = await readFile(new URL('./features/workspace/scroll.ts', import.meta.url), 'utf8')
const taskRow = app.slice(app.indexOf('function TaskRow('), app.indexOf('function SectionHeading('))
const boardTaskCard = app.slice(app.indexOf('function BoardTaskCard('), app.indexOf('function TaskComposer('))
const orderItemCard = orderWorkspace.slice(
  orderWorkspace.indexOf('function OrderItemCard('),
  orderWorkspace.indexOf('function onMoveBy('),
)

test('global shell exposes the required settings and repository affordances', () => {
  assert.match(app, /SettingsPanel/)
  assert.match(app, /aria-label="Open Daymark on GitHub"/)
  assert.match(app, /https:\/\/github\.com\/Michaelunkai\/daymark-desktop/)
  assert.match(app, /onImport={importBackup}/)
  assert.match(app, /onReset={resetWorkspace}/)
  assert.match(app, /route === 'notes' \|\| route === 'diary'/)
  assert.match(app, /onTaskToggle={toggleTask}/)
  assert.match(app, /createLongPressReorderController/)
  assert.match(app, /onPointerDown=/)
  assert.match(app, /reorder-mode-help/)
  assert.match(app, /Nothing was changed\./)
  assert.match(app, /window\.DaymarkAI/)
  assert.match(app, /AGENT_BRIDGE_VERSION = 3/)
  assert.match(app, /BroadcastChannel\('daymark-agent'\)/)
  assert.match(app, /daymark:agent-request/)
  assert.match(app, /operation === 'createTask'/)
  assert.match(app, /operation === 'startSession'/)
  assert.match(app, /listSessions/)
  assert.match(app, /getViewState/)
  assert.match(app, /'section\.remove'/)
  assert.match(app, /data-agent-bridge="connected"/)
  assert.match(app, /AI access needs key/)
  assert.match(app, /Device sync:/)
  assert.match(app, /Pair this browser/)
  assert.match(app, /pairSyncKey/)
  assert.match(app, /sidebar__sync--\$\{syncStatus\}/)
  assert.match(app, /const mainContentRef = useRef\(null\)/)
  assert.match(app, /mainContentRef\.current\.scrollTop = 0/)
  assert.match(app, /mainContentRef\.current\.scrollLeft = 0/)
  assert.match(app, /<main className="main-content" ref=\{mainContentRef\}>/)
  assert.doesNotMatch(app, /window\.scrollTo\(0, 0\)/)
  assert.doesNotMatch(app, /LOCAL SHELL 0\.1/)
  assert.doesNotMatch(app, />Agent connected</)
  assert.match(app, /sectionComposerOpen/)
  assert.match(app, /data-section-reorder-id/)
  assert.match(app, /data-section-drop-id/)
  assert.match(app, /targetSectionId/)
  assert.match(app, /project\?\.description\?\.trim\(\)/)
  assert.match(app, /type: 'section\.add'/)
  assert.match(app, /sectionId: section\.id \?\? null/)
  assert.match(app, /aria-label=\{`Add task to \$\{section\.name\}`\}/)
  assert.match(app, /className="icon-button section-add-task-button"/)
  assert.match(app, /title="Add task to section"/)
  assert.match(app, /sectionId: targetSectionId/)
  assert.match(app, /onAddTask=\{\(\) => openTaskEditor\('create', null, null, section\.id\)\}/)
  assert.match(app, /function ConfirmationDialog/)
  assert.match(app, /const requestConfirmation =/)
  assert.match(app, /onMoveTask=\{moveTaskFromEditor\}/)
  assert.match(app, /onCopyTask=\{copyTaskFromEditor\}/)
  assert.match(app, /onMoveTaskToOrder=\{moveTaskToOrder\}/)
  assert.match(app, /onCopyTaskToOrder=\{copyTaskToOrder\}/)
  assert.match(app, /onMoveToTask=\{moveOrderItemToTask\}/)
  assert.match(app, /onCopyToTask=\{copyOrderItemToTask\}/)
  assert.match(
    app,
    /taskId: taskEditor\.taskId,[\s\S]*?completedAt: null,[\s\S]*?completionContext: null/,
  )
  assert.match(app, /type: 'task\.transferToOrder'/)
  assert.match(app, /type: 'order\.transferToTask'/)
  assert.equal(
    [...app.matchAll(/setSearchTerm\(''\)/g)].length >= 5,
    true,
    'successful transfers must clear stale global search filters',
  )
  assert.doesNotMatch(app, /actionLabel: 'Delete note'/)
  assert.doesNotMatch(app, /actionLabel: 'Delete section'/)
  assert.doesNotMatch(app, /actionLabel: 'Delete project'/)
  assert.doesNotMatch(app, /actionLabel: 'Delete from Order'/)
  assert.match(app, /type: 'order\.complete'/)
  assert.match(app, /name: 'Recently completed'/)
  assert.match(app, /sortCompletedHistoryNewestFirst\(tasks\.filter\(\(task\) => task\.completed\)\)/)
  assert.match(app, /if \(route === 'completed'\) \{\s*return \[\{\s*id: 'completed-history'/)
  assert.match(app, /Revoke Daymark AI key\?/)
  assert.match(app, /Replace current workspace\?/)
  assert.match(app, /Reset local workspace\?/)
  assert.doesNotMatch(app, /window\.confirm/)
  assert.doesNotMatch(app, /maxLength\s*=/)
  assert.match(app, /useState\('order'\)/)
  assert.match(app, /className="quick-button"/)
  assert.match(app, /<QuickCaptureSheet/)
  assert.match(app, /<ReminderPlanner/)
  assert.match(app, /id: 'reminders', label: 'Reminders', icon: 'clock'/)
  assert.match(app, /route === 'reminders' \? \(\s*<ReminderPlanner/)
  assert.doesNotMatch(app, /aria-label="Diary tabs"/)
  assert.match(app, /setRoute\('order'\)/)
})

test('Quick saves every task and Order destination in create and edit modes', () => {
  assert.match(quickCapture, /const \[editingId, setEditingId\] = useState\(''\)/)
  assert.match(
    quickCapture,
    /const matchingSections = useMemo\(\(\) => sections\.filter\(\(section\) => section\.projectId === task\.projectId\), \[sections, task\.projectId\]\)/,
  )
  assert.match(
    quickCapture,
    /const chooseTask = \(id\) => \{[\s\S]*?const source = tasks\.find\(\(candidate\) => candidate\.id === id\)[\s\S]*?projectId: source\.projectId,[\s\S]*?sectionId: source\.sectionId \?\? '',[\s\S]*?date: source\.due\?\.date \?\? '',[\s\S]*?time: source\.due\?\.time \?\? ''/,
  )
  assert.match(
    quickCapture,
    /const chooseOrder = \(id\) => \{[\s\S]*?const source = orderItems\.find\(\(candidate\) => candidate\.id === id\)[\s\S]*?lane: source\.lane,[\s\S]*?relationId: source\.relationId \?\? ''/,
  )
  assert.match(
    quickCapture,
    /onSaveTask\(editingId \|\| null, buildQuickTaskInput\(task\)\)/,
  )
  assert.match(
    quickCapture,
    /onSaveOrder\(editingId \|\| null, buildQuickOrderInput\(order\)\)/,
  )
  assert.match(
    quickCaptureModel,
    /export function buildQuickTaskInput\(draft: QuickTaskDraft\) \{[\s\S]*?content: draft\.title,[\s\S]*?description: draft\.details,[\s\S]*?date: draft\.date,[\s\S]*?time: draft\.time \|\| null,[\s\S]*?projectId: draft\.projectId,[\s\S]*?sectionId: draft\.sectionId \|\| null/,
  )
  assert.match(
    quickCaptureModel,
    /export function buildQuickOrderInput\(draft: QuickOrderDraft\) \{[\s\S]*?lane: draft\.lane,[\s\S]*?relationId: draft\.lane === "after" \? draft\.relationId \|\| null : null/,
  )
  assert.match(quickCapture, /<span>Project<\/span>/)
  assert.match(quickCapture, /<span>Section<\/span>/)
  assert.match(quickCapture, /<span>Date<\/span>/)
  assert.match(quickCapture, /<span>Time<\/span>/)
  assert.match(quickCapture, /QUICK_ORDER_LANES\.map/)
  assert.match(quickCapture, /orderItems\.filter\(\(item\) => item\.id !== editingId\)/)
  assert.match(
    app,
    /const saveQuickTask = \(taskId, input\) => \{[\s\S]*?taskId\s*\? appStore\.dispatch\(\{ type: 'task\.update', taskId, patch: input \}\)[\s\S]*?: appStore\.dispatch\(\{ type: 'task\.add', input \}\)/,
  )
  assert.match(
    app,
    /const saveQuickOrder = \(itemId, input\) => \{[\s\S]*?itemId\s*\? updateOrderItem\(itemId, input\)[\s\S]*?: addOrderItem\(input\)/,
  )
  assert.match(
    quickCapture,
    /onConvertOrderToTask,[\s\S]*?onConvertTaskToOrder,[\s\S]*?const startTaskToOrderConversion = \(\) => \{[\s\S]*?setConversion\(\{ from: 'task', sourceId: editingId, sourceDestination, sourceDraft: task \}\)[\s\S]*?setOrder\(createQuickOrderDraftFromTask\(task\)\)/,
  )
  assert.match(
    quickCapture,
    /const startOrderToTaskConversion = \(\) => \{[\s\S]*?setConversion\(\{ from: 'order', sourceId: editingId, sourceDestination, sourceDraft: order \}\)[\s\S]*?setTask\(createQuickTaskDraftFromOrder\(order, inboxProjectId\)\)/,
  )
  assert.match(
    quickCapture,
    /const cancelConversion = \(\) => \{[\s\S]*?setSourceDestination\(conversion\.sourceDestination\)[\s\S]*?setTask\(conversion\.sourceDraft\)[\s\S]*?setOrder\(conversion\.sourceDraft\)/,
  )
  assert.match(
    app,
    /const convertQuickTaskToOrder = \(taskId, input\) => \{[\s\S]*?type: 'task\.transferToOrder', taskId, input[\s\S]*?const convertQuickOrderToTask = \(itemId, input\) => \{[\s\S]*?type: 'order\.transferToTask', itemId, input/,
  )
  assert.match(
    quickCaptureStyles,
    /@media \(max-width: 720px\) \{[\s\S]*?env\(safe-area-inset-bottom\)[\s\S]*?width: 100%;/,
  )
  assert.match(
    quickCaptureStyles,
    /@media \(pointer: coarse\) and \(orientation: landscape\) and \(max-height: 560px\)/,
  )
})

test('task duplication, clipboard copy, and JSON export retain portable workspace data', () => {
  assert.match(
    app,
    /const copyTaskFromEditor = \(draft\) => \{[\s\S]*?adaptTaskEditorDraft\(draft, 'create'\)[\s\S]*?appStore\.dispatch\(\{[\s\S]*?type: 'task\.add',[\s\S]*?input: adapted\.value,[\s\S]*?\}\)[\s\S]*?setNotice\('Task copied\.'\)/,
  )
  assert.match(
    app,
    /function createTaskClipboardText\(task\) \{[\s\S]*?`Title: \$\{task\.title\}`,[\s\S]*?`Details: \$\{task\.details \|\| 'No details'\}`,[\s\S]*?`Project: \$\{task\.projectName\}`,[\s\S]*?`Section: \$\{task\.sectionName\}`,[\s\S]*?`Date: \$\{task\.due\}`/,
  )
  assert.match(
    app,
    /async function copyTaskClipboardText\(text\) \{[\s\S]*?navigator\.clipboard\?\.writeText[\s\S]*?document\.execCommand\('copy'\)[\s\S]*?window\.prompt\('Copy task details', text\)/,
  )
  assert.match(
    app,
    /const exportBackup = \(\) => \{[\s\S]*?new Blob\(\[JSON\.stringify\(appStore\.getState\(\), null, 2\)\], \{ type: 'application\/json' \}\)[\s\S]*?anchor\.download = `daymark-backup-\$\{toLocalDate\(new Date\(\)\)\}\.json`[\s\S]*?anchor\.click\(\)[\s\S]*?URL\.revokeObjectURL\(url\)/,
  )
  assert.match(app, /onCopyTask=\{copyTaskFromEditor\}/)
  assert.match(app, /onExport=\{exportBackup\}/)
})

test('long task details stay compact and expose show-full-and-copy controls', () => {
  assert.match(app, /const COMPACT_TASK_DETAILS_LENGTH = 180/)
  assert.match(
    app,
    /const hasLongDetails = details\.length > COMPACT_TASK_DETAILS_LENGTH \|\| details\.includes\('\\n'\)[\s\S]*?note: hasLongDetails[\s\S]*?\$\{details\.slice\(0, COMPACT_TASK_DETAILS_LENGTH\)\.trimEnd\(\)\}\.\.\./,
  )
  assert.match(
    app,
    /const hasLongDetails = task\.details\.length > COMPACT_TASK_DETAILS_LENGTH \|\| task\.details\.includes\('\\n'\)/,
  )
  assert.match(
    app,
    /<span style=\{detailsExpanded \? \{ display: 'none' \} : undefined\}>[\s\S]*?<span className="task-note">\{task\.note\}<\/span>[\s\S]*?className="task-note"[\s\S]*?id=\{`task-details-\$\{task\.id\}`\}[\s\S]*?style=\{detailsExpanded \? \{ display: 'block', whiteSpace: 'pre-wrap' \} : \{ display: 'none' \}\}[\s\S]*?>[\s\S]*?\{task\.details\}/,
  )
  assert.match(
    app,
    /aria-controls=\{`task-details-\$\{task\.id\}`\}[\s\S]*?aria-expanded=\{detailsExpanded\}[\s\S]*?aria-label=\{`\$\{detailsExpanded \? 'Collapse' : 'Expand'\} details for \$\{task\.title\}`\}[\s\S]*?onClick=\{\(\) => setDetailsExpanded\(\(expanded\) => !expanded\)\}/,
  )
  assert.match(
    app,
    /aria-label=\{`Copy \$\{task\.title\} details`\}[\s\S]*?onClick=\{handleCopy\}[\s\S]*?<Icon color="#ff7900" name="clipboard" size=\{15\} \/>/,
  )
  assert.match(app, /onCopy=\{\(copied\) => setNotice\(copied[\s\S]*?'Task details copied\.'/)
  assert.match(
    taskRow,
    /const handleExpandAndCopy = async \(\) => \{[\s\S]*?setDetailsExpanded\(true\)[\s\S]*?copyTaskClipboardText\(createTaskClipboardText\(task\)\)[\s\S]*?onCopy\?\.\(copied\)/,
  )
  assert.match(
    taskRow,
    /aria-label=\{`[^`]*(?:full details[^`]*(?:copy|clipboard)|(?:copy|clipboard)[^`]*full details)[^`]*\$\{task\.title\}[^`]*`\}[\s\S]*?onClick=\{handleExpandAndCopy\}/i,
  )
  assert.match(
    boardTaskCard,
    /const handleExpandAndCopy = async \(\) => \{[\s\S]*?setDetailsExpanded\(true\)[\s\S]*?copyTaskClipboardText\(createTaskClipboardText\(task\)\)[\s\S]*?onCopy\?\.\(copied\)/,
  )
  assert.match(
    boardTaskCard,
    /aria-label=\{`[^`]*(?:full details[^`]*(?:copy|clipboard)|(?:copy|clipboard)[^`]*full details)[^`]*\$\{task\.title\}[^`]*`\}[\s\S]*?onClick=\{handleExpandAndCopy\}/i,
  )
  assert.match(
    styles,
    /\.task-note \{[\s\S]*?overflow-wrap: anywhere;[\s\S]*?white-space: normal;/,
  )
  assert.match(
    styles,
    /\.task-row__details \{[\s\S]*?display: flex;[\s\S]*?flex-wrap: wrap;[\s\S]*?grid-column: 2;/,
  )
  assert.match(
    styles,
    /@media \(pointer: coarse\) and \(max-width: 720px\) \{[\s\S]*?\.task-note \{[\s\S]*?display: -webkit-box;[\s\S]*?-webkit-line-clamp: 2;/,
  )
})

test('task and Order layouts reserve readable width for complete titles and details', () => {
  assert.match(
    styles,
    /\.task-row \{[\s\S]*?grid-template-columns: 32px minmax\(0, 1fr\);/,
  )
  assert.match(
    styles,
    /\.task-row__details \{[\s\S]*?grid-column: 2;[\s\S]*?flex-wrap: wrap;/,
  )
  assert.match(
    styles,
    /\.task-note \{[\s\S]*?overflow-wrap: anywhere;[\s\S]*?white-space: normal;/,
  )
  assert.match(
    orderStyles,
    /\.order-lanes \{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/,
  )
  assert.match(
    styles,
    /\.content-frame--order \{[\s\S]*?width: 100%;[\s\S]*?padding-inline: 32px;/,
  )
  assert.match(
    orderStyles,
    /\.order-lane--after \.order-lane__header \{[\s\S]*?border-top-color: var\(--amber\);/,
  )
  assert.match(
    orderStyles,
    /\.order-item \{[\s\S]*?grid-template-columns: 34px minmax\(0, 1fr\);/,
  )
  assert.match(
    orderStyles,
    /\.order-item__title \{[\s\S]*?font-size: 15px;[\s\S]*?line-height: 1\.35;/,
  )
  assert.match(
    orderStyles,
    /\.order-item__body p \{[\s\S]*?font-size: 13px;[\s\S]*?line-height: 1\.55;/,
  )
  assert.match(
    orderStyles,
    /\.order-item__actions \{[\s\S]*?grid-column: 1 \/ -1;/,
  )
  assert.match(
    orderStyles,
    /\.order-item__actions button \{[\s\S]*?min-height: 34px;/,
  )
  assert.match(
    orderStyles,
    /\.order-item__details \{[\s\S]*?white-space: pre-wrap;/,
  )
})

test('Order long details stay compact and expose a show-full-and-copy control', () => {
  assert.match(orderWorkspace, /const COMPACT_ORDER_DETAILS_LENGTH = 180/)
  assert.match(orderWorkspace, /const COMPACT_ORDER_DETAILS_LINES = 3/)
  assert.match(
    orderWorkspace,
    /function hasLongOrderDetails\(item\) \{[\s\S]*?details\.length > COMPACT_ORDER_DETAILS_LENGTH[\s\S]*?details\.split\(\/\\r\?\\n\/\)\.length > COMPACT_ORDER_DETAILS_LINES/,
  )
  assert.match(
    orderWorkspace,
    /function getCompactOrderDetails\(details\) \{[\s\S]*?slice\(0, COMPACT_ORDER_DETAILS_LINES\)[\s\S]*?slice\(0, COMPACT_ORDER_DETAILS_LENGTH\)[\s\S]*?\$\{preview\}\.\.\./,
  )
  assert.match(
    orderWorkspace,
    /function createOrderItemClipboardText\(item, orderedItems\) \{[\s\S]*?`Title: \$\{item\.title\}`[\s\S]*?`Details: \$\{item\.details\?\.trim\(\) \|\| 'No details'\}`/,
  )
  assert.match(orderItemCard, /const \[detailsExpanded, setDetailsExpanded\] = useState\(false\)/)
  assert.match(
    orderItemCard,
    /const details = getOrderDetails\(item\)[\s\S]*?const longDetails = hasLongOrderDetails\(item\)[\s\S]*?const visibleDetails = detailsExpanded \|\| !longDetails \? details : getCompactOrderDetails\(details\)/,
  )
  assert.match(
    orderItemCard,
    /className=\{`order-item__details \$\{detailsExpanded \? 'is-expanded' : ''\}`\} id=\{`order-item-details-\$\{item\.id\}`\}>\{visibleDetails\}/,
  )
  assert.match(orderItemCard, /<div className="order-item__detail-controls">/)
  assert.match(
    orderItemCard,
    /aria-expanded=\{detailsExpanded\}[\s\S]*?onClick=\{\(\) => setDetailsExpanded\(\(expanded\) => !expanded\)\}/,
  )
  assert.match(
    orderItemCard,
    /const handleShowAndCopy = async \(\) => \{[\s\S]*?setDetailsExpanded\(true\)[\s\S]*?copyOrderItemText\(createOrderItemClipboardText\(item, orderedItems\)\)[\s\S]*?onNotice\?\./,
  )
  assert.match(
    orderItemCard,
    /aria-label=\{`[^`]*(?:full details[^`]*(?:copy|clipboard)|(?:copy|clipboard)[^`]*full details)[^`]*\$\{item\.title\}[^`]*`\}[\s\S]*?onClick=\{handleShowAndCopy\}/i,
  )
  assert.match(orderStyles, /\.order-item__details \{[\s\S]*?-webkit-line-clamp: 3;/)
  assert.match(
    orderStyles,
    /\.order-item__details\.is-expanded[\s\S]*?-webkit-line-clamp: unset;[\s\S]*?overflow: visible;/,
  )
})

test('Order restores After as a first-class readable section', () => {
  assert.match(orderWorkspace, /\{ id: 'after', label: 'After'/)
  assert.match(orderWorkspace, /className={`order-lane order-lane--\$\{lane\.id\}`}/)
  assert.match(orderWorkspace, /onClick=\{\(\) => onAdd\(lane\.id\)\}/)
  assert.match(orderWorkspace, /onAdd=\{openCreate\}/)
  assert.match(orderWorkspace, /\{grouped\.map\(\(lane\) => \(/)
  assert.doesNotMatch(orderWorkspace, /order-lanes__secondary/)
  assert.doesNotMatch(orderWorkspace, /grouped\.slice\(1\)/)
  assert.match(orderStyles, /\.order-lane-nav \{[\s\S]*?display: grid;/)
  assert.match(
    orderStyles,
    /@media \(max-width: 1280px\) \{[\s\S]*?\.order-lanes \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/,
  )
})

test('shared workspace typography remains readable across every route', () => {
  assert.match(app, /className={`content-frame content-frame--\$\{route === 'order' \? 'order' : 'standard'\}`}/)
  assert.match(styles, /\.sidebar-row__label \{[\s\S]*?font-size: 14px;/)
  assert.match(styles, /\.task-section__heading \{[\s\S]*?font-size: 13px;/)
  assert.match(styles, /\.task-row__title \{[\s\S]*?font-size: 14px;/)
  assert.match(styles, /\.task-row__meta \{[\s\S]*?font-size: 11px;/)
  assert.match(styles, /\.task-row__details \{[\s\S]*?font-size: 11px;/)
  assert.match(styles, /\.note-list-item strong \{[\s\S]*?font-size: 14px;/)
  assert.match(styles, /\.note-list-item span \{[\s\S]*?font-size: 12px;/)
})

test('Order transfers expose Today and any explicit calendar date', () => {
  assert.match(orderWorkspace, /Schedule destination/)
  assert.match(orderWorkspace, />Today</)
  assert.match(orderWorkspace, />Tomorrow</)
  assert.match(orderWorkspace, />No date</)
  assert.match(orderWorkspace, /placeholder="e\.g\. today or 2026-12-31"/)
})

test('every Order lane exposes direct move and copy calendar actions', () => {
  assert.match(orderWorkspace, /const grouped = LANES\.map/)
  assert.match(orderWorkspace, /items: orderedItems\.filter\(\(item\) => item\.lane === lane\.id\)/)
  assert.match(orderWorkspace, /setDateTransferAction\('move'\)/)
  assert.match(orderWorkspace, /setDateTransferAction\('copy'\)/)
  assert.match(orderWorkspace, />Move to date</)
  assert.match(orderWorkspace, />Copy to date</)
  assert.match(orderWorkspace, /<DatePicker/)
  assert.match(orderWorkspace, /onChange=\{transferOrderItemToDate\}/)
  assert.match(
    orderWorkspace,
    /taskProjectId: null,[\s\S]*?taskSectionId: null,[\s\S]*?taskDueText: date/,
  )
  assert.match(orderStyles, /\.order-editor--date-transfer/)
  assert.match(orderStyles, /\.order-editor__calendar-transfer \.date-picker__day \{[\s\S]*?height: 48px;/)
  assert.match(orderStyles, /\.order-editor \{[\s\S]*?overflow-y: auto;[\s\S]*?scrollbar-gutter: stable;/)
})

test('shell styles include keyboard focus, mobile layout, and dark theme coverage', () => {
  assert.match(styles, /button:focus-visible/)
  // Root-cause pin: the shell dark rules are theme-agnostic ([data-theme])
  // because the runtime sets data-theme to the raw preference ("system" by
  // default), so [data-theme="dark"] guards never matched and light-theme
  // grey hover fills leaked through.
  // Round-3 law: the universal *:hover guard became a scoped rule (whole-document
  // * matching forced style recalcs while scrolling long lists).
  assert.doesNotMatch(styles, /\*:hover/)
  assert.match(styles, /:root:not\(\[data-theme="light"\]\) :is\(button, a, summary, label, li, tr, option, input, select, textarea/)
  assert.match(styles, /@media \(max-width: 720px\)/)
  assert.match(styles, /\.settings-grid/)
  assert.match(styles, /\.visually-hidden/)
  assert.match(styles, /\.journal-view/)
  assert.match(styles, /\.task-order-button/)
  assert.match(styles, /\.section-composer/)
  assert.match(styles, /\.section-order-button/)
  assert.match(styles, /\.section-add-task-button/)
  assert.match(styles, /background:\s*#d94f45/)
  assert.match(styles, /\.is-reordering/)
  assert.match(styles, /\.agent-connection/)
  assert.match(styles, /\.sidebar__sync--synced/)
  assert.match(styles, /\.app-shell\.sidebar-is-collapsed \.topbar/)
  assert.match(styles, /\.app-shell\.sidebar-is-collapsed \.topbar__brand > :not\(\.topbar__menu\)/)
  assert.match(styles, /\.main-content \{\s*grid-column: 1 \/ -1;/)
  assert.match(styles, /grid-template-columns: repeat\(4, minmax\(34px, 1fr\)\)/)
  assert.match(styles, /grid-template-rows: 44px 34px/)
  assert.match(styles, /\.global-search \{[\s\S]*?grid-column: 1 \/ -1;[\s\S]*?grid-row: 1;/)
  assert.match(styles, /\.topbar__controls \.agent-connection \{[\s\S]*?font-size: 0;/)
  assert.match(styles, /\.topbar__controls \.topbar__divider \{[\s\S]*?display: none;/)
  assert.match(styles, /\.main-content \{[\s\S]*?scroll-behavior: smooth;/)
  assert.match(styles, /\.sidebar \{[\s\S]*?min-height: 0;[\s\S]*?overflow: hidden;/)
  assert.match(styles, /\.shell-grid \{[\s\S]*?grid-template-rows: minmax\(0, 1fr\);/)
  assert.match(styles, /\.sidebar__scroll \{[\s\S]*?scrollbar-gutter: stable;/)
  assert.match(styles, /\.sidebar__scroll \{[\s\S]*?scrollbar-color: #74827f #111615;/)
  assert.match(styles, /\.sidebar__scroll::\-webkit-scrollbar \{[\s\S]*?width: 12px;/)
  assert.match(styles, /\.sidebar__scroll::\-webkit-scrollbar-thumb \{[\s\S]*?min-height: 52px;/)
  assert.match(styles, /\.view-header \{[\s\S]*?flex-wrap: wrap;/)
  assert.match(styles, /\.view-header__actions \{[\s\S]*?flex-wrap: wrap;[\s\S]*?max-width: 100%;/)
  assert.match(styles, /@media \(max-width: 1040px\) \{[\s\S]*?\.utility-panel \{[\s\S]*?display: none;/)
  assert.match(styles, /\.main-content,[\s\S]*?touch-action: pan-y;/)
  assert.match(styles, /orientation: landscape/)
  assert.match(styles, /\.journal-tabs/)
})

test('standalone Reminders avoids duplicate headings on older Android WebViews', () => {
  assert.match(
    reminderStyles,
    /\.reminder-planner--standalone \.reminder-planner__toolbar h2\s*\{[\s\S]*?position:\s*absolute[\s\S]*?clip-path:\s*inset\(50%\)/,
  )
  assert.match(
    reminderStyles,
    /@supports selector\(:has\(\*\)\)\s*\{[\s\S]*?\.content-frame:has\(> \.reminder-planner--standalone\) > \.view-header\s*\{[\s\S]*?display:\s*none[\s\S]*?\.reminder-planner--standalone \.reminder-planner__toolbar h2\s*\{[\s\S]*?position:\s*static/,
  )
})

test('native scrolling — the wheel is never hijacked (round 3)', () => {
  assert.doesNotMatch(main, /installSmoothWheelScrolling/)
  assert.match(scrollModule, /NEVER hijacks the wheel/)
  assert.match(scrollModule, /export function attachBoardScroll/)
  assert.match(scrollModule, /export function scrollToSection/)
})

test('transfer selects capture WebView values before scheduling state updates', () => {
  assert.match(taskEditor, /const orderLane = event\.currentTarget\.value;/)
  assert.doesNotMatch(taskEditor, /After which Order item\?/)
  assert.doesNotMatch(taskEditor, /Choose an Order item/)
  assert.doesNotMatch(taskEditor, /const orderRelationId =/)
  assert.match(taskEditor, /const projectId = event\.currentTarget\.value;/)
  assert.match(taskEditor, /const sectionId = event\.currentTarget\.value;/)
  assert.doesNotMatch(
    taskEditor,
    /setTransferTarget\(\(current\) => \(\{[\s\S]{0,240}event\.currentTarget\.value/,
  )
  assert.match(taskEditor, /const \[transferReady, setTransferReady\] = useState\(false\);/)
  assert.match(taskEditor, /function armTransferAction\(\)/)
  assert.match(taskEditor, /disabled=\{isSaving \|\| !transferReady\}/)
})

test('every task editor exposes direct calendar move and copy actions', () => {
  assert.match(taskEditor, /startTransfer\('moveToDate'\)/)
  assert.match(taskEditor, /startTransfer\('copyToDate'\)/)
  assert.match(taskEditor, /<DatePicker/)
  assert.match(taskEditor, /onChange=\{\(date\) => finishDateTransfer\(date\)\}/)
  assert.match(taskEditor, /task-editor__surface--date-transfer/)
})

// Phone navigation drawer: the scrim must never cover the drawer and must never
// blur it. Android WebView showed the drawer dimmed and blurred under the scrim
// when the two layers' stacking was inverted; these assertions keep both the
// geometry and the layer order locked so that cannot come back silently.
const cssWithoutComments = styles.replace(/\/\*[\s\S]*?\*\//g, '')
const cssRules = [...cssWithoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1].split(',').map((selector) => selector.replace(/\s+/g, ' ').trim()),
  body: match[2],
}))
const lastZIndexFor = (selector) =>
  cssRules
    .filter((rule) => rule.selectors.includes(selector) && /z-index:/.test(rule.body))
    .map((rule) => Number(rule.body.match(/z-index:\s*(\d+)/)[1]))
    .at(-1)

test('phone drawer and its scrim share one width and the scrim never covers the drawer', () => {
  assert.match(styles, /--daymark-drawer-width: min\(280px, 85vw\);/)
  assert.match(styles, /\.sidebar \{[^}]*width: var\(--daymark-drawer-width\);/)
  assert.match(styles, /\.sidebar-backdrop \{[^}]*left: var\(--daymark-drawer-width\);/)
})

test('phone drawer stacks strictly above its scrim', () => {
  const drawerZ = lastZIndexFor('.sidebar')
  const scrimZ = lastZIndexFor('.sidebar-backdrop')
  assert.ok(Number.isInteger(drawerZ) && Number.isInteger(scrimZ), 'drawer and scrim need explicit z-index')
  assert.ok(drawerZ > scrimZ, `drawer z-index ${drawerZ} must exceed scrim z-index ${scrimZ}`)
  assert.ok(drawerZ >= 20, 'drawer z-index must sit above page chrome on phones')
})

test('the navigation scrim is never blurred', () => {
  const scrimRules = cssRules.filter((rule) => rule.selectors.some((selector) => selector.endsWith('.sidebar-backdrop')))
  assert.ok(scrimRules.length >= 2, 'scrim rules should be present')
  for (const rule of scrimRules) {
    assert.doesNotMatch(rule.body, /backdrop-filter/, `scrim rule must not blur: ${rule.selectors.join(', ')}`)
  }
})
