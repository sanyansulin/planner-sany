import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// 1) Substitua pelos dados do seu projeto Supabase.
// Supabase > Project Settings > API
const SUPABASE_URL = 'https://umkspftltwqgktkpiedt.supabase.co/rest/v1/';
const SUPABASE_ANON_KEY = 'sb_publishable_hM7QWAXzPyz6PKXm-V2fVQ_LAJ5peYr';

const isConfigured = !SUPABASE_URL.includes('COLE_AQUI') && !SUPABASE_ANON_KEY.includes('COLE_AQUI');
const supabase = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const state = {
  session: null,
  user: null,
  pinUnlocked: sessionStorage.getItem('planner_pin_unlocked') === 'true',
  currentView: 'week',
  currentWeekStart: getMonday(new Date()),
  categories: [],
  tasks: [],
  draggedTaskId: null,
  liveTicker: null,
  sort: ['manual', 'none', 'none'],
  filters: {
    category: 'all',
    priority: 'all',
    status: 'all',
  },
};

const priorityWeight = { urgente: 4, alta: 3, media: 2, baixa: 1 };
const dayNames = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

init();

async function init() {
  $('#config-warning')?.classList.toggle('hidden', isConfigured);
  bindEvents();

  if (!isConfigured) {
    showScreen('auth-screen');
    return;
  }

  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  state.user = data.session?.user ?? null;

  if (!state.user) {
    showScreen('auth-screen');
    return;
  }

  if (!state.pinUnlocked) {
    showScreen('pin-screen');
    return;
  }

  await loadPlanner();
}

function bindEvents() {
  $('#auth-form')?.addEventListener('submit', handleLogin);
  $('#create-account')?.addEventListener('click', handleCreateAccount);
  $('#pin-form')?.addEventListener('submit', handlePin);
  $('#logout-from-pin')?.addEventListener('click', handleLogout);
  $('#logout')?.addEventListener('click', handleLogout);

  $('#new-task')?.addEventListener('click', () => openTaskDialog());
  $('#close-dialog')?.addEventListener('click', closeTaskDialog);
  $('#cancel-task')?.addEventListener('click', closeTaskDialog);
  $('#task-form')?.addEventListener('submit', saveTask);
  $('#delete-task')?.addEventListener('click', deleteCurrentTask);
  $('#task-estimated')?.addEventListener('change', toggleCustomEstimated);

  $('#prev-week')?.addEventListener('click', () => shiftWeek(-7));
  $('#next-week')?.addEventListener('click', () => shiftWeek(7));
  $('#today-btn')?.addEventListener('click', goToday);

  $$('.tab[data-view]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.view));
  });

  $('#toggle-sort')?.addEventListener('click', () => $('#sort-panel').classList.toggle('hidden'));
  $('#toggle-filters')?.addEventListener('click', () => $('#filters-panel').classList.toggle('hidden'));

  ['sort-1', 'sort-2', 'sort-3'].forEach((id, index) => {
    $(`#${id}`)?.addEventListener('change', (event) => {
      state.sort[index] = event.target.value;
      render();
    });
  });

  $('#filter-category')?.addEventListener('change', (event) => {
    state.filters.category = event.target.value;
    render();
  });
  $('#filter-priority')?.addEventListener('change', (event) => {
    state.filters.priority = event.target.value;
    render();
  });
  $('#filter-status')?.addEventListener('change', (event) => {
    state.filters.status = event.target.value;
    render();
  });
}

async function handleLogin(event) {
  event.preventDefault();
  if (!isConfigured) return toast('Configure o Supabase primeiro.');

  const email = $('#email').value.trim();
  const password = $('#password').value;
  setFormLoading('#auth-form', true);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  setFormLoading('#auth-form', false);

  if (error) return toast(error.message || 'Não foi possível entrar.');
  state.session = data.session;
  state.user = data.user;
  state.pinUnlocked = false;
  sessionStorage.removeItem('planner_pin_unlocked');
  showScreen('pin-screen');
}

async function handleCreateAccount() {
  if (!isConfigured) return toast('Configure o Supabase primeiro.');

  const email = $('#email').value.trim();
  const password = $('#password').value;
  if (!email || !password) return toast('Preencha e-mail e senha para criar a conta.');
  if (password.length < 6) return toast('Use uma senha com pelo menos 6 caracteres.');

  setFormLoading('#auth-form', true);
  const { data, error } = await supabase.auth.signUp({ email, password });
  setFormLoading('#auth-form', false);

  if (error) return toast(error.message || 'Não foi possível criar a conta.');
  if (!data.session) return toast('Conta criada. Confirme seu e-mail, se o Supabase solicitar.');

  state.session = data.session;
  state.user = data.user;
  state.pinUnlocked = false;
  sessionStorage.removeItem('planner_pin_unlocked');
  showScreen('pin-screen');
}

async function handlePin(event) {
  event.preventDefault();
  const pin = $('#pin').value.trim();
  setFormLoading('#pin-form', true);
  const { data, error } = await supabase.rpc('verify_pin', { pin_input: pin });
  setFormLoading('#pin-form', false);

  if (error) return toast('Erro ao verificar o PIN. Veja se o SQL foi executado no Supabase.');
  if (!data) return toast('PIN incorreto.');

  state.pinUnlocked = true;
  sessionStorage.setItem('planner_pin_unlocked', 'true');
  $('#pin').value = '';
  await loadPlanner();
}

async function handleLogout() {
  sessionStorage.removeItem('planner_pin_unlocked');
  state.pinUnlocked = false;
  if (supabase) await supabase.auth.signOut();
  state.session = null;
  state.user = null;
  state.tasks = [];
  state.categories = [];
  showScreen('auth-screen');
}

function showScreen(id) {
  ['auth-screen', 'pin-screen', 'planner-screen'].forEach((screenId) => {
    $(`#${screenId}`)?.classList.toggle('hidden', screenId !== id);
  });
}

async function loadPlanner() {
  showScreen('planner-screen');
  await Promise.all([loadCategories(), loadTasks()]);
  populateCategorySelects();
  startLiveTicker();
  render();
}

async function loadCategories() {
  const { data, error } = await supabase
    .from('categories')
    .select('*')
    .order('created_at', { ascending: true });

  if (error) return toast('Erro ao carregar categorias.');
  state.categories = data ?? [];
}

async function loadTasks() {
  const { data, error } = await supabase
    .from('tasks')
    .select('*, categories(id, name, color)')
    .order('task_date', { ascending: true })
    .order('sort_order', { ascending: true });

  if (error) return toast('Erro ao carregar tarefas.');
  state.tasks = data ?? [];
}

function populateCategorySelects() {
  const options = state.categories
    .map((cat) => `<option value="${cat.id}">${escapeHtml(cat.name)}</option>`)
    .join('');

  $('#task-category').innerHTML = options || '<option value="">Crie uma categoria no Supabase</option>';
  $('#filter-category').innerHTML = '<option value="all">Todas</option>' + options;
}

function render() {
  updateViewVisibility();
  renderWeekTitle();
  renderWeek();
  renderToday();
  renderCategories();
}

function updateViewVisibility() {
  $$('.tab[data-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.currentView);
  });
  $('#week-view').classList.toggle('hidden', state.currentView !== 'week');
  $('#today-view').classList.toggle('hidden', state.currentView !== 'today');
  $('#categories-view').classList.toggle('hidden', state.currentView !== 'categories');
}

function renderWeekTitle() {
  const start = state.currentWeekStart;
  const end = addDays(start, 6);
  $('#week-title').textContent = `${formatShortDate(start)} a ${formatShortDate(end)}`;

  const weekTasks = filteredTasks().filter((task) => isDateBetween(parseDate(task.task_date), start, end));
  const estimated = sum(weekTasks.map((task) => task.estimated_minutes));
  const realized = sum(weekTasks.map(totalRealizedMinutes));
  const done = weekTasks.filter((task) => task.status === 'finalizada').length;
  const pending = weekTasks.length - done;

  $('#week-summary').textContent = `${formatMinutes(estimated)} estimadas · ${formatMinutes(realized)} realizadas · ${pending} pendentes · ${done} finalizadas`;
}

function renderWeek() {
  const container = $('#week-view');
  container.innerHTML = '';

  for (let i = 0; i < 7; i++) {
    const date = addDays(state.currentWeekStart, i);
    const dateKey = toDateInputValue(date);
    const tasks = sortedTasks(filteredTasks().filter((task) => task.task_date === dateKey));
    container.appendChild(createDayColumn(date, dayNames[i], tasks));
  }
}

function renderToday() {
  const today = new Date();
  const dateKey = toDateInputValue(today);
  const tasks = sortedTasks(filteredTasks().filter((task) => task.task_date === dateKey));
  const container = $('#today-view');
  container.innerHTML = '';
  container.appendChild(createDayColumn(today, 'Hoje', tasks));
}

function renderCategories() {
  const container = $('#categories-view');
  container.innerHTML = '';
  const weekTasks = filteredTasks().filter((task) => isDateBetween(parseDate(task.task_date), state.currentWeekStart, addDays(state.currentWeekStart, 6)));

  state.categories.forEach((category) => {
    const tasks = weekTasks.filter((task) => task.category_id === category.id);
    const card = document.createElement('article');
    card.className = 'category-summary';
    card.style.setProperty('--cat-color', category.color);
    card.innerHTML = `
      <h3>${escapeHtml(category.name)}</h3>
      <p class="summary-line">Resumo da semana atual</p>
      <div class="category-summary-grid">
        ${summaryBox('Estimadas', formatMinutes(sum(tasks.map((task) => task.estimated_minutes))))}
        ${summaryBox('Realizadas', formatMinutes(sum(tasks.map(totalRealizedMinutes))))}
        ${summaryBox('Pendentes', String(tasks.filter((task) => task.status !== 'finalizada').length))}
        ${summaryBox('Finalizadas', String(tasks.filter((task) => task.status === 'finalizada').length))}
      </div>
    `;
    container.appendChild(card);
  });
}

function createDayColumn(date, name, tasks) {
  const dateKey = toDateInputValue(date);
  const column = document.createElement('article');
  column.className = 'day-column';
  column.dataset.date = dateKey;

  column.addEventListener('dragover', (event) => {
    event.preventDefault();
    column.classList.add('drag-over');
  });
  column.addEventListener('dragleave', () => column.classList.remove('drag-over'));
  column.addEventListener('drop', async (event) => {
    event.preventDefault();
    column.classList.remove('drag-over');
    if (!state.draggedTaskId) return;
    await moveTaskToDate(state.draggedTaskId, dateKey);
  });

  const estimated = sum(tasks.map((task) => task.estimated_minutes));
  const realized = sum(tasks.map(totalRealizedMinutes));
  const done = tasks.filter((task) => task.status === 'finalizada').length;
  const pending = tasks.length - done;

  const categoryRows = categorySummaryRows(tasks);

  column.innerHTML = `
    <div class="day-header">
      <div class="day-title-row">
        <div class="day-name">${escapeHtml(name)}</div>
        <div class="day-date">${formatShortDate(date)}</div>
      </div>
      <div class="day-stats">
        ${statPill('Estimadas', formatMinutes(estimated))}
        ${statPill('Realizadas', formatMinutes(realized))}
        ${statPill('Pendentes', String(pending))}
        ${statPill('Finalizadas', String(done))}
      </div>
      <div class="category-mini">${categoryRows || '<span>Sem horas por categoria.</span>'}</div>
    </div>
    <div class="task-list"></div>
  `;

  const list = column.querySelector('.task-list');
  if (!tasks.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-day';
    empty.textContent = 'Arraste tarefas para cá ou crie uma nova tarefa.';
    list.appendChild(empty);
  } else {
    tasks.forEach((task) => list.appendChild(createTaskCard(task)));
  }

  return column;
}

function createTaskCard(task) {
  const category = task.categories || state.categories.find((cat) => cat.id === task.category_id) || {};
  const realized = totalRealizedMinutes(task);
  const card = document.createElement('article');
  card.className = 'task-card';
  card.draggable = true;
  card.dataset.taskId = task.id;
  card.style.setProperty('--cat-color', category.color || '#D8C3A5');

  card.addEventListener('dragstart', (event) => {
    state.draggedTaskId = task.id;
    card.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', task.id);
    event.dataTransfer.setDragImage(card, 18, 18);
  });
  card.addEventListener('dragend', () => {
    state.draggedTaskId = null;
    card.classList.remove('dragging');
  });
  card.addEventListener('dragover', (event) => event.preventDefault());
  card.addEventListener('drop', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const targetId = card.dataset.taskId;
    if (!state.draggedTaskId || state.draggedTaskId === targetId) return;
    await reorderBefore(state.draggedTaskId, targetId);
  });

  const titleClass = task.status === 'finalizada' ? 'task-title done' : 'task-title';
  const fixedTime = task.scheduled_time ? `<span class="badge">${task.scheduled_time.slice(0,5)}</span>` : '';
  const actionButtons = getActionButtons(task);

  card.innerHTML = `
    <div class="${titleClass}">${escapeHtml(task.title)}</div>
    <div class="task-meta">
      <span class="badge category"><span class="status-dot"></span>${escapeHtml(category.name || 'Sem categoria')}</span>
      <span class="badge">${priorityLabel(task.priority)}</span>
      <span class="badge">${statusLabel(task.status)}</span>
      ${fixedTime}
    </div>
    <div class="task-times">
      <div class="task-time-box">Estimado<strong>${formatMinutes(task.estimated_minutes)}</strong></div>
      <div class="task-time-box">Realizado<strong>${formatMinutes(realized)}</strong></div>
    </div>
    <div class="task-actions">
      ${actionButtons}
      <button class="ghost" data-action="edit" type="button">Abrir</button>
    </div>
  `;

  card.querySelectorAll('button[data-action]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      handleTaskAction(task, button.dataset.action);
    });
  });

  return card;
}

function getActionButtons(task) {
  if (task.status === 'finalizada') return '';
  if (task.status === 'em_andamento') {
    return `
      <button class="ghost" data-action="pause" type="button">Pausar</button>
      <button class="primary" data-action="finish" type="button">Finalizar</button>
    `;
  }
  return `
    <button class="ghost" data-action="start" type="button">Iniciar</button>
    <button class="primary" data-action="finish" type="button">Finalizar</button>
  `;
}

async function handleTaskAction(task, action) {
  if (action === 'edit') return openTaskDialog(task);
  if (action === 'start') return startTask(task);
  if (action === 'pause') return pauseTask(task);
  if (action === 'finish') return finishTask(task);
}

async function startTask(task) {
  const now = new Date().toISOString();

  const { error: sessionError } = await supabase.from('time_sessions').insert({
    user_id: state.user.id,
    task_id: task.id,
    started_at: now,
    status: 'aberta',
  });
  if (sessionError) return toast('Erro ao iniciar sessão de tempo.');

  const { error } = await supabase
    .from('tasks')
    .update({ status: 'em_andamento', active_started_at: now })
    .eq('id', task.id);

  if (error) return toast('Erro ao iniciar tarefa.');
  toast('Tarefa iniciada.');
  await loadTasks();
  render();
}

async function pauseTask(task) {
  const duration = activeDurationMinutes(task);
  const now = new Date().toISOString();

  const openSession = await getOpenSession(task.id);
  if (openSession) {
    await supabase
      .from('time_sessions')
      .update({ ended_at: now, duration_minutes: duration, status: 'fechada' })
      .eq('id', openSession.id);
  }

  const { error } = await supabase
    .from('tasks')
    .update({
      status: 'pausada',
      active_started_at: null,
      spent_minutes: Number(task.spent_minutes || 0) + duration,
    })
    .eq('id', task.id);

  if (error) return toast('Erro ao pausar tarefa.');
  toast('Tarefa pausada.');
  await loadTasks();
  render();
}

async function finishTask(task) {
  let additional = 0;
  const now = new Date().toISOString();
  if (task.status === 'em_andamento') additional = activeDurationMinutes(task);

  const openSession = await getOpenSession(task.id);
  if (openSession) {
    await supabase
      .from('time_sessions')
      .update({ ended_at: now, duration_minutes: additional, status: 'fechada' })
      .eq('id', openSession.id);
  }

  const { error } = await supabase
    .from('tasks')
    .update({
      status: 'finalizada',
      active_started_at: null,
      completed_at: now,
      spent_minutes: Number(task.spent_minutes || 0) + additional,
    })
    .eq('id', task.id);

  if (error) return toast('Erro ao finalizar tarefa.');
  toast('Tarefa finalizada.');
  await loadTasks();
  render();
}

async function getOpenSession(taskId) {
  const { data } = await supabase
    .from('time_sessions')
    .select('*')
    .eq('task_id', taskId)
    .eq('status', 'aberta')
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

async function moveTaskToDate(taskId, dateKey) {
  const tasksInDay = state.tasks.filter((task) => task.task_date === dateKey);
  const nextOrder = Math.max(0, ...tasksInDay.map((task) => Number(task.sort_order || 0))) + 1;
  const { error } = await supabase
    .from('tasks')
    .update({ task_date: dateKey, sort_order: nextOrder })
    .eq('id', taskId);
  if (error) return toast('Não foi possível mover a tarefa.');
  await loadTasks();
  render();
}

async function reorderBefore(draggedId, targetId) {
  const dragged = state.tasks.find((task) => task.id === draggedId);
  const target = state.tasks.find((task) => task.id === targetId);
  if (!dragged || !target) return;

  const newOrder = Number(target.sort_order || 0) - 0.1;
  const { error } = await supabase
    .from('tasks')
    .update({ task_date: target.task_date, sort_order: newOrder })
    .eq('id', dragged.id);

  if (error) return toast('Não foi possível reordenar.');
  await loadTasks();
  render();
}

function openTaskDialog(task = null) {
  const dialog = $('#task-dialog');
  $('#dialog-title').textContent = task ? 'Editar tarefa' : 'Nova tarefa';
  $('#delete-task').classList.toggle('hidden', !task);
  $('#task-id').value = task?.id || '';
  $('#task-title').value = task?.title || '';
  $('#task-description').value = task?.description || '';
  $('#task-date').value = task?.task_date || toDateInputValue(new Date());
  $('#task-time').value = task?.scheduled_time?.slice(0,5) || '';
  $('#task-category').value = task?.category_id || state.categories[0]?.id || '';
  $('#task-priority').value = task?.priority || 'media';
  $('#task-status').value = task?.status || 'pendente';
  $('#task-recurrence').value = task?.recurrence || 'nao_repetir';
  $('#manual-start').value = toDatetimeLocal(task?.manual_start_at);
  $('#manual-end').value = toDatetimeLocal(task?.manual_end_at);
  $('#manual-minutes').value = task?.manual_minutes || 0;
  $('#sort-order').value = task?.sort_order || 0;
  $('#task-notes').value = task?.notes || '';

  const estimated = Number(task?.estimated_minutes || 30);
  const preset = [15,30,45,60,90,120,180].includes(estimated) ? String(estimated) : 'custom';
  $('#task-estimated').value = preset;
  $('#custom-estimated').value = preset === 'custom' ? estimated : '';
  toggleCustomEstimated();

  dialog.showModal();
}

function closeTaskDialog() {
  $('#task-dialog').close();
}

async function saveTask(event) {
  event.preventDefault();
  const id = $('#task-id').value;
  const estimatedValue = $('#task-estimated').value;
  const estimated = estimatedValue === 'custom'
    ? Number($('#custom-estimated').value || 0)
    : Number(estimatedValue);

  const manualStartValue = $('#manual-start').value;
  const manualEndValue = $('#manual-end').value;
  const computedManual = manualStartValue && manualEndValue
    ? Math.max(0, Math.ceil((new Date(manualEndValue) - new Date(manualStartValue)) / 60000))
    : Number($('#manual-minutes').value || 0);

  const payload = {
    user_id: state.user.id,
    title: $('#task-title').value.trim(),
    description: $('#task-description').value.trim() || null,
    task_date: $('#task-date').value,
    scheduled_time: $('#task-time').value || null,
    category_id: $('#task-category').value || null,
    priority: $('#task-priority').value,
    estimated_minutes: estimated,
    manual_start_at: manualStartValue ? new Date(manualStartValue).toISOString() : null,
    manual_end_at: manualEndValue ? new Date(manualEndValue).toISOString() : null,
    manual_minutes: computedManual,
    status: $('#task-status').value,
    recurrence: $('#task-recurrence').value,
    sort_order: Number($('#sort-order').value || 0),
    notes: $('#task-notes').value.trim() || null,
    completed_at: $('#task-status').value === 'finalizada' ? new Date().toISOString() : null,
  };

  if (!payload.title) return toast('Informe o título da tarefa.');
  if (!payload.category_id) return toast('Escolha uma categoria.');

  const query = id
    ? supabase.from('tasks').update(payload).eq('id', id)
    : supabase.from('tasks').insert(payload);

  const { error } = await query;
  if (error) return toast('Erro ao salvar tarefa.');

  closeTaskDialog();
  toast(id ? 'Tarefa atualizada.' : 'Tarefa criada.');
  await loadTasks();
  render();
}

async function deleteCurrentTask() {
  const id = $('#task-id').value;
  if (!id) return;
  const sure = confirm('Deseja excluir esta tarefa?');
  if (!sure) return;

  const { error } = await supabase.from('tasks').delete().eq('id', id);
  if (error) return toast('Erro ao excluir tarefa.');
  closeTaskDialog();
  toast('Tarefa excluída.');
  await loadTasks();
  render();
}

function toggleCustomEstimated() {
  const isCustom = $('#task-estimated').value === 'custom';
  $('#custom-estimated-wrap').classList.toggle('hidden', !isCustom);
  $('#custom-estimated').required = isCustom;
}

function setView(view) {
  state.currentView = view;
  render();
}

function shiftWeek(days) {
  state.currentWeekStart = addDays(state.currentWeekStart, days);
  render();
}

function goToday() {
  state.currentWeekStart = getMonday(new Date());
  state.currentView = 'today';
  render();
}

function filteredTasks() {
  const today = toDateInputValue(new Date());
  return state.tasks.filter((task) => {
    if (state.filters.category !== 'all' && task.category_id !== state.filters.category) return false;
    if (state.filters.priority !== 'all' && task.priority !== state.filters.priority) return false;
    if (state.filters.status === 'atrasadas') return task.task_date < today && task.status !== 'finalizada';
    if (state.filters.status !== 'all' && task.status !== state.filters.status) return false;
    return true;
  });
}

function sortedTasks(tasks) {
  const criteria = state.sort.filter((item) => item && item !== 'none');
  return [...tasks].sort((a, b) => {
    for (const criterion of criteria) {
      const value = compareByCriterion(a, b, criterion);
      if (value !== 0) return value;
    }
    return compareByCriterion(a, b, 'manual') || compareByCriterion(a, b, 'time');
  });
}

function compareByCriterion(a, b, criterion) {
  if (criterion === 'manual') return Number(a.sort_order || 0) - Number(b.sort_order || 0);
  if (criterion === 'category') return (a.categories?.name || '').localeCompare(b.categories?.name || '');
  if (criterion === 'priority') return (priorityWeight[b.priority] || 0) - (priorityWeight[a.priority] || 0);
  if (criterion === 'time') return (a.scheduled_time || '99:99').localeCompare(b.scheduled_time || '99:99');
  if (criterion === 'estimated') return Number(a.estimated_minutes || 0) - Number(b.estimated_minutes || 0);
  if (criterion === 'shortest') return Number(a.estimated_minutes || 0) - Number(b.estimated_minutes || 0);
  if (criterion === 'longest') return Number(b.estimated_minutes || 0) - Number(a.estimated_minutes || 0);
  if (criterion === 'unfinished') return Number(a.status === 'finalizada') - Number(b.status === 'finalizada');
  return 0;
}

function categorySummaryRows(tasks) {
  const map = new Map();
  tasks.forEach((task) => {
    const category = task.categories || state.categories.find((cat) => cat.id === task.category_id);
    const name = category?.name || 'Sem categoria';
    const current = map.get(name) || { estimated: 0, realized: 0 };
    current.estimated += Number(task.estimated_minutes || 0);
    current.realized += totalRealizedMinutes(task);
    map.set(name, current);
  });

  return [...map.entries()].map(([name, values]) => `
    <div class="category-mini-item">
      <span>${escapeHtml(name)}</span>
      <strong>${formatMinutes(values.realized)} / ${formatMinutes(values.estimated)}</strong>
    </div>
  `).join('');
}

function totalRealizedMinutes(task) {
  return Number(task.spent_minutes || 0) + Number(task.manual_minutes || 0) + liveMinutes(task);
}

function liveMinutes(task) {
  if (task.status !== 'em_andamento' || !task.active_started_at) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(task.active_started_at).getTime()) / 60000));
}

function activeDurationMinutes(task) {
  if (!task.active_started_at) return 0;
  return Math.max(0, Math.ceil((Date.now() - new Date(task.active_started_at).getTime()) / 60000));
}

function startLiveTicker() {
  if (state.liveTicker) clearInterval(state.liveTicker);
  state.liveTicker = setInterval(() => {
    if (state.tasks.some((task) => task.status === 'em_andamento')) render();
  }, 60000);
}

function statPill(label, value) {
  return `<div class="stat-pill">${label}<strong>${value}</strong></div>`;
}

function summaryBox(label, value) {
  return `<div class="stat-pill">${label}<strong>${value}</strong></div>`;
}

function setFormLoading(selector, isLoading) {
  const form = $(selector);
  if (!form) return;
  form.querySelectorAll('button, input').forEach((el) => { el.disabled = isLoading; });
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3200);
}

function getMonday(date) {
  const d = new Date(date);
  d.setHours(0,0,0,0);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDays(date, amount) {
  const d = new Date(date);
  d.setDate(d.getDate() + amount);
  return d;
}

function parseDate(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function isDateBetween(date, start, end) {
  const d = new Date(date); d.setHours(0,0,0,0);
  const s = new Date(start); s.setHours(0,0,0,0);
  const e = new Date(end); e.setHours(0,0,0,0);
  return d >= s && d <= e;
}

function toDateInputValue(date) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toDatetimeLocal(value) {
  if (!value) return '';
  const d = new Date(value);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = String(d.getHours()).padStart(2, '0');
  const minute = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

function formatShortDate(date) {
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(date);
}

function formatMinutes(minutes) {
  const total = Number(minutes || 0);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h${String(m).padStart(2, '0')}`;
  if (h) return `${h}h`;
  return `${m}min`;
}

function priorityLabel(value) {
  return ({ baixa: 'Baixa', media: 'Média', alta: 'Alta', urgente: 'Urgente' })[value] || value;
}

function statusLabel(value) {
  return ({ pendente: 'Pendente', em_andamento: 'Em andamento', pausada: 'Pausada', finalizada: 'Finalizada' })[value] || value;
}

function sum(values) {
  return values.reduce((acc, value) => acc + Number(value || 0), 0);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
