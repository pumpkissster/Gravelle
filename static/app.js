/* Gravelle — a private library with no build step or external dependencies. */
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const boardControls = window.GravelleBoardControls;
  const createActionButton = boardControls?.createActionButton;
  boardControls?.mountActionButtons?.(document);
  // Replace the editable fields before forms capture their DOM references.
  if (boardControls?.mountTextField) {
    boardControls.mountTextField($('#page-input'));
    const fields = $$('#login-form input, dialog input:not([type]), dialog input[type="text"], dialog input[type="password"], dialog textarea');
    for (const field of fields) {
      if (field.id !== 'release-date-text' && !field.readOnly) boardControls.mountTextField(field);
    }
  }
  const metadataCover = $('#metadata-cover');
  boardControls?.mountNumberField?.(metadataCover, '封面页码');
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const defaultPrefs = { fit: 'height', theme: 'dark' };
  const Model = window.GravelleReaderModel;
  const End = window.GravelleReaderEnd;
  const Performance = window.GravellePerformance;
  const Avatars = window.GravelleAvatars;
  const Users = window.GravelleUsers;
  const Batch = window.GravelleBatchSelection;
  const Routes = window.GravellePageRouter;
  const Catalog = window.GravelleCatalog;
  const Messages = window.GravelleMessageCenter;
  const accountMenu = window.GravelleAccountMenu.mount($('#account-menu-host'), {
    onMessages: () => {
      navigate('messages');
      if (state.view === 'messages') $('#library-title').focus({ preventScroll: true });
    },
    onSettings: () => navigate('settings'),
    onLogout: async () => {
      try { await flushProgress(true); state.session = await post('/api/logout', {}); handleUnauthorized(); $('#login-error').hidden = true; }
      catch (error) { if (error.status !== 401) toast(error.message); }
    },
  }, Avatars.DEFAULT_AVATAR);
  const routing = { current: Routes.parse(location.hash), ready: false, restoring: false, generation: 0 };
  let listPositions = null;
  let listRestoration = null;
  let listPositionTimer;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let activeUser = null;
  let authGeneration = 0;
  const userManagement = { users: [], libraries: [], loaded: false, loading: false, error: false, updatedAt: 0, request: 0, busy: false, generation: 0 };
  const visibleLibraries = { libraries: [], loaded: false, generation: 0 };
  let profileFormGeneration = 0;
  const selection = { enabled: false, ids: new Set(), busy: false, revision: 0 };
  let libraryOrderDraft = null;
  let libraryScanOption = null;
  const batchModels = { ids: [], selected: new Set(), context: null, generation: 0, busy: false };
  const avatarEdits = {};
  let modelMutationBusy = false;
  let renderedLibraryData = '';
  let catalogSearch = null;
  const catalogCards = Catalog.createKeyedList({ create: makeCatalogItem, update: updateCatalogItem });
  const catalogLoader = Catalog.createLoader(api);
  const catalogPaging = { page: 0, signature: '', revealed: 0 };
  const catalogFlow = { observer: null, epoch: 0, books: [], batchSize: 12, layout: null, drawnLayout: null, drawnWindow: '', indices: new Map(), frame: 0, anchor: null, resizing: false, resizeAnchor: null };
  const chapterPaging = { page: 0, signature: '' };
  const modeLabels = { single: '单页', double: '双页', webtoon: '条漫' };
  const allowedPrefs = { mode: ['single', 'double', 'webtoon'], direction: ['ltr', 'rtl', 'ttb'], fit: ['height', 'width'], theme: ['dark', 'light'] };
  const state = { session: null, books: [], scanning: false, lastScan: null, scanErrors: [], filter: 'all', query: '', searchMedia: '', series: '', sort: 'added', loading: true, loaded: false, poll: null, refreshPromise: null, libraryError: null, libraries: [], libraryId: '', rootPath: '/library', view: 'home', models: [], bookmarks: [], modelId: '', detailBook: null, editingBook: null, selectedModels: new Set(), editingModel: null, bookmarkTarget: null, editingLibrary: null, directoryPath: '', prefs: { mode: 'single', direction: 'ltr', ...readPrefs() } };
  const reader = { open: false, book: null, index: 0, token: 0, epoch: 0, observer: null, rows: [], visible: new Set(), frame: 0, restoring: null, preloads: [], loadedPage: null, lastVisible: null, saveTimer: null, pending: null, saveChains: new Map(), settingsChains: new Map(), saveSeq: 0, noticeType: '', suppressClickUntil: 0, sizes: [], spreads: [], effective: 'single', chromeTimer: null, turnAnimations: [], scrollJumpBehavior: 'instant' };
  const readerBars = $$('.reader-toolbar, .reader-footer', $('#reader'));
  const readerBarHover = Model.trackReaderBarHover(readerBars, scheduleReaderChrome);
  let toastTimer;
  let settingsAccessRequest = null;
  let settingsAccessReadAt = 0;
  let settingsAccessGeneration = 0;
  let settingsUpdateRequest = null;
  let settingsUpdateGeneration = 0;
  let settingsLayout = null;
  let transcodingUI = null;
  let imageSearchUI = null;
  let imageSearchSettings = null;
  let cacheManagementUI = null;
  let sharingUI = null;
  let sharingSettings = null;
  let networkSettingsUI = null;
  let storageUI = null;
  let networkSettings = null;
  let libraryCoverBusy = false;
  let libraryCoverRequest = 0;
  let searchMode = 'text';
  const messageState = { inbox: null, scan: [], optimization: null, request: null, timer: null, rendered: '', taskRuns: null, taskCards: [] };
  let scanEventSource = null;
  let scanRefreshTimer = null;
  state.settingsSection = '';
  state.settingsTab = '';
  reader.pageCache = Performance.createCache(Performance.get().imageCacheLimit, entry => entry.cancel?.(), { byteLimit: Performance.get().imageCacheMemoryMB * 1024 * 1024 });
  reader.pdfUpgrades = new Map();
  reader.scrollRetained = Catalog.createRetainedPages();
  const librarySorts = readLibrarySorts();
  reader.endOverlay = null;
  reader.endSequence = null;
  reader.endBoundaryAt = 0;
  reader.lastWheelAt = 0;
  reader.wheelPager = Model.createWheelPager();

  const isAdmin = () => Users.isAdmin(state.session?.user);
  const can = permission => Users.can(state.session?.user, permission);
  function requireAccess(permission = 'admin') {
    const allowed = permission === 'admin' ? isAdmin() : can(permission);
    if (!allowed) toast('当前账号没有此操作的权限。');
    return allowed;
  }
  function stored(name, legacyName) {
    try { return Users.readPreference(localStorage, name, activeUser, legacyName); }
    catch (_) { return null; }
  }
  function storePreference(name, value) {
    try { if (activeUser) localStorage.setItem(Users.storageKey(name, activeUser), value); } catch (_) { /* Optional device preference. */ }
  }
  function activateAccount(user) {
    if (String(activeUser?.id ?? '') === String(user?.id ?? '')) { activeUser = user || null; return; }
    cancelListRestoration(); clearTimeout(listPositionTimer);
    let sessionStore; try { sessionStore = window.sessionStorage; } catch (_) { /* Navigation still works without browser storage. */ }
    listPositions = user ? window.GravelleListState.createStore({ storage: sessionStore, accountId: user.id }) : null;
    routing.ready = false; routing.restoring = false; routing.generation += 1;
    authGeneration += 1;
    catalogSearch?.cancel(); catalogLoader.reset();
    reader.pending = null; clearTimeout(reader.saveTimer);
    if (reader.open) closeReader(false);
    sharingUI?.reset();
    networkSettingsUI?.reset();
    storageUI?.reset();
    ['library-dialog', 'book-detail', 'metadata-dialog', 'model-dialog', 'bookmark-dialog', 'profile-dialog', 'remove-dialog', 'user-dialog', 'users-dialog', 'batch-model-dialog', 'sidebar-display-dialog'].forEach(id => { if ($('#' + id).open) $('#' + id).close(); });
    reader.saveChains.clear(); reader.settingsChains.clear(); reader.pageCache.clear();
    clearTimeout(state.poll); state.poll = null; state.refreshPromise = null;
    stopCatalogFlow(); resetSelection(); selection.busy = false;
    transcodingUI?.reset();
    imageSearchUI?.reset(); searchMode = 'text'; state.searchMedia = '';
    cacheManagementUI?.reset(); libraryCoverRequest += 1; libraryCoverBusy = false;
    resetMessages();
    state.books = []; state.libraries = []; state.models = []; state.bookmarks = [];
    state.loaded = false; state.loading = true; state.scanning = false; state.scanErrors = []; state.libraryError = null; state.lastScan = null; state.rootPath = '/library';
    state.view = 'home'; state.libraryId = ''; state.modelId = ''; state.query = ''; state.series = ''; state.sort = 'added'; state.settingsSection = ''; state.settingsTab = '';
    state.detailBook = null; state.editingBook = null; state.editingModel = null; state.editingLibrary = null; state.selectedModels.clear(); state.bookmarkTarget = null; state.directoryPath = '';
    $('#search').value = $('#library-name-search').value = ''; $('#sort').value = 'added';
    metadataModelPicker.clear();
    ['book-grid', 'library-tiles', 'library-nav', 'magazine-nav', 'continue-card', 'models-grid', 'bookmark-list', 'detail-content'].forEach(id => $('#' + id).replaceChildren());
    for (const id of ['home-library-tiles', 'home-magazine-tiles']) {
      const grid = $('#' + id);
      if (grid.renderCarousel) grid.renderCarousel.unmount();
      else grid.replaceChildren();
      grid.renderCarousel = null;
      grid.libraryCards = null;
    }
    catalogCards.clear();
    Object.assign(catalogFlow, { books: [], indices: new Map(), layout: null, drawnLayout: null, drawnWindow: '', anchor: null });
    userManagement.generation += 1; Object.assign(userManagement, { users: [], libraries: [], loaded: false, loading: false, error: false, updatedAt: 0, request: 0, busy: false });
    $('#users-list').replaceChildren(); $('#users-status').textContent = '';
    visibleLibraries.generation += 1; Object.assign(visibleLibraries, { libraries: [], loaded: false });
    activeUser = user || null;
    let messageStorage;
    try { messageStorage = window.localStorage; } catch (_) { /* Dismissals can still work until reload. */ }
    if (activeUser) messageState.inbox = Messages.createInbox({ storage: messageStorage, key: Users.storageKey('dismissed-messages', activeUser) });
    state.prefs = { mode: 'single', direction: 'ltr', ...readPrefs() };
    librarySorts.clear(); readLibrarySorts().forEach((value, key) => librarySorts.set(key, value));
    applyInterfaceTheme(interfaceTheme());
    applySidebarPreferences();
    homePreferences = displayPreferences(homeSectionIds, homeSectionIds, readDisplayPreferences('home-sections'));
    Performance.setUser(activeUser);
    catalogPaging.signature = ''; chapterPaging.signature = ''; renderedLibraryData = '';
  }

  function readLibrarySorts() {
    try {
      const saved = JSON.parse(stored('library-sorts', 'sumi-library-sorts') || '{}');
      return new Map(Object.entries(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}).map(([id, sort]) => [id, End.normalizeSort(sort)]));
    } catch (_) { return new Map(); }
  }
  function librarySort(id) { return librarySorts.get(String(id)) || 'added'; }
  function saveLibrarySort(id, sort) {
    librarySorts.set(String(id), End.normalizeSort(sort));
    storePreference('library-sorts', JSON.stringify(Object.fromEntries(librarySorts)));
  }

  function interfaceTheme() {
    try { return stored('interface-theme', 'sumi-interface-theme') === 'light' ? 'light' : 'dark'; }
    catch (_) { return 'dark'; }
  }
  function applyInterfaceTheme(theme) {
    const value = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.interfaceTheme = value;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', value === 'light' ? '#f7f7f7' : '#121212');
    storePreference('interface-theme', value);
  }
  applyInterfaceTheme(interfaceTheme());

  function node(tag, className, content) {
    if (tag === 'button' && createActionButton) {
      const button = createActionButton(className, content);
      if (button) return button;
    }
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = String(content);
    return element;
  }

  function joinDistinctText(parts, separator = ' · ') {
    const seen = new Set();
    return parts.map(value => String(value || '').trim()).filter(value => {
      const key = value.normalize('NFKC').toLocaleLowerCase('zh-CN');
      if (!value || seen.has(key)) return false;
      seen.add(key); return true;
    }).join(separator);
  }

  function icon(name) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    element.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    element.append(use);
    return element;
  }

  function readPrefs() {
    let saved = {};
    try { saved = JSON.parse(stored('preferences', 'sumi-preferences') || '{}') || {}; } catch (_) { /* Storage may be disabled. */ }
    const prefs = { ...defaultPrefs };
    Object.keys(defaultPrefs).forEach(key => { if (allowedPrefs[key].includes(saved[key])) prefs[key] = saved[key]; });
    return prefs;
  }

  function savePref(key, value) {
    if (!allowedPrefs[key]?.includes(value)) return;
    state.prefs[key] = value;
    storePreference('preferences', JSON.stringify(Object.fromEntries(Object.keys(defaultPrefs).map(key => [key, state.prefs[key]]))));
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function api(path, options = {}) {
    const generation = authGeneration;
    let response;
    try {
      response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
    } catch (error) { if (error.name === 'AbortError') throw error; throw new ApiError('无法连接媒体库，请检查服务端或网络连接。', 0); }
    let data;
    try { data = await response.json(); } catch (_) { data = {}; }
    if (generation !== authGeneration) throw new ApiError('账户已切换。', 401);
    if (!response.ok) {
      if (response.status === 401 && !['/api/login', '/api/register', '/api/profile'].includes(path)) handleUnauthorized();
      throw new ApiError(typeof data.error === 'string' ? data.error : (data.error?.message || data.message || `请求失败（${response.status}）`), response.status);
    }
    return data;
  }

  const post = (path, data, options = {}) => api(path, { method: 'POST', body: JSON.stringify(data), ...options });
  storageUI = window.GravelleWebDAV.create({ api, post, node, isAdmin, toast, boardControls });
  networkSettings = node('section'); networkSettings.id = 'network-settings'; networkSettings.hidden = true;
  networkSettingsUI = window.GravelleNetworkSettingsUI.create({ host: networkSettings, api, post, isAdmin, toast, createActionButton, mountTextField: boardControls?.mountTextField, mountFileUpload: boardControls?.mountFileUpload, mountSwitch: boardControls?.mountSwitch, onSaved: () => { settingsAccessGeneration++; settingsAccessReadAt = 0; settingsAccessRequest = null; } });
  sharingSettings = node('section'); sharingSettings.id = 'sharing-settings'; sharingSettings.hidden = true;
  sharingUI = window.GravelleSharingUI.create({ api, post, isAdmin, toast, boardControls: window.GravelleBoardControls, managementHost: sharingSettings, getNetworkSettings: () => networkSettingsUI.getSettings(true) });
  Performance.configureServer({ api, post, isAdmin, createActionButton, mountNumberField: boardControls?.mountNumberField });
  const bookUrl = id => '/api/books/' + encodeURIComponent(id);
  const pageUrl = (book, index, width = 1600) => Model.pageSource(typeof book === 'object' ? book : { id: book }, index, width);

  function toast(message) {
    const element = $('#toast');
    if (window.GravelleBoardControls) return window.GravelleBoardControls.showToast(element, message);
    element.textContent = message;
    element.hidden = false;
    if (typeof element.showPopover === 'function' && typeof element.hidePopover === 'function') {
      try {
        element.setAttribute('popover', 'manual');
        if (element.matches(':popover-open')) element.hidePopover();
        element.showPopover();
      } catch (_) {
        element.removeAttribute('popover');
      }
    } else {
      element.removeAttribute('popover');
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (typeof element.hidePopover === 'function') {
        try { element.hidePopover(); } catch (_) {}
      }
      element.hidden = true;
    }, 3800);
  }

  function handleUnauthorized() {
    clearTimeout(state.poll);
    if (reader.open) closeReader(false);
    sharingUI?.reset();
    state.session = { ...state.session, authenticated: false, user: null };
    showLogin();
    $('#login-error').textContent = '登录已失效，请重新登录。'; $('#login-error').hidden = false;
  }

  function showLogin() {
    activateAccount(null);
    stopCatalogFlow();
    renderedLibraryData = '';
    settingsAccessGeneration += 1;
    settingsAccessRequest = null;
    settingsAccessReadAt = 0;
    settingsUpdateGeneration += 1;
    settingsUpdateRequest = null;
    $('#check-updates').disabled = false;
    $('#check-updates').textContent = '检查新版本';
    $('#update-status').textContent = '点击检查 GitHub 上的稳定版本。升级需要手动完成。';
    $('#update-status').removeAttribute('data-status');
    $('#update-release').hidden = true;
    $('#update-release').removeAttribute('href');
    $('#settings-lan-url').removeAttribute('href');
    $('#settings-lan-url').textContent = '正在获取…';
    ['library-dialog', 'book-detail', 'metadata-dialog', 'model-dialog', 'bookmark-dialog', 'profile-dialog', 'remove-dialog', 'user-dialog', 'users-dialog', 'batch-model-dialog'].forEach(id => { if ($('#' + id).open) $('#' + id).close(); });
    accountMenu.close();
    $('#app').hidden = true;
    $('#login-screen').hidden = false;
    const registering = Boolean(state.session?.registration_required);
    $('#login-heading').textContent = registering ? '注册账户' : '登录';
    $('#registration-confirm-field').hidden = !registering;
    $('#password-confirm').required = registering;
    $('#password-confirm').disabled = !registering;
    $('#password').autocomplete = registering ? 'new-password' : 'current-password';
    $('#password').minLength = registering ? 8 : 1;
    $('#password').placeholder = registering ? '至少 8 个字符' : '输入密码';
    $('#setup-password-field').hidden = !registering || !state.session?.password_required;
    $('#setup-password').required = registering && Boolean(state.session?.password_required);
    $('#setup-password').disabled = !$('#setup-password').required;
    $('#login-submit').replaceChildren(document.createTextNode(registering ? '注册并进入' : '登录'), icon('arrow'));
    ['password', 'password-confirm', 'setup-password'].forEach(id => { $('#' + id).value = ''; });
    $('#login-error').hidden = true;
    $('#username').focus();
  }

  function showLibrary() {
    activateAccount(state.session?.user);
    $('#login-screen').hidden = true;
    $('#app').hidden = false;
    renderAccount();
    loadVisibleLibraries();
    startMessageUpdates();
    startScanEvents();
    ensureImageSearchUI();
    imageSearchUI.watchActivity();
  }

  function renderAccount() {
    const user = state.session?.user;
    const name = user?.username || '个人账户';
    accountMenu.update({ name, avatar: Avatars.source(user) });
    $('#settings-account-name').textContent = name;
    $('#settings-account-role').textContent = isAdmin() ? '管理员' : '用户';
    $('#my-shares-setting').hidden = !isAdmin();
    $('#settings-account-avatar').replaceChildren(Avatars.createImage(user, { alt: '', lazy: false }));
  }
  function resetMessages() {
    clearInterval(messageState.timer);
    stopScanEvents();
    Object.assign(messageState, { inbox: null, scan: [], optimization: null, request: null, timer: null, rendered: '' });
    messageState.taskRuns = null;
    messageState.taskCards = [];
    $('#message-task-list').replaceChildren();
    $('#message-task-runs').hidden = true;
    $('#message-list').replaceChildren();
    $('#message-center').hidden = true;
    renderMessages();
  }
  function createTaskCard(kind) {
    const scan = kind === 'scan';
    const card = node('article', 'message-card');
    const symbol = node('span', 'message-card-icon');
    symbol.append(icon(scan ? 'clock' : 'image-search'));
    const body = node('div', 'message-card-body');
    const heading = node('h3', '', scan ? '媒体库扫描' : '图片索引');
    const stage = node('p');
    stage.setAttribute('aria-live', 'polite');
    const target = node('p');
    const counts = node('p');
    const timestamp = node('p');
    const failure = node('p', 'message-task-failure');
    const details = node('details', 'message-details');
    const summary = node('summary', '', '最近运行');
    const recent = node('ol');
    details.append(summary, recent);
    body.append(heading, stage, target, counts, timestamp, failure, details);
    const actions = node('div', 'message-card-actions');
    const open = node('button', 'button button-secondary', scan ? '打开媒体库' : '打开图片搜索设置');
    open.type = 'button';
    let libraryId, recentSignature;
    open.addEventListener('click', () => {
      if (!scan) navigate('settings', { section: 'image-search' });
      else if (state.libraries.some(library => String(library.id) === libraryId)) navigate('library', { libraryId });
      else navigate('libraries');
    });
    actions.append(open);
    card.append(symbol, body, actions);
    $('#message-task-list').append(card);
    return data => {
      const display = Messages.taskCard(kind, data);
      libraryId = display.libraryId;
      const fields = [[stage, display.stage], [target, display.target], [counts, display.counts],
        [timestamp, display.lastProgressAt ? `上次进度更新 ${formatDate(display.lastProgressAt, true, true)}` : ''],
        [failure, display.failure]];
      for (const [element, value] of fields) {
        if (element.textContent !== value) element.textContent = value;
        element.hidden = !value;
      }
      const signature = JSON.stringify(display.recent);
      if (signature === recentSignature) return;
      recentSignature = signature;
      details.hidden = !display.recent.length;
      summary.textContent = `最近运行（${display.recent.length}）`;
      recent.replaceChildren(...display.recent.map(run => {
        const item = node('li');
        item.append(node('strong', '', run.label));
        item.append(node('p', '', `${formatDate(run.endedAt, true, true)} · ${run.detail}`));
        if (run.failure) item.append(node('p', 'message-task-failure', run.failure));
        return item;
      }));
    };
  }
  function renderTaskRuns(administrator) {
    const panel = $('#message-task-runs');
    panel.hidden = !administrator;
    $('#message-scan-progress').hidden = !state.scanning || (administrator && Boolean(messageState.taskRuns));
    if (!administrator) return;
    const status = $('#message-task-status');
    const list = $('#message-task-list');
    const taskRuns = messageState.taskRuns;
    list.hidden = !taskRuns;
    status.hidden = Boolean(taskRuns);
    const label = taskRuns === false ? '无法读取任务运行记录，将自动重试。' : '正在读取任务运行记录…';
    if (status.textContent !== label) status.textContent = label;
    if (!taskRuns) return;
    if (!messageState.taskCards.length) messageState.taskCards = [createTaskCard('scan'), createTaskCard('index')];
    messageState.taskCards[0](taskRuns.scan);
    messageState.taskCards[1](taskRuns.index);
  }
  function renderMessages() {
    const administrator = isAdmin();
    const inbox = messageState.inbox;
    const messages = inbox ? [...messageState.scan, administrator ? messageState.optimization : null]
      .filter(Boolean).map(message => ({ message, read: inbox.isRead(message) })) : [];
    const unread = messages.filter(item => !item.read).length;
    accountMenu.update({ unread });
    if ($('#message-center').hidden) return;
    renderTaskRuns(administrator);
    $('#message-empty').hidden = Boolean(messages.length);
    const signature = JSON.stringify([administrator, messages.map(({ message, read }) => [message.id, message.signature, message.libraryName, read])]);
    if (messageState.rendered === signature) return;
    messageState.rendered = signature;
    const list = $('#message-list');
    const expanded = new Set(Array.from(list.querySelectorAll('.message-details[open]'), details => details.closest('.message-card').dataset.messageId));
    list.replaceChildren(...messages.map(({ message, read }) => {
      const scan = message.kind === 'scan';
      const card = node('li', 'message-card');
      card.dataset.kind = message.kind;
      card.dataset.messageId = message.id;
      card.dataset.unread = String(!read);
      const symbol = node('span', 'message-card-icon');
      symbol.append(icon(scan ? 'scan-warning' : 'optimization'));
      const body = node('div', 'message-card-body');
      const heading = node('div', 'message-card-heading');
      heading.append(
        node('h2', '', scan ? '扫描未完成' : '图片优化待处理'),
        node('span', 'message-read-status', read ? '已读' : '未读')
      );
      body.append(
        heading,
        node('p', '', scan ? `「${message.libraryName}」有 ${message.count} 个项目未能完整扫描。` : `有 ${message.count} 本作品需要选择图片优化方式。`)
      );
      if (scan) {
        const details = node('details', 'message-details');
        details.open = expanded.has(message.id);
        const errors = node('ul');
        message.errors.slice(0, 100).forEach(({ path, message: error }) => errors.append(node('li', '', path ? `${path}：${error}` : error)));
        details.append(node('summary', '', '查看扫描详情'), errors);
        if (message.count > 100) details.append(node('p', '', '仅显示前 100 个项目。'));
        body.append(details);
      }
      const actions = node('div', 'message-card-actions');
      const action = node('button', 'button button-primary', scan ? (administrator && message.libraryId ? '查看库设置' : '打开媒体库') : '查看待处理');
      action.type = 'button';
      action.addEventListener('click', () => {
        if (scan) {
          const library = state.libraries.find(item => String(item.id) === message.libraryId);
          if (library) {
            navigate('library', { libraryId: library.id });
            if (isAdmin() && state.view === 'library' && String(state.libraryId) === message.libraryId) showLibraryForm(library);
          } else navigate('libraries');
        } else if (isAdmin()) {
          navigate('settings', { section: 'transcoding' });
          if (state.settingsSection === 'transcoding') {
            transcodingUI.restoreFilters({ status: 'pending' });
            saveListPosition();
          }
        }
      });
      actions.append(action);
      if (!read) {
        const markRead = node('button', 'button button-secondary', '标为已读');
        markRead.type = 'button';
        markRead.addEventListener('click', () => {
          const index = Array.from(list.children).indexOf(card);
          inbox.markRead(message);
          renderMessages();
          list.children[index]?.querySelector('.message-card-actions :is(.button-primary, [data-board-button="primary"])')?.focus({ preventScroll: true });
        });
        actions.append(markRead);
      }
      card.append(symbol, body, actions);
      return card;
    }));
  }
  async function refreshOptimizationMessage() {
    if (!isAdmin() || !state.session?.authenticated) return null;
    if (messageState.request) return messageState.request;
    const generation = authGeneration;
    const operation = (async () => {
      try {
        const payload = await api('/api/transcoding/summary');
        if (generation !== authGeneration || !isAdmin()) return null;
        messageState.optimization = Messages.optimizationMessage(payload);
        messageState.inbox?.reconcile([messageState.optimization], 'optimization');
        renderMessages();
        return payload;
      } catch (_) { return null; }
      finally { if (messageState.request === operation) messageState.request = null; }
    })();
    messageState.request = operation; return operation;
  }
  function startMessageUpdates() {
    clearInterval(messageState.timer); messageState.timer = null;
    renderMessages();
    if (!isAdmin()) return;
    refreshOptimizationMessage();
    messageState.timer = setInterval(() => { if (!document.hidden) refreshOptimizationMessage(); }, 30000);
  }
  function startScanEvents() {
    if (!state.session?.authenticated || document.hidden || typeof EventSource === 'undefined') return;
    if (scanEventSource && scanEventSource.readyState !== EventSource.CLOSED) return;
    const source = new EventSource('/api/scan/events');
    scanEventSource = source;
    // Check once on (re)connection for scans completed while this tab was disconnected.
    source.addEventListener('open', () => queueScanRefresh(source));
    source.addEventListener('scan-complete', () => queueScanRefresh(source));
  }
  function stopScanEvents() {
    scanEventSource?.close(); scanEventSource = null;
    clearTimeout(scanRefreshTimer); scanRefreshTimer = null;
  }
  function queueScanRefresh(source, delay = 0, retries = 2) {
    const current = () => scanEventSource === source && !document.hidden && !reader.open;
    if (!current()) return;
    clearTimeout(scanRefreshTimer);
    scanRefreshTimer = setTimeout(async () => {
      await state.refreshPromise;
      if (!current()) return;
      await refreshLibrary();
      if (state.libraryError && retries) queueScanRefresh(source, delay ? delay * 2 : 1500, retries - 1);
    }, delay);
  }
  function modelAvatar(model, className = '') {
    const image = node('img', className); image.alt = ''; image.decoding = 'async';
    const detailed = state.models.find(item => String(item.id) === String(model?.id)) || model;
    const fallback = detailed?.cover_book_id ? bookUrl(detailed.cover_book_id) + '/cover' : '/default-avatar.png';
    const source = Avatars.source(model, Avatars.source(detailed, fallback));
    image.addEventListener('error', () => { if (image.getAttribute('src') !== '/default-avatar.png') image.src = '/default-avatar.png'; });
    Performance.loadCover(image, source); return image;
  }
  function clearAvatarEdit(kind) {
    avatarEdits[kind]?.controller.abort();
    avatarEdits[kind] = { controller: new AbortController(), data: null, reset: false, pending: false, invalid: false };
    $('#' + kind + '-avatar-upload').value = ''; $('#' + kind + '-save').disabled = false;
    if (kind === 'model') { $('#model-avatar-error').hidden = true; setModelAvatarStatus(''); syncModelAvatarRegenerate(); }
  }
  function setModelAvatarStatus(message) {
    const status = $('#model-avatar-status');
    status.textContent = message;
    status.hidden = !message;
  }
  function beginAvatarEdit(kind, entity) {
    clearAvatarEdit(kind);
    const fallback = kind === 'model' && entity?.cover_book_id ? bookUrl(entity.cover_book_id) + '/cover' : '/default-avatar.png';
    avatarEdits[kind].fallback = fallback;
    if (kind === 'model') avatarEdits[kind].sourceBook = entity?.avatar_url?.startsWith('/api/avatars/models/') ? null : entity?.cover_book_id || null;
    $('#' + kind + '-avatar-preview').src = Avatars.source(entity, fallback);
  }
  async function readAvatarEdit(kind, file) {
    if (!file) return;
    const previous = avatarEdits[kind];
    clearAvatarEdit(kind); const edit = avatarEdits[kind];
    edit.fallback = previous?.fallback || '/default-avatar.png';
    edit.sourceBook = previous?.sourceBook || null;
    // Keep the displayed draft until a replacement has been read successfully.
    edit.data = previous?.data || null; edit.reset = previous?.reset || false;
    $('#' + kind + '-error').hidden = true;
    edit.pending = true; $('#' + kind + '-save').disabled = true;
    if (kind === 'model') syncModelAvatarRegenerate();
    try {
      const data = await Avatars.readFile(file, { signal: edit.controller.signal, verifyImage: kind === 'model' });
      if (avatarEdits[kind] !== edit) return;
      edit.data = data; edit.reset = false;
      $('#' + kind + '-avatar-preview').src = edit.data;
      if (kind === 'model') setModelAvatarStatus('已选择新头像，保存后生效。');
    } catch (failure) {
      if (avatarEdits[kind] !== edit || failure.name === 'AbortError') return;
      const error = $(kind === 'model' ? '#model-avatar-error' : '#' + kind + '-error');
      edit.invalid = true; error.textContent = failure.message; error.hidden = false;
    } finally {
      if (avatarEdits[kind] === edit) { edit.pending = false; $('#' + kind + '-save').disabled = edit.invalid || (kind === 'model' && modelMutationBusy); if (kind === 'model') syncModelAvatarRegenerate(); }
    }
  }
  function resetAvatarEdit(kind) {
    const fallback = avatarEdits[kind]?.fallback || '/default-avatar.png'; clearAvatarEdit(kind);
    avatarEdits[kind].fallback = fallback; avatarEdits[kind].reset = true;
    $('#' + kind + '-avatar-preview').src = fallback; $('#' + kind + '-error').hidden = true;
    if (kind === 'model' && state.editingModel) setModelAvatarStatus('已恢复默认头像，保存后生效。');
  }
  function resetModelAvatar() {
    const edit = avatarEdits.model;
    if (!edit?.invalid || edit.pending) return resetAvatarEdit('model');
    edit.invalid = false;
    $('#model-avatar-error').hidden = true; $('#model-error').hidden = true;
    $('#model-save').disabled = modelMutationBusy;
    setModelAvatarStatus(edit.data || edit.reset ? '已保留上次预览，保存后生效。' : '');
    syncModelAvatarRegenerate();
  }
  function avatarPayload(kind) {
    const edit = avatarEdits[kind];
    if (edit?.pending) throw new Error('正在读取头像，请稍后保存。');
    if (edit?.invalid) throw new Error('请选择有效头像，或恢复默认头像。');
    return edit?.data ? { avatar_upload: edit.data } : edit?.reset ? { avatar_reset: true } : {};
  }
  function syncModelAvatarRegenerate() {
    const button = $('#model-avatar-regenerate');
    const reset = $('#model-avatar-reset');
    const model = state.models.find(item => String(item.id) === String(state.editingModel));
    const edit = avatarEdits.model;
    button.hidden = !model;
    button.disabled = modelMutationBusy || Boolean(edit?.pending) || !model?.book_count;
    $('span', button).textContent = edit?.generating ? '正在生成…' : '从作品生成';
    button.title = model?.book_count ? '随机选取关联作品，优先围绕人脸裁切' : '关联作品后可生成头像';
    reset.hidden = !model && !edit?.data && !edit?.invalid;
    reset.textContent = edit?.invalid && !edit.pending ? '取消更换' : model ? '恢复默认' : '移除头像';
  }
  async function regenerateModelAvatar() {
    if (!requireAccess('manage_models') || modelMutationBusy || avatarEdits.model?.pending || !state.editingModel) return;
    const id = state.editingModel, auth = authGeneration, previous = avatarEdits.model;
    clearAvatarEdit('model'); const edit = avatarEdits.model;
    Object.assign(edit, { fallback: previous?.fallback, data: previous?.data || null, reset: previous?.reset || false, invalid: previous?.invalid || false, sourceBook: previous?.sourceBook || null, pending: true, generating: true });
    $('#model-save').disabled = true; $('#model-error').hidden = true; syncModelAvatarRegenerate();
    setModelAvatarStatus('正在查找合适的人脸并生成头像…');
    try {
      const result = await post('/api/models/' + encodeURIComponent(id) + '/avatar/regenerate', edit.sourceBook ? { exclude_book_id: edit.sourceBook } : {}, { signal: edit.controller.signal });
      if (avatarEdits.model !== edit || auth !== authGeneration || state.editingModel !== id || !$('#model-dialog').open) return;
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(result.avatar_upload || '')) throw new Error('无法生成头像，请重试。');
      edit.data = result.avatar_upload; edit.reset = false; edit.invalid = false; edit.sourceBook = result.cover_book_id;
      $('#model-avatar-preview').src = edit.data;
      setModelAvatarStatus(result.crop_method === 'face' ? '已围绕人脸裁切，保存后生效。' : '未找到合适的人脸，已居中裁切。');
    } catch (error) {
      if (avatarEdits.model === edit && auth === authGeneration && error.name !== 'AbortError') { $('#model-error').textContent = error.message; $('#model-error').hidden = false; setModelAvatarStatus(''); }
    } finally {
      if (avatarEdits.model === edit) { edit.pending = false; edit.generating = false; $('#model-save').disabled = modelMutationBusy || edit.invalid; syncModelAvatarRegenerate(); }
    }
  }
  function showProfileForm() {
    accountMenu.close();
    const user = state.session?.user;
    const dialog = $('#profile-dialog');
    if (!user || dialog.open) return;
    const generation = ++profileFormGeneration;
    const auth = authGeneration;
    const current = () => dialog.open && generation === profileFormGeneration && auth === authGeneration && state.session?.authenticated;
    function ensureCurrent() {
      if (!current()) throw new ApiError('账户已切换。', 401);
    }

    async function saveProfile(data) {
      ensureCurrent();
      try {
        const session = await post('/api/profile', data);
        ensureCurrent();
        state.session = session;
        activeUser = session.user;
        renderAccount();
        return session;
      } catch (error) {
        // A wrong current password also returns 401. Keep a valid session and its drafts.
        if (current() && error.status === 401) {
          const session = await api('/api/session');
          ensureCurrent();
          if (!session.authenticated) handleUnauthorized();
          else if (String(session.user?.id) !== String(user.id)) { state.session = session; showLibrary(); }
        }
        throw error;
      }
    }

    boardControls.openAccountPage(dialog, {
      user, avatars: Avatars, users: Users, saveProfile,
      loadLibraries: () => loadVisibleLibraries(true),
      async saveVisibility(data) {
        ensureCurrent();
        const result = await post('/api/my-libraries', data);
        ensureCurrent();
        visibleLibraries.libraries = result.libraries || [];
        resetSelection();
        return result;
      },
      async finish(visibilityChanged) {
        ensureCurrent();
        if (visibilityChanged) await refreshLibrary();
        ensureCurrent();
        dialog.close();
        toast('用户信息已保存。');
      },
    });
  }

  const typeLabels = { photo: '写真', magazine: '杂志', manga_jp: '日漫', manga_kr: '韩漫', comic_us: '美漫' };
  const viewLabels = { home: '主页', libraries: '写真库', magazines: '杂志库', library: '写真库', recent: '最近阅读', bookmarks: '书签', favorite: '收藏', search: '搜索', models: '模特', model: '模特作品', settings: '设置', messages: '消息' };
  function isMagazine(item) { return item?.media_type === 'magazine'; }
  function isImageVolume(book = reader.book) { return book?.media_type === 'photo' || isMagazine(book); }
  function libraryGroup(library) { return isMagazine(library) ? 'magazines' : 'libraries'; }
  function groupLibraries(view = state.view) { return state.libraries.filter(library => libraryGroup(library) === view); }
  function libraryLabel(library) { return isMagazine(library) ? '杂志库' : '写真库'; }
  function libraryIcon(library) { return icon(isMagazine(library) ? 'book' : 'scallop'); }
  const sidebarItems = ['home', 'libraries', 'magazines', 'recent', 'bookmarks', 'favorite', 'search', 'models'];
  const hideableSidebarItems = ['libraries', 'magazines', 'recent', 'bookmarks'];
  const homeSections = {
    libraries: { id: 'home-libraries', label: '写真库' },
    magazines: { id: 'home-magazines', label: '杂志库' },
    continue: { id: 'continue-section', label: '继续阅读' },
    latest: { id: 'catalog-section', label: '最近加入' },
  };
  const homeSectionIds = Object.keys(homeSections);
  let sidebarPreferences, displayDraft;
  let homePreferences = { order: homeSectionIds, hidden: [] };
  function readDisplayPreferences(key) {
    try { return JSON.parse(stored(key)); } catch (_) { return null; }
  }
  function displayPreferences(items, hideable, preferences) {
    const savedOrder = Array.isArray(preferences?.order) ? [...new Set(preferences.order.filter(item => items.includes(item)))] : [];
    const hidden = Array.isArray(preferences?.hidden) ? hideable.filter(item => preferences.hidden.includes(item)) : [];
    return { order: [...new Set([...savedOrder, ...items])], hidden };
  }
  function applySidebarPreferences(preferences = readDisplayPreferences('sidebar-items')) {
    const normalized = displayPreferences(sidebarItems, hideableSidebarItems, preferences);
    let { order } = normalized;
    const { hidden } = normalized;
    const savedOrder = Array.isArray(preferences?.order) ? preferences.order.filter(item => sidebarItems.includes(item)) : [];
    if (savedOrder.length && savedOrder.every(item => hideableSidebarItems.includes(item))) {
      // Older preferences ordered only the four optional entries.
      const optionalOrder = order.filter(item => hideableSidebarItems.includes(item));
      order = sidebarItems.map(item => hideableSidebarItems.includes(item) ? optionalOrder.shift() : item);
    }
    sidebarPreferences = { order, hidden };
    const navigation = $('#side-nav');
    order.forEach((item, index) => {
      const group = $(`[data-sidebar-item="${item}"]`, navigation);
      group.hidden = hidden.includes(item);
      const current = navigation.children[index];
      if (current !== group) navigation.insertBefore(group, current ?? null);
    });
    fitLibraryNavigation();
  }
  function updateDisplaySave() {
    const { order, hidden, initial } = displayDraft;
    $('#sidebar-display-save').disabled = order.every((item, index) => item === initial.order[index]) &&
      hidden.length === initial.hidden.length && hidden.every(item => initial.hidden.includes(item));
  }
  function renderDisplayOrder() {
    const { order, hidden, hideable, label } = displayDraft;
    const settings = $('#sidebar-item-settings');
    updateDisplaySave();
    settings.replaceChildren(...order.map((item, index) => {
      const row = node('li', 'sidebar-setting-row');
      const name = label(item);
      const caption = node('span', 'sidebar-setting-name', name);
      row.append(orderHandle(name));
      if (hideable.includes(item)) {
        const toggleLabel = node('label', 'sidebar-setting-toggle');
        const toggle = node('input');
        toggle.type = 'checkbox';
        toggle.checked = !hidden.includes(item);
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-label', '显示' + name);
        toggle.addEventListener('change', () => {
          const current = displayDraft.hidden;
          displayDraft.hidden = toggle.checked ? current.filter(key => key !== item) : [...current, item];
          updateDisplaySave();
        });
        toggleLabel.append(caption, toggle);
        row.append(toggleLabel);
        boardControls?.mountSwitch(toggle, { scope: settings });
      } else {
        row.append(caption, node('span', 'sidebar-setting-fixed', '始终显示'));
      }
      const actions = node('div', 'sidebar-setting-actions');
      for (const [step, text, direction] of [[-1, '上移', 'up'], [1, '下移', 'down']]) {
        const button = node('button', 'icon-button sidebar-move-button');
        button.type = 'button';
        button.dataset.move = direction;
        button.title = text + name;
        button.setAttribute('aria-label', text + name);
        button.append(icon(direction));
        const target = index + step;
        button.disabled = target < 0 || target >= order.length;
        button.addEventListener('click', () => moveDisplayEntry(index, target, `[data-move="${direction}"]`));
        actions.append(button);
      }
      row.append(actions);
      return row;
    }));
  }
  function moveDisplayEntry(from, to, focus) {
    if (!displayDraft) return;
    const [item] = displayDraft.order.splice(from, 1);
    displayDraft.order.splice(to, 0, item);
    renderDisplayOrder();
    finishOrderMove($('#sidebar-item-settings'), $('#sidebar-order-status'), displayDraft.label(item), to, focus);
  }
  function openDisplaySettings(home = false) {
    const initial = home ? homePreferences : sidebarPreferences;
    displayDraft = {
      home, initial, order: [...initial.order], hidden: [...initial.hidden],
      hideable: home ? homeSectionIds : hideableSidebarItems,
      label: item => home ? homeSections[item].label : viewLabels[item],
    };
    $('#sidebar-display-title').textContent = home ? '首页设置' : '侧边栏显示';
    $('#sidebar-order-status').textContent = '';
    renderDisplayOrder();
    $('#sidebar-display-dialog').showModal();
  }
  function orderBrowseSections() {
    const container = $('#browse-sections');
    const order = state.view === 'home' ? homePreferences.order : homeSectionIds;
    order.forEach((item, index) => {
      const section = $('#' + homeSections[item].id);
      if (container.children[index] !== section) container.insertBefore(section, container.children[index]);
    });
  }
  function orderHandle(label, disabled = false) {
    const handle = node('button', 'icon-button order-drag-handle');
    handle.type = 'button';
    handle.disabled = disabled;
    handle.title = '拖动排序';
    handle.setAttribute('aria-label', `调整 ${label} 的顺序，可拖动或按上下方向键`);
    handle.append(icon('drag-handle'));
    return handle;
  }
  function finishOrderMove(list, status, label, position, focus) {
    status.textContent = `${label} 已移到第 ${position + 1} 位`;
    const row = list.children[position];
    ($(focus + ':not(:disabled)', row) || $('.order-drag-handle', row)).focus({ preventScroll: true });
  }
  function bindOrderDrag(list, move) {
    const dialog = list.closest('dialog');
    const scrollArea = list.closest('.dialog-body');
    const handleSelector = '.order-drag-handle';
    let drag = null, frame = 0;
    function update() {
      if (!drag?.active) return;
      const rows = Array.from(list.children).filter(row => row !== drag.row);
      const next = rows.findIndex(row => {
        const rect = row.getBoundingClientRect();
        return drag.y < rect.top + rect.height / 2;
      });
      const to = next < 0 ? rows.length : next;
      const marker = to === drag.from ? null : rows[next < 0 ? rows.length - 1 : next];
      if (drag.marker !== marker) drag.marker?.removeAttribute('data-order-drop');
      if (marker) marker.dataset.orderDrop = next < 0 ? 'after' : 'before';
      Object.assign(drag, { marker, to });
    }
    function scrollAtEdge() {
      if (frame) return;
      const bounds = scrollArea.getBoundingClientRect();
      const edge = 44;
      const speed = drag.y < bounds.top + edge ? -Math.min(18, (bounds.top + edge - drag.y) / 3) :
        drag.y > bounds.bottom - edge ? Math.min(18, (drag.y - bounds.bottom + edge) / 3) : 0;
      if (!speed) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!drag?.active) return;
        const previous = scrollArea.scrollTop;
        scrollArea.scrollTop += speed;
        if (scrollArea.scrollTop !== previous) {
          update();
          scrollAtEdge();
        }
      });
    }
    function end(commit = false) {
      if (!drag) return;
      const { pointer, row, marker, from, to, active } = drag;
      drag = null;
      cancelAnimationFrame(frame);
      frame = 0;
      row.removeAttribute('data-order-dragging');
      marker?.removeAttribute('data-order-drop');
      if (list.hasPointerCapture(pointer)) list.releasePointerCapture(pointer);
      if (commit && active && from !== to) move(from, to, handleSelector);
    }
    list.addEventListener('pointerdown', event => {
      const handle = event.target.closest(handleSelector);
      if (drag || !handle || handle.disabled || !event.isPrimary || event.button !== 0 || list.children.length < 2) return;
      const row = handle.parentElement;
      const from = Array.from(list.children).indexOf(row);
      drag = { pointer: event.pointerId, row, from, to: from, y: event.clientY, origin: event.clientY, active: false };
      list.setPointerCapture(event.pointerId);
    });
    list.addEventListener('pointermove', event => {
      if (!drag || drag.pointer !== event.pointerId) return;
      drag.y = event.clientY;
      if (!drag.active && Math.abs(drag.y - drag.origin) < 4) return;
      drag.active = true;
      drag.row.dataset.orderDragging = '';
      update();
      cancelAnimationFrame(frame);
      frame = 0;
      scrollAtEdge();
    });
    list.addEventListener('pointerup', event => {
      if (!drag || drag.pointer !== event.pointerId) return;
      drag.y = event.clientY;
      update();
      end(true);
    });
    list.addEventListener('pointercancel', event => { if (drag?.pointer === event.pointerId) end(); });
    list.addEventListener('lostpointercapture', event => {
      if (event.target === list && drag?.pointer === event.pointerId) end();
    });
    list.addEventListener('keydown', event => {
      const handle = event.target.closest(handleSelector);
      if (drag || !handle || handle.disabled || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const from = Array.from(list.children).indexOf(handle.parentElement);
      const to = from + (event.key === 'ArrowUp' ? -1 : 1);
      if (to >= 0 && to < list.children.length) move(from, to, handleSelector);
    });
    dialog.addEventListener('close', () => end());
  }
  function isReading(book) { return Boolean(book.progress); }
  function currentLibrary() { return state.libraries.find(library => String(library.id) === String(state.libraryId)); }
  function currentModel() { return state.models.find(model => String(model.id) === String(state.modelId)); }
  function formatDate(value, time = false, seconds = false) {
    if (!value) return '—';
    const date = new Date(typeof value === 'number' ? value * 1000 : value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('zh-CN', time ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false } : { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  function formatAddedDate(value, time = true) {
    if (!value) return '—';
    const date = new Date(typeof value === 'number' ? value * 1000 : value);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = number => String(number).padStart(2, '0');
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return time ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
  }
  function scopedBooks() {
    if (state.view === 'library') return state.books.filter(book => String(book.library_id) === String(state.libraryId));
    if (state.view === 'model') return state.books.filter(book => (book.models || []).some(model => String(model.id) === String(state.modelId)));
    if (state.view === 'favorite') return state.books.filter(book => book.favorite);
    if (state.view === 'recent') return state.books.filter(isReading);
    return state.books;
  }
  function splitSearchResults(books, preferredMedia = state.searchMedia) {
    const photo = [], magazine = [];
    for (const book of books) (isMagazine(book) ? magazine : photo).push(book);
    const media = preferredMedia || (photo.length || !magazine.length ? 'photo' : 'magazine');
    return { photo, magazine, media, visible: media === 'photo' ? photo : magazine };
  }
  function filteredBooks({ allSearchMedia = false } = {}) {
    const query = state.query.trim().toLocaleLowerCase();
    const matches = scopedBooks().filter(book => {
      if (state.series && book.series !== state.series) return false;
      if (query && ![book.title, book.series, book.path, book.author, book.library_name, book.magazine_info, ...(book.models || []).map(model => model.name)].some(value => String(value || '').toLocaleLowerCase().includes(query))) return false;
      return true;
    }).sort((a, b) => End.compareBooks(a, b, state.view === 'home' ? 'added' : state.view === 'recent' ? 'updated' : state.sort));
    return state.view === 'search' && !allSearchMedia ? splitSearchResults(matches).visible : matches;
  }
  function currentViewRoute() {
    return Routes.normalize({ view: state.view, id: state.view === 'library' ? state.libraryId : state.modelId, section: state.settingsSection, tab: state.settingsTab, image: state.view === 'search' && searchMode === 'image', media: state.searchMedia, query: state.query, sort: state.sort, series: state.series });
  }
  function listRoute(route) {
    const base = Routes.base(route);
    return Routes.normalize({ ...base, sort: base.sort || (base.view === 'library' ? librarySort(base.id) : state.sort) });
  }
  function cancelListRestoration() {
    if (listRestoration) cancelAnimationFrame(listRestoration.frame);
    listRestoration = null;
  }
  function saveListPosition() {
    if (!listPositions || !routing.ready || !state.loaded || state.loading || reader.open || routing.current.view === 'reader' || listRestoration || String(activeUser?.id) !== String(state.session?.user?.id)) return;
    const position = { x: window.scrollX, y: window.scrollY, page: catalogPaging.page, revealed: catalogPaging.revealed, capacity: Performance.get().bookPageSize };
    if (!$('#catalog-section').hidden) {
      const anchor = $$('#book-grid .book-open').find(item => { const bounds = item.getBoundingClientRect(); return bounds.bottom > 0 && bounds.top < innerHeight; });
      if (anchor) position.anchor = { id: anchor.dataset.bookId, offset: anchor.getBoundingClientRect().top };
    }
    if (state.view === 'settings' && state.settingsSection === 'transcoding') position.filters = transcodingUI?.getFilters();
    listPositions.write(Routes.hash(currentViewRoute()), position);
  }
  function prepareListRestoration(route, generation) {
    cancelListRestoration();
    const key = Routes.hash(listRoute(route));
    let saved = listPositions?.read(key);
    if (!saved) return;
    if (saved.capacity !== Performance.get().bookPageSize) saved = { ...saved, x: 0, y: 0, page: 0, revealed: 0, anchor: undefined };
    listRestoration = { key, saved, generation, account: String(activeUser?.id), frame: 0, filtersApplied: false };
  }
  function restoreListPosition() {
    const pending = listRestoration;
    if (!pending || reader.open) return;
    if (pending.key !== Routes.hash(currentViewRoute()) || pending.account !== String(activeUser?.id)) { cancelListRestoration(); return; }
    if (state.view === 'settings' && state.settingsSection === 'transcoding') {
      if (!pending.filtersApplied) { pending.filtersApplied = true; transcodingUI?.restoreFilters(pending.saved.filters); }
      if (state.settingsTab !== 'rules' && !transcodingUI?.isLoaded()) return;
    }
    cancelAnimationFrame(pending.frame);
    pending.frame = requestAnimationFrame(() => {
      if (listRestoration !== pending || reader.open) return;
      if (pending.generation !== routing.generation || pending.account !== String(activeUser?.id) || pending.key !== Routes.hash(currentViewRoute())) { cancelListRestoration(); return; }
      const anchor = pending.saved.anchor && $$('#book-grid .book-open').find(item => item.dataset.bookId === pending.saved.anchor.id);
      const top = anchor && !$('#catalog-section').hidden ? window.scrollY + anchor.getBoundingClientRect().top - pending.saved.anchor.offset : pending.saved.y;
      window.scrollTo({ left: pending.saved.x, top: Math.max(0, top), behavior: 'instant' });
      listRestoration = null;
      saveListPosition();
    });
  }
  function commitRoute(route, { replace = false } = {}) {
    const value = Routes.normalize(route); const hash = Routes.hash(value);
    const previous = Routes.hash(Routes.parse(location.hash));
    saveListPosition();
    routing.current = value;
    if (location.hash !== hash) {
      const entry = { gravelleRoute: hash, gravellePrevious: replace ? history.state?.gravellePrevious : previous };
      history[replace ? 'replaceState' : 'pushState'](entry, '', hash);
    }
  }
  function syncViewRoute(replace = false) {
    if (!routing.ready || routing.restoring || !state.session?.authenticated) return;
    commitRoute(currentViewRoute(), { replace });
  }
  function returnFromOverlay() {
    if (!routing.ready || !state.session?.authenticated) return;
    routing.generation += 1; routing.restoring = false;
    const target = Routes.returnTo(routing.current);
    if (history.state?.gravellePrevious === Routes.hash(target)) history.back();
    else { commitRoute(target, { replace: true }); restoreLocation(); }
  }
  async function restoreLocation() {
    // Keep a deep link intact while the login screen or a failed catalog request is visible.
    if (!state.session?.authenticated || !state.loaded) return;
    const requested = Routes.parse(location.hash);
    if (selection.busy && Routes.hash(requested) !== Routes.hash(routing.current)) {
      commitRoute(routing.current, { replace: true }); toast('批量操作进行中，请稍候。'); return;
    }
    const wasReady = routing.ready;
    saveListPosition();
    const resolved = Routes.resolve(requested, state);
    const route = resolved.route; const generation = ++routing.generation;
    if (!wasReady || Routes.hash(listRoute(route)) !== Routes.hash(currentViewRoute())) prepareListRestoration(route, generation);
    else if (listRestoration) listRestoration.generation = generation;
    routing.ready = true; routing.restoring = true;
    commitRoute(route, { replace: true });
    try {
      ['library-dialog', 'metadata-dialog', 'model-dialog', 'bookmark-dialog', 'profile-dialog', 'user-dialog', 'users-dialog', 'batch-model-dialog'].forEach(id => { if ($('#' + id).open) $('#' + id).close(); });
      const base = Routes.base(route);
      navigate(base.view, { libraryId: base.view === 'library' ? base.id : undefined, modelId: base.view === 'model' ? base.id : undefined, section: base.section || '', tab: base.tab || '', image: base.image === true, media: base.media, query: base.query || '', sort: base.sort, series: base.series || '', fromRoute: true });
      if (reader.open && !(route.view === 'reader' && String(reader.book?.id) === route.id)) closeReader(true, { fromRoute: true });
      if ($('#book-detail').open && !(route.view === 'book' && String(state.detailBook?.id) === route.id)) $('#book-detail').close();
      if (resolved.unavailable) toast('作品或写真库不存在，或当前账号无权访问。');
      if (route.view === 'book') {
        const book = state.books.find(item => String(item.id) === route.id) || { id: route.id, title: '作品' };
        if (!$('#book-detail').open || String(state.detailBook?.id) !== route.id) await showBookDetail(book, { fromRoute: true });
      } else if (route.view === 'reader') {
        const book = state.books.find(item => String(item.id) === route.id) || { id: route.id, title: '作品' };
        if (reader.open && String(reader.book?.id) === route.id) { if (route.page) setReaderPage(route.page - 1); }
        else await openBook(book, route.page ? route.page - 1 : null, null, { fromRoute: true, position: route.position, fragment: route.fragment });
      }
    } finally { if (generation === routing.generation) { routing.restoring = false; restoreListPosition(); } }
  }
  function navigate(view, options = {}) {
    if (!Object.hasOwn(viewLabels, view)) return;
    catalogSearch?.cancel();
    saveListPosition();
    if (!options.fromRoute && state.loaded) {
      const candidate = Routes.resolve({ view, id: view === 'library' ? String(options.libraryId ?? state.libraryId) : String(options.modelId ?? state.modelId) }, state);
      if (candidate.unavailable) { toast('写真库或模特不存在，或当前账号无权访问。'); view = candidate.route.view; }
    }
    const libraryId = String(options.libraryId ?? state.libraryId);
    const modelId = String(options.modelId ?? state.modelId);
    const settingsSection = view === 'settings' && ['interface', 'performance', 'reading', 'transcoding', 'image-search', 'cache', 'shares', 'network', 'storage'].includes(options.section) && (!['transcoding', 'image-search', 'cache', 'shares', 'network', 'storage'].includes(options.section) || isAdmin()) ? options.section : '';
    const settingsTab = settingsSection === 'transcoding' && ['rules', 'ignored'].includes(options.tab) ? options.tab : '';
    const nextSearchMode = options.image === undefined ? searchMode : options.image ? 'image' : 'text';
    const nextSearchMedia = options.media || (!options.fromRoute && state.view === 'search' ? state.searchMedia : '') || '';
    const samePage = state.view === view && (view !== 'library' || libraryId === String(state.libraryId)) && (view !== 'model' || modelId === String(state.modelId)) && (view !== 'search' || searchMode === nextSearchMode) && (view !== 'settings' || state.settingsSection === settingsSection && state.settingsTab === settingsTab);
    if (selection.busy && !samePage) { toast('批量操作进行中，请稍候。'); return; }
    if (!options.fromRoute) { cancelListRestoration(); routing.generation += 1; routing.restoring = false; }
    accountMenu.close();
    $('#sidebar').classList.remove('is-open'); $('#nav-backdrop').hidden = true; $('#nav-toggle').setAttribute('aria-expanded', 'false');
    const sameFilters = (nextSearchMode === 'image' || view !== 'search' || state.searchMedia === nextSearchMedia) &&
      state.query === (options.query || '') && state.series === (options.series || '') && state.sort === (options.sort ? End.normalizeSort(options.sort) : view === 'library' ? librarySort(libraryId) : state.sort);
    // Clicking a library overview shortcut opens the complete list.
    const resetOverviewSearch = !options.fromRoute && !selection.busy && state.query && ['libraries', 'magazines'].includes(view);
    if (samePage && !resetOverviewSearch && (!options.fromRoute || sameFilters && !listRestoration)) {
      if (['book', 'reader'].includes(routing.current.view)) syncViewRoute();
      if (view === 'search' && !options.keepFocus) $(searchMode === 'image' ? '#search-tab-image' : '#search').focus({ preventScroll: true }); return;
    }
    resetSelection();
    state.view = view; state.query = options.query || ''; state.series = options.series || '';
    $('#search').value = $('#library-name-search').value = state.query;
    if (view === 'search') { searchMode = nextSearchMode; state.searchMedia = nextSearchMedia; }
    state.settingsSection = settingsSection; state.settingsTab = settingsTab;
    if (options.fromRoute && view === 'settings' && options.section && options.section !== settingsSection) commitRoute(currentViewRoute(), { replace: true });
    if (view !== 'settings' || settingsSection !== 'transcoding') transcodingUI?.hide();
    if (view !== 'settings' || settingsSection !== 'image-search') imageSearchUI?.hideSettings();
    if (view !== 'settings' || settingsSection !== 'cache') cacheManagementUI?.hide();
    if (view !== 'settings' || settingsSection !== 'shares') sharingUI?.hideManagement();
    if (view !== 'settings' || settingsSection !== 'network') networkSettingsUI?.hide();
    if (view !== 'settings' || settingsSection !== 'storage') storageUI.hide();
    if (options.libraryId !== undefined) state.libraryId = String(options.libraryId);
    if (view === 'library') { state.sort = librarySort(state.libraryId); $('#sort').value = state.sort; }
    if (options.sort) { state.sort = End.normalizeSort(options.sort); $('#sort').value = state.sort; }
    if (options.modelId !== undefined) state.modelId = String(options.modelId);
    renderLibraryNavigation(); renderSeries(); renderLibrary();
    syncViewRoute();
    if (!listRestoration) window.scrollTo({ top: 0, behavior: 'instant' });
    if (view === 'search' && !options.fromRoute && !options.keepFocus) $(searchMode === 'image' ? '#search-tab-image' : '#search').focus({ preventScroll: true });
    if (view === 'messages') {
      if (!state.refreshPromise) refreshLibrary();
      refreshOptimizationMessage();
    }
    if (!options.fromRoute) saveListPosition();
    if (['models', 'bookmarks'].includes(view) && !options.fromRoute) refreshLibrary();
  }
  function updateCounts() {
    const counts = { libraries: groupLibraries('libraries').length, magazines: groupLibraries('magazines').length, recent: state.books.filter(isReading).length, favorite: state.books.filter(book => book.favorite).length, bookmarks: state.bookmarks.length, models: state.models.length };
    $$('[data-count]').forEach(element => { element.textContent = counts[element.dataset.count] ?? ''; });
    $$('#side-nav [data-view]').forEach(button => {
      const active = button.dataset.view === state.view || (state.view === 'library' && button.dataset.view === libraryGroup(currentLibrary())) || (button.dataset.view === 'models' && state.view === 'model');
      button.classList.toggle('active', active); if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    const title = state.view === 'library' ? currentLibrary()?.name || '写真库' : state.view === 'model' ? currentModel()?.name || '模特作品' : state.view === 'settings' && state.settingsSection ? settingsSectionLabels[state.settingsSection] || '设置' : viewLabels[state.view];
    $('.library-heading').hidden = state.view === 'home';
    $('#library-title').textContent = title;
    if (state.view === 'messages') $('#library-title').tabIndex = -1;
    else $('#library-title').removeAttribute('tabindex');
    const model = state.view === 'model' ? currentModel() : null;
    const portrait = $('#model-heading-avatar'); portrait.hidden = !model;
    $('.library-heading').classList.toggle('is-model', Boolean(model));
    const portraitKey = model ? JSON.stringify([model.id, model.avatar_url, model.cover_book_id]) : '';
    if (portrait.dataset.source !== portraitKey) { portrait.replaceChildren(...(model ? [modelAvatar(model)] : [])); portrait.dataset.source = portraitKey; }
    const description = {
      libraries: `${counts.libraries} 个写真库 · ${state.books.filter(book => !isMagazine(book)).length} 本作品。`,
      magazines: `${counts.magazines} 个杂志库 · ${state.books.filter(isMagazine).length} 本杂志。`,
      library: `${typeLabels[currentLibrary()?.media_type] || '日漫'} · ${scopedBooks().length} 本作品`
    }[state.view] || '';
    $('#heading-description').textContent = description; $('#heading-description').hidden = !description;
    $('#create-library').hidden = !['libraries', 'magazines'].includes(state.view) || !isAdmin();
    $('#create-library').textContent = state.view === 'magazines' ? '＋ 创建杂志库' : '＋ 创建写真库';
    $('#edit-library').hidden = state.view !== 'library' || !currentLibrary() || !isAdmin();
    $('#edit-library').lastChild.textContent = '编辑' + libraryLabel(currentLibrary());
    $('#edit-model').hidden = !model || !can('manage_models');
    $('#create-model').hidden = state.view !== 'models' || !can('manage_models');
  }
  function makeCover(book, containerClass, lazy = true, loadCover = Performance.loadCover) {
    const wrap = node('div', containerClass); const image = node('img');
    image.alt = ''; image.decoding = 'async';
    loadCover(image, bookUrl(book.id) + '/cover?v=' + encodeURIComponent(book.cover_version || book.cover_page || 0), lazy);
    image.addEventListener('error', () => { const fallback = node('div', 'cover-fallback'); fallback.append(icon('book'), node('span', '', book.title || '未命名作品')); image.replaceWith(fallback); }, { once: true }); wrap.append(image); return wrap;
  }
  async function toggleFavorite(book) {
    const result = await post(bookUrl(book.id) + '/favorite', { favorite: !book.favorite }); book.favorite = Boolean(result.favorite);
    const cached = state.books.find(item => item.id === book.id); if (cached) cached.favorite = book.favorite;
    if (state.detailBook?.id === book.id) state.detailBook.favorite = book.favorite;
    renderLibrary();
    if ($('#book-detail').open && state.detailBook?.id === book.id) renderDetail(state.detailBook);
  }
  function makeBookCard(book) {
    const article = node('article', 'book-card'); const open = node('button', 'book-open'); open.type = 'button'; open.dataset.bookId = String(book.id);
    article.catalogBook = book;
    open.addEventListener('click', () => selection.enabled && Batch.kind(state.view, isAdmin()) === 'books' ? toggleSelection(article.catalogBook.id) : showBookDetail(article.catalogBook));
    const cover = makeCover(book, 'cover-wrap'); const pages = node('span', 'book-pages'); const progress = node('span', 'cover-progress'); cover.append(pages, progress);
    const title = node('span', 'book-title'); const subtitle = node('span', 'book-series'); const meta = node('span', 'book-date');
    open.append(cover, title, subtitle, meta);
    const favorite = node('button', 'favorite-button'); favorite.type = 'button'; favorite.dataset.bookId = String(book.id);
    const favoriteIcon = icon('heart'); favorite.append(favoriteIcon);
    favorite.addEventListener('click', async () => {
      article.favoriteBusy = favorite.disabled = true;
      try { await toggleFavorite(article.catalogBook); } catch (error) { if (error.status !== 401) toast(error.message); }
      finally { article.favoriteBusy = favorite.disabled = false; }
    }); article.append(open, favorite);
    article.catalogParts = { open, cover, pages, progress, title, subtitle, meta, favorite, favoriteIcon, select: null, coverKey: book.cover_version || book.cover_page || 0 };
    return article;
  }
  function makeCatalogItem(item) { return item.catalogSpacer ? node('div', 'catalog-grid-spacer') : makeBookCard(item); }
  function updateCatalogItem(element, item) {
    if (item.catalogSpacer) { element.style.height = Math.max(0, item.height) + 'px'; element.setAttribute('aria-hidden', 'true'); return; }
    updateBookCard(element, item);
  }
  function updateBookCard(article, book) {
    article.catalogBook = book;
    const parts = article.catalogParts; const id = String(book.id); const coverKey = book.cover_version || book.cover_page || 0;
    if (parts.coverKey !== coverKey) {
      const replacement = makeCover(book, 'cover-wrap'); replacement.append(parts.pages, parts.progress);
      parts.cover.replaceWith(replacement); parts.cover = replacement; parts.coverKey = coverKey;
    }
    const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };
    parts.open.setAttribute('aria-label', `查看《${book.title}》详情，共 ${book.page_count} 页`);
    setText(parts.pages, `${book.page_count} 页`); parts.progress.hidden = !book.progress;
    if (book.progress) parts.progress.style.width = Math.min(100, (book.progress.page + 1) / book.page_count * 100) + '%';
    setText(parts.title, book.title); parts.title.title = book.title;
    setText(parts.subtitle, (book.models || []).map(model => model.name).join(' / ') || book.author || book.library_name || typeLabels[book.media_type] || '作品');
    const showAdded = state.view === 'home' || (state.view !== 'recent' && ['added', 'added_asc'].includes(state.sort));
    const meta = state.view === 'recent' && book.progress ? `第 ${book.progress.page + 1} 页 · ${formatDate(book.progress.updated_at, true)}` : showAdded ? `加入 ${formatAddedDate(book.added_at, false)}` : book.release_date || '';
    setText(parts.meta, meta); parts.meta.hidden = !meta;
    parts.meta.title = showAdded ? `加入时间 · ${formatAddedDate(book.added_at)}${book.release_date ? ` / 发布日期 · ${book.release_date}` : ''}` : '';
    parts.favorite.setAttribute('aria-label', `${book.favorite ? '取消收藏' : '收藏'}《${book.title}》`); parts.favorite.setAttribute('aria-pressed', String(Boolean(book.favorite))); parts.favorite.disabled = Boolean(article.favoriteBusy);
    parts.favoriteIcon.firstElementChild?.setAttribute('href', book.favorite ? '#i-heart-filled' : '#i-heart');
    if (Batch.kind(state.view, isAdmin()) === 'books') {
      if (!parts.select) { parts.select = selectionCheckbox(book.id, book.title, 'book-select'); article.append(parts.select); }
      parts.select.hidden = !selection.enabled; parts.select.checked = selection.enabled && selection.ids.has(id); parts.select.disabled = selection.busy; parts.select.setAttribute('aria-label', `选择 ${book.title}`);
    } else if (parts.select) { parts.select.remove(); parts.select = null; }
    article.classList.toggle('is-selected', Boolean(parts.select?.checked));
  }
  function renderContinue() {
    const enabled = state.view === 'recent' || (state.view === 'home' && !homePreferences.hidden.includes('continue'));
    $('#continue-section').hidden = true;
    if (!enabled || state.query.trim() || state.series) return;
    const book = state.books.filter(isReading).sort((a, b) => (b.progress.updated_at || 0) - (a.progress.updated_at || 0))[0];
    if (!book) return;
    $('#continue-section').hidden = false;
    const card = node('div', 'continue-card'); const info = node('div', 'continue-info'); info.append(node('h3', '', book.title), node('span', 'continue-subtitle', joinDistinctText([...(book.models || []).map(model => model.name), book.library_name])));
    const progress = node('div', 'continue-progress'); const track = node('div', 'continue-progress-track'); const fill = node('span'); fill.style.width = Math.min(100, (book.progress.page + 1) / book.page_count * 100) + '%'; track.append(fill); progress.append(track, node('span', '', `上次读到第 ${book.progress.page + 1} / ${book.page_count} 页`)); info.append(progress);
    const resume = node('button', 'button button-primary', '继续阅读'); resume.setAttribute('aria-label', `继续阅读《${book.title}》`); resume.addEventListener('click', () => openBook(book)); card.append(makeCover(book, 'continue-cover', false), info, resume); $('#continue-card').replaceChildren(card);
  }
  function filterLibraries(group = state.view) {
    const query = state.query.trim().normalize('NFKC').toLocaleLowerCase();
    return groupLibraries(group).filter(library => library.name.normalize('NFKC').toLocaleLowerCase().includes(query));
  }
  function renderLibraryOverview() {
    const overview = ['libraries', 'magazines'].includes(state.view);
    $('#library-overview').hidden = !overview;
    if (!overview) return;
    const label = viewLabels[state.view];
    const libraries = filterLibraries();
    $('#library-name-search').setAttribute('aria-label', `搜索${label}名称`);
    const results = $('#library-name-results');
    const message = libraries.length ? `找到 ${libraries.length} 个${label}` : `没有找到匹配的${label}。`;
    results.hidden = !state.query.trim() || state.loading;
    if (results.textContent !== message) results.textContent = message;
    renderLibraryTiles($('#library-tiles'), libraries, true);
  }
  function renderHomeLibraries() {
    const home = state.view === 'home';
    for (const [group, tiles] of [['libraries', '#home-library-tiles'], ['magazines', '#home-magazine-tiles']]) {
      const section = $('#' + homeSections[group].id);
      section.hidden = !home || homePreferences.hidden.includes(group);
      if (!section.hidden) {
        const grid = $(tiles);
        const libraries = groupLibraries(group);
        grid.hidden = !libraries.length;
        const previous = grid.libraryCards ?? new Map();
        const cards = makeLibraryTiles(libraries, false, previous);
        const unchanged = previous.size === cards.length && [...previous.values()].every((card, index) => card === cards[index]);
        if (unchanged) continue;
        grid.libraryCards = new Map(cards.map(card => [card.id, card]));
        if (window.GravelleHomeLibraries) {
          grid.renderCarousel ||= window.GravelleHomeLibraries.mount(grid);
          grid.renderCarousel(cards);
        } else { grid.classList.add('library-tiles'); mountLibraryTiles(grid, cards); }
      }
    }
  }
  function renderLibraryTiles(grid, libraries, selectable) {
    mountLibraryTiles(grid, makeLibraryTiles(libraries, selectable));
  }
  function mountLibraryTiles(grid, cards) {
    grid.replaceChildren(...cards.map(card => card.element));
    cards.forEach(card => card.loadCovers());
  }
  function makeLibraryTiles(libraries, selectable, previous = null) {
    const booksByLibrary = new Map(libraries.map(library => [String(library.id), []]));
    for (const book of state.books) booksByLibrary.get(String(book.library_id))?.push(book);
    return libraries.map((library, index) => {
      const books = booksByLibrary.get(String(library.id));
      const composite = library.cover?.url ? library.cover.url + '?v=' + encodeURIComponent(library.cover.version || 'pending') : '';
      const previews = composite ? [] : books.slice(0, 4);
      const signature = previous && JSON.stringify([library.name, library.media_type, books.length, composite,
        previews.map(book => [book.id, book.cover_version || book.cover_page || 0, book.title])]);
      const existing = previous?.get(library.id);
      if (existing && existing.signature === signature && !existing.coverFailed) return existing;

      const card = node('article', 'library-tile-card');
      const eager = previous !== null && index === 0;
      const coverRequests = [];
      const queueCover = (image, url, lazy) => {
        if (!lazy) image.fetchPriority = 'high';
        coverRequests.push({ image, url, lazy });
      };
      card.classList.toggle('is-selected', selectable && selection.enabled && selection.ids.has(String(library.id)));
      const button = node('button', 'library-tile'); button.type = 'button'; button.setAttribute('aria-label', `打开${libraryLabel(library)} ${library.name}`);
      const montage = node('div', 'library-montage');
      const placeholder = libraryIcon(library);
      placeholder.classList.add('library-cover-placeholder');
      if (composite) {
        montage.classList.add('is-composite'); const image = node('img'); image.alt = ''; image.decoding = 'async';
        queueCover(image, composite, !eager);
        image.addEventListener('error', () => { image.remove(); }, { once: true }); montage.append(image);
      } else if (previews.length) {
        montage.dataset.count = previews.length;
        previews.forEach((book, position) => montage.append(makeCover(book, 'tile-cover', !eager || position > 0, queueCover)));
      }
      montage.append(placeholder);
      const info = node('div', 'library-tile-info'); info.append(node('strong', '', library.name), node('span', '', `${typeLabels[library.media_type] || '日漫'} · ${books.length} 本作品`));
      button.append(montage, info); button.addEventListener('click', () => selection.enabled && selectable ? toggleSelection(library.id) : selectLibrary(library.id)); card.append(button);
      if (selectable) card.append(selectionCheckbox(library.id, library.name, 'library-select'));
      const tile = {
        id: library.id, signature, coverFailed: false,
        element: card,
        // The lazy loader discards detached images, so register only once mounted.
        loadCovers: () => coverRequests.splice(0).forEach(({ image, url, lazy }) => Performance.loadCover(image, url, lazy)),
      };
      for (const { image } of coverRequests) {
        image.addEventListener('load', () => {
          image.classList.add('is-cover-ready');
          placeholder.remove();
        }, { once: true });
        image.addEventListener('error', () => {
          tile.coverFailed = true;
          if (!composite) placeholder.remove();
        }, { once: true });
      }
      return tile;
    });
  }
  function resetSelection() {
    selection.enabled = false; selection.ids.clear(); selection.revision += 1;
    if ($('#library-order-dialog').open) $('#library-order-dialog').close();
    batchModels.context = null; batchModels.generation += 1; batchModels.busy = false; batchModels.ids = []; batchModels.selected.clear();
    if ($('#batch-model-dialog').open) $('#batch-model-dialog').close();
  }
  function selectionItems(books = null) {
    const kind = Batch.kind(state.view, isAdmin());
    if (kind === 'models') return state.models;
    return kind === 'libraries' ? filterLibraries() : kind === 'books' ? (books ?? filteredBooks()) : [];
  }
  function selectionContext() { return { auth: authGeneration, revision: selection.revision, view: state.view, libraryId: state.libraryId, modelId: state.modelId }; }
  function isSelectionCurrent(context) {
    return context && context.auth === authGeneration && context.revision === selection.revision && context.view === state.view && String(context.libraryId) === String(state.libraryId) && String(context.modelId) === String(state.modelId);
  }
  async function refreshAfterBatch(context) {
    // A scan poll begun before the write may contain the old model associations.
    if (state.refreshPromise) await state.refreshPromise;
    if (context.auth === authGeneration) await refreshLibrary();
  }
  function selectionCheckbox(id, name, className) {
    const input = node('input', 'selection-checkbox ' + className); input.type = 'checkbox'; input.value = String(id);
    input.hidden = !selection.enabled; input.checked = selection.ids.has(String(id)); input.disabled = selection.busy;
    input.setAttribute('aria-label', `选择 ${name}`); input.addEventListener('change', () => toggleSelection(id)); return input;
  }
  function toggleSelection(id) {
    if (selection.busy || !selection.enabled) return;
    const key = String(id); if (selection.ids.has(key)) selection.ids.delete(key); else selection.ids.add(key);
    renderSelection();
  }
  function renderSelection(books = null) {
    const kind = Batch.kind(state.view, isAdmin());
    const visible = Boolean(kind) && !(state.view === 'search' && searchMode === 'image');
    const active = visible && selection.enabled;
    $('#selection-toolbar').hidden = !active; $('#app').dataset.selecting = String(active);
    ['search', 'library-name-search', 'sort', 'series-filter'].forEach(id => { $('#' + id).disabled = selection.busy; });
    for (const media of ['photo', 'magazine']) $('#search-group-' + media).disabled = selection.busy;
    $('#selection-manage').hidden = !visible; $('#selection-manage').disabled = selection.busy;
    $('#selection-manage').setAttribute('aria-pressed', String(active));
    $('#selection-unused').hidden = !active || kind !== 'models';
    if (!visible) return;
    const items = selectionItems(books);
    selection.ids = Batch.retain(selection.ids, items);
    if (kind === 'models') {
      $('#create-model').hidden = active;
      $('#selection-manage').disabled = selection.busy || (!active && !items.length);
      const unused = Batch.unusedModels(items);
      $('#selection-unused').textContent = '只选未使用（' + unused.length + '）';
      $('#selection-unused').disabled = selection.busy || !unused.length;
    }
    $$('.selection-checkbox').forEach(input => {
      input.hidden = !active; input.checked = active && selection.ids.has(input.value); input.disabled = selection.busy;
      input.closest('article')?.classList.toggle('is-selected', input.checked);
    });
    $('#selection-toggle').textContent = '完成管理';
    $('#selection-toggle').setAttribute('aria-pressed', String(selection.enabled)); $('#selection-toggle').disabled = selection.busy;
    $('#selection-count').hidden = !selection.enabled;
    $('#selection-count').textContent = `已选择 ${selection.ids.size} ${kind === 'models' ? '位' : '项'}`;
    const limitModels = kind === 'models' && items.length > 500;
    const all = items.length > 0 && (limitModels ? selection.ids.size > 0 : items.length === selection.ids.size);
    $('#selection-all').textContent = all ? (limitModels ? '清空选择' : '取消全选') : limitModels ? '选前 500 位' : '全选';
    $('#selection-all').hidden = !selection.enabled; $('#selection-all').disabled = selection.busy || !items.length;
    const order = $('#selection-order');
    order.hidden = !active || kind !== 'libraries';
    const libraryCount = groupLibraries().length;
    order.disabled = selection.busy || libraryCount < 2;
    order.title = libraryCount < 2 ? '至少有两个媒体库时可以调整顺序' : '';
    const actions = Batch.actions(state.view, isAdmin());
    ['models', 'remove', 'scan', 'favorite', 'random'].forEach(action => {
      const button = $('#selection-' + action);
      button.hidden = !selection.enabled || !actions.includes(action) || (action === 'models' && !items.some(book => !isMagazine(book)));
      button.disabled = selection.busy || !selection.ids.size || (action === 'scan' && state.scanning);
      if (action === 'models' && items.some(book => isMagazine(book) && selection.ids.has(String(book.id)))) button.disabled = true;
    });
  }
  function openLibraryOrder() {
    if (!selection.enabled || selection.busy || Batch.kind(state.view, isAdmin()) !== 'libraries') return;
    const items = groupLibraries();
    if (items.length < 2) return;
    libraryOrderDraft = {
      view: state.view,
      auth: authGeneration,
      items,
      initialIds: items.map(item => String(item.id)),
      saving: false,
    };
    $('#library-order-title').textContent = `调整${viewLabels[state.view]}顺序`;
    $('#library-order-status').textContent = '';
    $('#library-order-error').hidden = true;
    renderLibraryOrder();
    $('#library-order-dialog').showModal();
  }
  function renderLibraryOrder() {
    const draft = libraryOrderDraft;
    const list = $('#library-order-list');
    const changed = draft.items.some((item, index) => String(item.id) !== draft.initialIds[index]);
    $('#library-order-save').disabled = draft.saving || !changed;
    $('#library-order-save').textContent = draft.saving ? '正在保存…' : '保存顺序';
    $('#library-order-close').disabled = $('#library-order-cancel').disabled = draft.saving;
    list.replaceChildren(...draft.items.map((item, index) => {
      const row = node('li', 'library-order-item');
      const name = node('span', 'library-order-name', item.name);
      name.title = item.name;
      const actions = node('div', 'library-order-actions');
      for (const [step, label, direction] of [[-1, '上移', 'up'], [1, '下移', 'down']]) {
        const button = node('button', 'button button-secondary');
        button.type = 'button';
        button.dataset.move = direction;
        button.setAttribute('aria-label', `${label} ${item.name}`);
        button.append(icon(direction), node('span', '', label));
        const target = index + step;
        button.disabled = draft.saving || target < 0 || target >= draft.items.length;
        button.addEventListener('click', () => moveLibraryEntry(index, target, `[data-move="${direction}"]`));
        actions.append(button);
      }
      row.append(orderHandle(item.name, draft.saving || draft.items.length < 2), name, actions);
      return row;
    }));
  }
  function moveLibraryEntry(from, to, focus) {
    const draft = libraryOrderDraft;
    if (!draft || draft.saving) return;
    const [item] = draft.items.splice(from, 1);
    draft.items.splice(to, 0, item);
    renderLibraryOrder();
    finishOrderMove($('#library-order-list'), $('#library-order-status'), item.name, to, focus);
  }
  async function saveLibraryOrder() {
    const draft = libraryOrderDraft;
    if (!draft || draft.saving || !requireAccess()) return;
    const dialog = $('#library-order-dialog');
    const errorText = $('#library-order-error');
    const current = () => draft === libraryOrderDraft && dialog.open && draft.auth === authGeneration;
    const ids = draft.items.map(item => String(item.id));
    const kind = draft.view === 'magazines' ? 'magazine' : 'photo';
    draft.saving = true;
    errorText.hidden = true;
    renderLibraryOrder();
    try {
      await post('/api/libraries/order', { kind, ids, previous_ids: draft.initialIds });
      if (draft.auth !== authGeneration) return;
      if (state.refreshPromise) await state.refreshPromise;
      if (draft.auth !== authGeneration) return;
      await refreshLibrary({ force: true });
      if (current()) dialog.close();
      if (draft.auth === authGeneration) toast(state.libraryError ? '顺序已保存，刷新页面后可查看。' : '媒体库顺序已保存。');
    } catch (error) {
      if (!current() || error.status === 401) return;
      if (error.status === 409) {
        if (state.refreshPromise) await state.refreshPromise;
        if (!current()) return;
        await refreshLibrary({ force: true });
        if (!current()) return;
        if (!state.libraryError) {
          draft.items = groupLibraries(draft.view);
          draft.initialIds = draft.items.map(item => String(item.id));
        }
      }
      errorText.textContent = error.status === 409 && !state.libraryError ? '媒体库列表或顺序已更新，请重新调整。' : error.message;
      errorText.hidden = false;
    } finally {
      if (current()) {
        draft.saving = false;
        renderLibraryOrder();
        const save = $('#library-order-save');
        (save.disabled ? $('#library-order-cancel') : save).focus({ preventScroll: true });
      }
    }
  }
  function removeConfirmation(kind, count, name = '') {
    if (kind === 'models' && Array.isArray(name)) {
      const used = count - Batch.unusedModels(name).length;
      const names = name.slice(0, 3).map(model => '「' + model.name + '」').join('、');
      const warning = used ? `其中 ${used} 位仍在使用。移除后会解除相关作品、目录关联和媒体库默认设置。\n\n` : '';
      const target = count === 1 ? names : `${names}${count > 3 ? '等' : ''}共 ${count} 位模特`;
      return `确认移除${target}？\n\n${warning}模特资料和头像将被删除，扫描时不会自动重建。作品、源文件、阅读记录、收藏和书签都会保留。`;
    }
    if (kind === 'users') return `确认删除用户「${name}」？\n\n这会清除该用户的阅读记录、收藏、书签及个人阅读设置，并使其登录失效。共享写真库、作品资料和源文件都会保留。`;
    if (kind === 'models') return `确认删除模特「${name}」？\n\n这会删除模特资料和头像，解除作品关联及写真库的默认模特设置。作品、阅读记录、收藏、书签和源文件都会保留。\n\n扫描不会自动重新创建已删除的模特；需要时可以手动新建。`;
    if (kind === 'libraries') {
      const label = name || '写真库';
      return `确认移除 ${count} 个${label}？\n\n这会移除${label}及其作品、阅读记录、收藏和书签。源文件会保留。`;
    }
    return `确认移除 ${count} 本作品？\n\n这会移除作品及其阅读记录、收藏和书签。不会删除或修改任何源文件。已移除的作品不会在下次扫描时自动重新加入。`;
  }
  let resolveRemoval = null;
  function confirmRemoval(kind, count, name = '') {
    if (resolveRemoval) return Promise.resolve(false);
    const batchModels = kind === 'models' && Array.isArray(name);
    $('#remove-title').textContent = batchModels ? '移除模特' : kind === 'users' ? '删除用户' : kind === 'models' ? '删除模特' : kind === 'libraries' ? '移除' + (name || '写真库') : '移除作品';
    $('#remove-confirm').textContent = !batchModels && ['models', 'users'].includes(kind) ? '确认删除' : '确认移除';
    $('#remove-description').textContent = removeConfirmation(kind, count, name);
    return new Promise(resolve => { resolveRemoval = resolve; $('#remove-dialog').showModal(); $('#remove-cancel').focus(); });
  }
  function finishRemoval(confirmed = false) {
    const resolve = resolveRemoval; resolveRemoval = null;
    if ($('#remove-dialog').open) $('#remove-dialog').close();
    resolve?.(confirmed);
  }
  async function batchAction(action) {
    if (selection.busy || !selection.ids.size) return;
    const kind = Batch.kind(state.view, isAdmin()); const ids = [...selection.ids]; const context = selectionContext();
    if (!kind || !Batch.actions(state.view, isAdmin()).includes(action)) return;
    if (kind === 'libraries' && !requireAccess()) return;
    if (action === 'remove' && !requireAccess(kind === 'libraries' ? 'admin' : kind === 'models' ? 'manage_models' : 'remove_books')) return;
    if (action === 'scan' && !requireAccess('scan_libraries')) return;
    if (action === 'random') {
      const selected = new Set(ids); const books = state.books.filter(book => selected.has(String(kind === 'libraries' ? book.library_id : book.id)));
      if (!books.length) { toast('所选项目中没有可阅读的作品。'); return; }
      openBook(books[Math.floor(Math.random() * books.length)], 0); return;
    }
    if (ids.length > 500) { toast('每次最多管理 500 项，请减少选择后重试。'); return; }
    if (action === 'models') { showBatchModelForm(); return; }
    const models = kind === 'models' ? state.models.filter(model => selection.ids.has(model.id)) : null;
    const label = state.view === 'magazines' ? '杂志库' : '写真库';
    selection.busy = true; renderSelection();
    try {
      if (action === 'remove' && !await confirmRemoval(kind, ids.length, models || label)) return;
      if (!isSelectionCurrent(context)) return;
      const payload = { action, ids };
      if (action === 'favorite') payload.favorite = true;
      if (models) payload.expected_unused = Batch.unusedModels(models).map(model => model.id);
      await post('/api/' + kind + '/batch', payload);
      if (models && context.auth === authGeneration) {
        ids.forEach(id => state.selectedModels.delete(id));
        if (isSelectionCurrent(context)) resetSelection();
        await refreshAfterBatch(context);
        if (context.auth === authGeneration) toast(`已移除 ${ids.length} 位模特，作品和源文件已保留。`);
        return;
      }
      if (!isSelectionCurrent(context)) return;
      if (action === 'remove') { selection.ids.clear(); selection.enabled = false; }
      if (action === 'scan') state.scanning = true;
      await refreshAfterBatch(context);
      if (context.auth === authGeneration) toast(action === 'remove' ? '已移除所选记录，源文件保留。' : action === 'favorite' ? '所选作品已收藏。' : `已开始扫描所选${label}。`);
    } catch (error) {
      if (context.auth === authGeneration && error.status !== 401) {
        toast(error.message);
        if (models && [404, 409].includes(error.status)) {
          if (isSelectionCurrent(context)) selection.ids.clear();
          await refreshAfterBatch(context);
        }
      }
    }
    finally { if (context.auth === authGeneration) { selection.busy = false; renderLibrary(); } }
  }
  function closeBatchModelForm() {
    if (batchModels.busy) return;
    if ($('#batch-model-dialog').open) $('#batch-model-dialog').close();
  }
  function syncBatchModelForm() {
    const empty = !batchModels.selected.size;
    $('#batch-model-selection').textContent = `已选择 ${batchModels.selected.size} 位模特`;
    $('#batch-model-clear-field').hidden = !empty;
    if (!empty) $('#batch-model-clear').checked = false;
    $$('input, button', $('#batch-model-form')).forEach(input => { input.disabled = batchModels.busy; });
    $('#batch-model-save').disabled = batchModels.busy || (empty && !$('#batch-model-clear').checked);
    $('#batch-model-save').textContent = batchModels.busy ? '保存中…' : empty ? '清除关联' : '保存';
  }
  function renderBatchModels() {
    renderModelOptions($('#batch-model-options'), $('#batch-model-search').value, batchModels.selected, syncBatchModelForm);
    syncBatchModelForm();
  }
  function showBatchModelForm() {
    if (!requireAccess('edit_metadata') || selection.busy || !selection.ids.size) return;
    batchModels.ids = [...selection.ids]; batchModels.context = selectionContext(); batchModels.generation += 1; batchModels.busy = false;
    const ids = new Set(batchModels.ids); batchModels.selected = Batch.initialModelIds(state.books.filter(book => ids.has(String(book.id))));
    $('#batch-model-description').textContent = `替换所选 ${ids.size} 本作品关联的模特。`;
    $('#batch-model-search').value = ''; $('#batch-model-new').value = ''; $('#batch-model-new-row').hidden = true;
    $('#batch-model-show-new').setAttribute('aria-expanded', 'false'); $('#batch-model-clear').checked = false; $('#batch-model-error').hidden = true;
    renderBatchModels(); $('#batch-model-dialog').showModal(); $('#batch-model-search').focus();
  }
  async function createBatchModel() {
    if (!requireAccess('manage_models') || batchModels.busy || !isSelectionCurrent(batchModels.context)) return;
    const name = $('#batch-model-new').value.trim(); if (!name) { $('#batch-model-new').focus(); return; }
    const generation = batchModels.generation; const context = batchModels.context;
    batchModels.busy = true; selection.busy = true; syncBatchModelForm(); renderSelection(); $('#batch-model-error').hidden = true;
    try {
      const result = await post('/api/models', { name });
      if (generation !== batchModels.generation || !isSelectionCurrent(context)) return;
      const existing = state.models.find(model => String(model.id) === String(result.model.id));
      if (existing) Object.assign(existing, result.model); else state.models.push(result.model);
      state.models.sort((a, b) => collator.compare(a.name, b.name)); updateCounts();
      batchModels.selected.add(String(result.model.id)); $('#batch-model-new').value = ''; $('#batch-model-search').value = '';
      $('#batch-model-new-row').hidden = true; $('#batch-model-show-new').setAttribute('aria-expanded', 'false'); renderBatchModels();
    } catch (error) {
      if (generation === batchModels.generation && context.auth === authGeneration && error.status !== 401) { $('#batch-model-error').textContent = error.message; $('#batch-model-error').hidden = false; }
    } finally {
      if (generation === batchModels.generation && context.auth === authGeneration) { batchModels.busy = false; selection.busy = false; syncBatchModelForm(); renderSelection(); }
    }
  }
  async function saveBatchModels(event) {
    event.preventDefault();
    if (!requireAccess('edit_metadata') || batchModels.busy || !isSelectionCurrent(batchModels.context)) return;
    const modelIds = [...batchModels.selected];
    if (!modelIds.length && !$('#batch-model-clear').checked) { $('#batch-model-clear').focus(); return; }
    if (modelIds.length > 100) { $('#batch-model-error').textContent = '每次最多关联 100 位模特。'; $('#batch-model-error').hidden = false; return; }
    const ids = [...batchModels.ids]; const generation = batchModels.generation; const context = batchModels.context;
    batchModels.busy = true; selection.busy = true; syncBatchModelForm(); renderSelection(); $('#batch-model-error').hidden = true;
    try {
      await post('/api/books/batch', { action: 'models', ids, model_ids: modelIds });
      if (generation !== batchModels.generation || !isSelectionCurrent(context)) return;
      // Reflect the successful write even if a subsequent catalog refresh loses its connection.
      const changed = new Set(ids); const models = modelIds.map(id => state.models.find(model => String(model.id) === id)).filter(Boolean);
      state.books.forEach(book => { if (changed.has(String(book.id))) book.models = models; });
      selection.ids = Batch.retain(selection.ids, selectionItems());
      await refreshAfterBatch(context);
      if (generation !== batchModels.generation || context.auth !== authGeneration) return;
      batchModels.busy = false; $('#batch-model-dialog').close(); toast('所选作品的模特已更新。');
    } catch (error) {
      if (generation === batchModels.generation && context.auth === authGeneration && error.status !== 401) { $('#batch-model-error').textContent = error.message; $('#batch-model-error').hidden = false; }
    } finally {
      if (context.auth === authGeneration) { selection.busy = false; if (generation === batchModels.generation) { batchModels.busy = false; syncBatchModelForm(); } renderLibrary(); }
    }
  }
  async function removeCurrent(kind) {
    if (!requireAccess(kind === 'libraries' ? 'admin' : 'remove_books')) return;
    const id = kind === 'libraries' ? state.editingLibrary : state.editingBook?.id;
    const library = currentLibrary();
    const group = libraryGroup(library);
    if (!id || selection.busy || !await confirmRemoval(kind, 1, libraryLabel(library))) return;
    selection.busy = true;
    const remove = $(kind === 'libraries' ? '#library-remove' : '#metadata-remove'); remove.disabled = true;
    const save = $(kind === 'libraries' ? '#library-save' : '#metadata-save'); save.disabled = true;
    try {
      await post('/api/' + kind + '/' + encodeURIComponent(id) + '/remove', {});
      if (kind === 'books' && ['book', 'reader'].includes(routing.current.view) && routing.current.id === String(id)) commitRoute(Routes.base(routing.current), { replace: true });
      if (kind === 'libraries' && routing.current.view === 'library' && routing.current.id === String(id)) commitRoute({ view: group }, { replace: true });
      $(kind === 'libraries' ? '#library-dialog' : '#metadata-dialog').close();
      if (kind === 'books' && $('#book-detail').open) $('#book-detail').close();
      resetSelection(); await refreshLibrary();
      if (kind === 'libraries') navigate(group);
      toast('已移除记录，源文件保留。');
    } catch (error) { if (error.status !== 401) toast(error.message); }
    finally { selection.busy = false; remove.disabled = false; save.disabled = false; renderLibrary(); }
  }
  function renderSeries() {
    const select = $('#series-filter'); const books = scopedBooks(); const series = [...new Set(books.filter(book => !isImageVolume(book)).map(book => book.series).filter(Boolean))].sort(collator.compare);
    if (state.series && !series.includes(state.series)) state.series = '';
    select.replaceChildren(new Option('所有系列', ''), ...series.map(name => new Option(name, name))); select.value = state.series;
    select.parentElement.hidden = !series.length || (state.view === 'library' && isImageVolume(currentLibrary()));
  }
  function renderEmpty() {
    $('#empty-state').hidden = false; const library = currentLibrary();
    const magazine = state.view === 'magazines' || (state.view === 'library' && isMagazine(library));
    const label = magazine ? '杂志库' : '写真库';
    const group = magazine ? 'magazines' : 'libraries';
    const onboarding = !groupLibraries(group).length && ['home', 'libraries', 'magazines'].includes(state.view);
    const raw = ['libraries', 'magazines'].includes(state.view) || (!state.query.trim() && !state.series);
    $('#empty-title').textContent = onboarding ? `从第一个${label}开始。` : !raw ? '没有找到匹配的作品。' : { library: state.scanning ? `正在扫描${label}…` : `这个${label}还没有作品。`, recent: '阅读记录将从这里开始。', favorite: '把喜欢的作品留在这里。', search: '没有找到匹配的作品。', bookmarks: '为喜欢的页面留一个位置。', models: '认识藏馆中的每一位模特。', model: '还没有关联这位模特的作品。' }[state.view] || '这里暂时没有内容。';
    $('#empty-description').textContent = onboarding ? `创建${label}，设置目录与阅读习惯。` : !raw ? '试试作品名称、杂志资料或模特名称，或调整筛选条件。' : { library: `将作品放入 ${library?.path || '/library'}，扫描后会自动入库。`, recent: '打开任意作品，Gravelle会记录每次阅读的位置和时间。', favorite: '点击作品旁的爱心，或在详情页收藏作品。', search: '在上方搜索写真和杂志。', bookmarks: '阅读时点击书签按钮，保存当前页并添加备注。', models: '新建模特，再到作品的“编辑资料”中关联。一部作品可以关联多位模特。', model: '在作品的“编辑资料”中选择这位模特。' }[state.view] || '';
    if (state.view === 'search') {
      const selected = state.searchMedia === 'magazine' ? '杂志库' : '写真库';
      $('#empty-title').textContent = `${selected}中没有匹配结果`;
      $('#empty-description').textContent = '可以切换分类，或修改搜索词。';
    }
    const showGuide = ['home', 'libraries', 'magazines', 'library'].includes(state.view) && raw && isAdmin();
    $('#folder-guide').hidden = !showGuide; $('#empty-scan').hidden = !showGuide || !can('scan_libraries'); $('#empty-hint').hidden = !showGuide;
    $('#empty-scan').disabled = state.scanning;
    $('#folder-guide strong').textContent = magazine ? '杂志库 / 单本杂志 /' : '写真库 / 单本写真 /';
    $('#empty-hint').textContent = magazine ? '支持图片文件夹、ZIP、RAR 和图片型 EPUB' : '支持图片文件夹、ZIP / CBZ · 阅读记录在设备间同步';
    $('#empty-scan span').textContent = onboarding ? `创建第一个${label}` : state.scanning ? '扫描中…' : `扫描${label}`;
    if (onboarding && visibleLibraries.loaded && visibleLibraries.libraries.some(item => libraryGroup(item) === group)) { $('#empty-title').textContent = `暂无显示的${label}。`; $('#empty-description').textContent = '可在“编辑用户信息”的“媒体库显示”中选择要显示的库。'; $('#empty-scan').hidden = true; $('#folder-guide').hidden = true; $('#empty-hint').hidden = true; }
    else if (onboarding && !isAdmin()) { $('#empty-title').textContent = `暂无可访问的${label}。`; $('#empty-description').textContent = `请联系管理员分配${label}访问权限。`; }
  }
  function renderNotice() {
    const notice = $('#notice'); notice.replaceChildren(); notice.classList.toggle('error', Boolean(state.libraryError));
    if (state.libraryError) { notice.append(node('span', '', state.libraryError)); const retry = node('button', '', '重新连接'); retry.addEventListener('click', reconnectLibrary); notice.append(retry); notice.hidden = false; }
    else notice.hidden = true;
  }
  function renderBookmarks() {
    $('#bookmark-list').replaceChildren(...state.bookmarks.map(bookmark => {
      const book = bookmark.book || state.books.find(item => item.id === bookmark.book_id); if (!book) return node('div');
      const row = node('article', 'bookmark-card'); const open = node('button', 'bookmark-open'); open.type = 'button'; const image = node('img'); image.alt = `${book.title}第 ${bookmark.page + 1} 页`; Performance.loadCover(image, pageUrl(book, bookmark.page, 800));
      const info = node('div'); info.append(node('h3', '', book.title), node('p', 'bookmark-location', `第 ${bookmark.page + 1} 页 · ${book.library_name || ''}`), node('p', 'bookmark-note', bookmark.note || '无备注'), node('small', '', formatDate(bookmark.created_at, true))); open.append(image, info); open.setAttribute('aria-label', `打开书签 ${book.title} 第 ${bookmark.page + 1} 页`); open.addEventListener('click', () => openBook(book, bookmark.page, null, { position: bookmark.position }));
      const remove = node('button', 'icon-button bookmark-remove'); remove.append(icon('close')); remove.setAttribute('aria-label', `移除书签 ${book.title} 第 ${bookmark.page + 1} 页`); remove.addEventListener('click', async () => { remove.disabled = true; try { await post('/api/bookmarks/' + encodeURIComponent(bookmark.id) + '/delete', {}); state.bookmarks = state.bookmarks.filter(item => item.id !== bookmark.id); renderLibrary(); toast('书签已移除。'); } catch (error) { toast(error.message); remove.disabled = false; } }); row.append(open, remove); return row;
    }));
  }
  function renderModels() {
    const grid = $('#models-grid');
    const managing = selection.enabled && Batch.kind(state.view, isAdmin()) === 'models';
    grid.replaceChildren(...state.models.map(model => {
      const card = node('article', 'model-card');
      const open = node(managing ? 'label' : 'button', 'model-open');
      const portrait = node('span', 'model-portrait');
      portrait.append(modelAvatar(model));
      open.append(portrait, node('strong', '', model.name), node('small', '', `${model.book_count || 0} 本作品`));
      card.append(open);
      if (managing) {
        const choice = node('span', 'model-choice');
        const input = selectionCheckbox(model.id, model.name, 'model-select');
        card.classList.toggle('is-selected', input.checked);
        choice.append(input);
        open.append(choice, node('small', 'model-usage', model.unused ? '未使用' : '使用中'));
        boardControls.mountToggle(input, { scope: grid });
      } else {
        open.setAttribute('aria-label', `查看模特 ${model.name} 的作品`);
        open.addEventListener('click', () => navigate('model', { modelId: model.id }));
        if (can('manage_models')) {
          const edit = node('button', 'model-edit', '编辑');
          edit.addEventListener('click', () => showModelForm(model));
          card.append(edit);
        }
      }
      return card;
    }));
  }
  function loadSettingsAccess() {
    if (settingsAccessRequest || !isAdmin() || !state.session?.authenticated || (settingsAccessReadAt && Date.now() - settingsAccessReadAt < 30000)) return;
    const link = $('#settings-lan-url');
    const generation = settingsAccessGeneration;
    if (!settingsAccessReadAt) { link.textContent = '正在获取…'; link.removeAttribute('href'); }
    const operation = (async () => {
      try {
        const result = await api('/api/access');
        if (!state.session?.authenticated || generation !== settingsAccessGeneration) return;
        let address = null;
        try {
          const url = new URL(result.lan_url);
          if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) address = url.href;
        } catch (_) { /* No confirmed local-network address is available. */ }
        link.textContent = address ? address.replace(/\/$/, '') : '暂不可用';
        if (address) link.href = address; else link.removeAttribute('href');
        settingsAccessReadAt = Date.now();
      } catch (error) {
        if (error.status !== 401 && generation === settingsAccessGeneration) { link.textContent = '暂不可用'; link.removeAttribute('href'); settingsAccessReadAt = Date.now(); }
      } finally { if (settingsAccessRequest === operation) settingsAccessRequest = null; }
    })();
    settingsAccessRequest = operation;
  }
  function trustedUpdateReleaseUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) return null;
      if (!/^\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/releases\/tag\/v?[0-9]+\.[0-9]+\.[0-9]+$/.test(url.pathname)) return null;
      return url.href;
    } catch (_) { return null; }
  }
  async function checkUpdates() {
    if (!requireAccess() || settingsUpdateRequest || !state.session?.authenticated) return;
    const generation = settingsUpdateGeneration;
    const button = $('#check-updates');
    const status = $('#update-status');
    const release = $('#update-release');
    button.disabled = true;
    button.textContent = '正在检查…';
    status.dataset.status = 'checking';
    status.textContent = '正在通过 GitHub 检查稳定版本…';
    release.hidden = true;
    release.removeAttribute('href');
    const operation = (async () => {
      try {
        const result = await api('/api/updates');
        if (generation !== settingsUpdateGeneration || !state.session?.authenticated) return;
        const known = ['available', 'up_to_date', 'unconfigured', 'error'];
        if (!known.includes(result.status)) throw new ApiError('无法识别版本检查结果，请重试。', 0);
        status.dataset.status = result.status;
        status.textContent = String(result.message || '版本检查已完成。');
        if (result.status === 'available') {
          const url = trustedUpdateReleaseUrl(result.release_url);
          if (!url) throw new ApiError('发布页面地址无效，请稍后重试。', 0);
          release.href = url;
          release.hidden = false;
        }
      } catch (error) {
        if (generation !== settingsUpdateGeneration || error.status === 401) return;
        status.dataset.status = 'error';
        status.textContent = error.message + ' 可以稍后重试。';
      } finally {
        if (generation === settingsUpdateGeneration) {
          button.disabled = false;
          button.textContent = status.dataset.status === 'error' ? '重试检查' : '检查新版本';
        }
        if (settingsUpdateRequest === operation) settingsUpdateRequest = null;
      }
    })();
    settingsUpdateRequest = operation;
    return operation;
  }
  const settingsSectionLabels = { service: '服务与数据', users: '用户管理', interface: '界面设置', performance: '性能设置', network: '网络设置', reading: '阅读偏好', transcoding: '图片优化', 'image-search': '图片搜索', cache: '缓存管理', storage: '存储管理', shares: '我的分享' };
  function ensureImageSearchUI() {
    if (imageSearchUI) return;
    imageSearchSettings = node('section'); imageSearchSettings.id = 'image-search-settings'; imageSearchSettings.hidden = true;
    const spinner = $('#sidebar-index-spinner');
    window.GravelleIndexControls.mountSpinner(spinner);
    imageSearchUI = window.GravelleImageSearchUI.create({
      searchHost: $('#image-search-panel'), settingsHost: imageSearchSettings, api, post, openBook, isAdmin, toast,
      mountScope: window.GravelleIndexControls.mountScope,
      createActionButton,
      mountFileUpload: boardControls?.mountFileUpload,
      mountSwitch: boardControls?.mountSwitch,
      onActivity: working => {
        spinner.hidden = !working;
        if (working) spinner.parentElement.setAttribute('aria-label', '搜索，正在建立图片索引');
        else spinner.parentElement.removeAttribute('aria-label');
      },
      onTaskRuns: runs => {
        messageState.taskRuns = runs;
        if (!$('#message-center').hidden) renderTaskRuns(isAdmin());
      },
      onOpenRuns: () => {
        navigate('messages');
        $('#message-task-title').focus({ preventScroll: true });
      },
      onManage: () => navigate('settings', { section: 'image-search' }),
      onOpenFailure: async (bookId, page) => { const generation = authGeneration; try { const book = await api(bookUrl(bookId)); if (generation === authGeneration && isAdmin()) await openBook(book, page); } catch (error) { if (generation === authGeneration && error.status !== 401) toast(error.message); } },
    });
  }
  function changeSearchMode(mode, keepFocus = false) {
    catalogSearch?.cancel(); $('#search').value = state.query;
    if (selection.busy) return;
    navigate('search', { image: mode === 'image', query: state.query, series: state.series, keepFocus });
  }
  function changeSearchMedia(media) {
    if (selection.busy || state.view !== 'search' || searchMode !== 'text') return;
    catalogSearch?.flush();
    if (state.searchMedia === media) return;
    saveListPosition();
    cancelListRestoration();
    state.searchMedia = media;
    renderLibrary();
    syncViewRoute();
  }
  function renderSearchGroups(results) {
    $('#search-result-groups').hidden = !results;
    if (!results) return;
    for (const media of ['photo', 'magazine']) {
      const button = $('#search-group-' + media);
      button.setAttribute('aria-pressed', String(media === results.media));
      $('span', button).textContent = state.loading ? '' : String(results[media].length);
    }
  }
  function ensureSettingsLayout() {
    if (settingsLayout) return;
    ensureImageSearchUI();
    const host = $('#settings-page'); const panels = Array.from(host.children);
    const sections = ['service', 'users', 'interface', 'performance', 'reading'];
    const index = node('div', 'settings-menu'); index.id = 'settings-menu';
    const back = node('button', 'button button-secondary settings-back', '返回设置'); back.type = 'button'; back.prepend(icon('left')); back.addEventListener('click', () => navigate('settings'));
    const items = {};
    Object.entries(settingsSectionLabels).filter(([section]) => !['service', 'users', 'shares'].includes(section)).forEach(([section, title]) => {
      const entry = node('button', 'settings-menu-item'); entry.type = 'button'; entry.dataset.settingsSection = section;
      const symbol = node('span', 'settings-menu-icon'); symbol.append(icon({ service: 'folder', users: 'person', interface: 'sun', performance: 'performance', reading: 'book', transcoding: 'optimization', 'image-search': 'image-search', cache: 'cache', storage: 'folder', network: 'network', shares: 'share' }[section]));
      const content = node('span', 'settings-menu-content'); content.append(node('strong', '', title)); const detail = node('small'); content.append(detail); entry.append(symbol, content, icon('right')); entry.addEventListener('click', () => navigate('settings', { section })); index.append(entry); items[section] = { entry, detail };
    });
    const transcode = node('section'); transcode.id = 'transcoding-settings'; transcode.hidden = true;
    const cache = node('section'); cache.id = 'cache-management-settings'; cache.hidden = true;
    host.replaceChildren(back, panels[0], panels[1], index, ...panels.slice(2), transcode, imageSearchSettings, cache, sharingSettings, networkSettings, storageUI.host);
    settingsLayout = { index, back, items, panels: Object.fromEntries(sections.map((section, position) => [section, panels[position]])), transcode, cache };
    transcodingUI = window.GravelleTranscodingUI.create({ host: transcode, api, post, toast, mountFilter: window.GravelleOptimizationFilter.mount, mountSelect: window.GravelleFormSelect?.mount, boardControls: window.GravelleBoardControls, onCatalogChange: () => refreshLibrary(), onFiltersChange: () => { cancelListRestoration(); saveListPosition(); }, onRender: restoreListPosition, onTabChange: tab => { state.settingsTab = tab === 'tasks' ? '' : tab; syncViewRoute(); } });
    cacheManagementUI = window.GravelleCacheManagementUI.create({ host: cache, api, post, toast, createActionButton, mountNumberField: boardControls?.mountNumberField, onCatalogChange: () => refreshLibrary() });
  }
  function renderSettings() {
    ensureSettingsLayout();
    const section = state.settingsSection;
    settingsLayout.index.hidden = Boolean(section); settingsLayout.back.hidden = !section;
    Object.entries(settingsLayout.panels).forEach(([key, panel]) => { panel.hidden = ['service', 'users'].includes(key) ? Boolean(section) || key === 'service' && !isAdmin() : key !== section; });
    settingsLayout.items.transcoding.entry.hidden = !isAdmin();
    settingsLayout.items['image-search'].entry.hidden = !isAdmin();
    settingsLayout.items.cache.entry.hidden = !isAdmin();
    settingsLayout.items.network.entry.hidden = !isAdmin();
    settingsLayout.items.storage.entry.hidden = !isAdmin();
    const subtitles = { service: '版本、连接与访问地址', users: state.session?.user?.username || '当前账户与子账户', interface: interfaceTheme() === 'light' ? '亮色主题' : '暗色主题', performance: '后台任务、自动扫描与加载', reading: '图片适配与阅读背景', transcoding: '规则、作品与后台任务', 'image-search': '图片索引与后台任务', cache: '空间占用与缓存清理', storage: '本地目录与网盘连接', network: 'HTTPS、安全入口与分享设置' };
    Object.entries(settingsLayout.items).forEach(([key, value]) => { value.detail.textContent = subtitles[key]; });
    $('#subaccounts-setting').hidden = !isAdmin();
    renderSubaccountSummary();
    if (isAdmin() && !section) loadUsers();
    Object.keys(defaultPrefs).forEach(key => { $('#pref-' + key).value = state.prefs[key]; });
    const version = state.session?.version;
    $('#settings-version').textContent = version ? `v${String(version).replace(/^v/, '')}` : '—';
    $('#settings-connection').textContent = state.libraryError ? '连接异常 · ' + state.libraryError : '已连接';
    $('#settings-connection').classList.toggle('connection-error', Boolean(state.libraryError));
    $('#interface-theme').value = interfaceTheme();
    renderAccount();
    if (!section) loadSettingsAccess();
    if (section === 'performance') window.GravellePerformance?.render();
    if (section === 'transcoding' && isAdmin()) transcodingUI.show(state.settingsTab); else transcodingUI.hide();
    imageSearchSettings.hidden = section !== 'image-search' || !isAdmin();
    if (section === 'image-search' && isAdmin()) imageSearchUI.showSettings(); else imageSearchUI.hideSettings();
    settingsLayout.cache.hidden = section !== 'cache' || !isAdmin();
    if (section === 'cache' && isAdmin()) cacheManagementUI.show(); else cacheManagementUI.hide();
    if (section === 'shares' && isAdmin()) sharingUI.showManagement(); else sharingUI.hideManagement();
    if (section === 'network' && isAdmin()) networkSettingsUI.show(); else networkSettingsUI.hide();
    if (section === 'storage' && isAdmin()) storageUI.show(); else storageUI.hide();
  }
  function renderSubaccountSummary() {
    const count = $('#subaccounts-count');
    if (!isAdmin()) { count.textContent = ''; return; }
    if (userManagement.loaded) {
      const total = userManagement.users.filter(Users.canManage).length;
      count.textContent = `${total} 个子账户${userManagement.loading ? ' · 正在更新…' : userManagement.error ? ' · 更新失败' : ''}`;
    } else count.textContent = userManagement.loading ? '正在读取…' : userManagement.error ? '暂时无法读取数量' : '尚未读取';
  }
  function renderUsers() {
    renderSubaccountSummary();
    $('#user-create').disabled = userManagement.loading || userManagement.busy || !userManagement.loaded;
    $('#users-list').setAttribute('aria-busy', String(userManagement.busy || userManagement.loading));
    $('#users-close').disabled = userManagement.busy; $('#users-done').disabled = userManagement.busy;
    const users = userManagement.users.filter(Users.canManage);
    $('#users-list').replaceChildren(...users.map(user => {
      const row = node('div', 'user-list-row'); const info = node('div', 'user-list-info');
      info.append(node('strong', '', user.username), node('span', 'user-list-summary', user.role === 'admin' ? '管理员 · 全部写真库' : `${user.enabled ? '已启用' : '已禁用'} · ${user.library_ids?.length || 0} 个媒体库`)); row.append(info);
      if (Users.canManage(user)) {
        const actions = node('div', 'user-list-actions'); const edit = node('button', 'button button-secondary', '编辑'); edit.type = 'button'; edit.disabled = userManagement.busy; edit.setAttribute('aria-label', `编辑用户 ${user.username}`); edit.addEventListener('click', () => showUserForm(user));
        const toggle = node('button', 'button button-secondary', user.enabled ? '禁用' : '启用'); toggle.type = 'button'; toggle.disabled = userManagement.busy; toggle.setAttribute('aria-label', `${user.enabled ? '禁用' : '启用'}用户 ${user.username}`); toggle.addEventListener('click', () => toggleUser(user)); actions.append(edit, toggle); row.append(actions);
      }
      return row;
    }));
    if (!users.length && userManagement.loaded && !userManagement.loading) $('#users-list').append(node('p', 'field-hint users-empty', '暂无子账户。'));
  }
  function showUsersList() {
    if (!requireAccess()) return;
    if (!$('#users-dialog').open) $('#users-dialog').showModal();
    loadUsers(true);
  }
  async function loadUsers(force = false) {
    if (!isAdmin() || (userManagement.loading && !force) || (userManagement.loaded && !force && Date.now() - userManagement.updatedAt < 30000)) return;
    const generation = userManagement.generation; const request = ++userManagement.request;
    userManagement.loading = true; userManagement.error = false; $('#users-status').textContent = '正在读取用户…'; renderUsers();
    try {
      const result = await api('/api/users');
      if (generation !== userManagement.generation || request !== userManagement.request || !isAdmin()) return;
      if (!Array.isArray(result?.users) || !Array.isArray(result?.libraries)) throw new Error('无法读取子账户资料，请重试。');
      userManagement.users = result.users; userManagement.libraries = result.libraries;
      userManagement.loaded = true; userManagement.updatedAt = Date.now(); $('#users-status').textContent = '';
    } catch (error) {
      if (generation === userManagement.generation && request === userManagement.request && error.status !== 401) {
        userManagement.error = true;
        $('#users-status').textContent = error.message;
        const retry = node('button', 'button button-secondary', '重试'); retry.type = 'button'; retry.addEventListener('click', () => loadUsers(true)); $('#users-status').append(document.createTextNode(' '), retry);
      }
    } finally { if (generation === userManagement.generation && request === userManagement.request) { userManagement.loading = false; renderUsers(); } }
  }
  function setUserBusy(busy) {
    userManagement.busy = busy;
    renderUsers();
  }
  async function showUserForm(user = null) {
    const dialog = $('#user-dialog');
    if (!requireAccess() || userManagement.busy || dialog.open) return;
    const generation = userManagement.generation;
    if (!userManagement.loaded) await loadUsers();
    if (generation !== userManagement.generation || !isAdmin() || !userManagement.loaded || dialog.open) return;
    if (user && !Users.canManage(user)) return;
    const endpoint = user ? '/api/users/' + encodeURIComponent(user.id) : '/api/users';
    const current = () => generation === userManagement.generation && isAdmin() && dialog.open;
    async function submit(path, data, message) {
      if (!current() || userManagement.busy) return;
      setUserBusy(true);
      try {
        await post(path, data);
        if (!current()) return;
        dialog.close();
        userManagement.loaded = false;
        await loadUsers(true);
        if (generation === userManagement.generation && isAdmin()) toast(message);
      } finally {
        if (generation === userManagement.generation) setUserBusy(false);
      }
    }
    boardControls.openAccountPage(dialog, {
      managed: true, user, users: Users, libraries: userManagement.libraries,
      save(data) {
        const message = !user ? '用户已创建。' : data.password ? '用户资料与密码已更新，其登录已失效。' : '用户资料已更新。';
        return submit(endpoint, data, message);
      },
      async remove() {
        if (!current() || !Users.canManage(user) || !await confirmRemoval('users', 1, user.username)) return;
        await submit(endpoint + '/delete', {}, '用户及其个人记录已删除，共享资料和源文件保留。');
      },
    });
  }
  async function toggleUser(user) {
    if (!requireAccess() || !Users.canManage(user) || userManagement.busy) return;
    const generation = userManagement.generation; setUserBusy(true); $('#users-status').textContent = '';
    try { await post('/api/users/' + encodeURIComponent(user.id), { enabled: !user.enabled }); await loadUsers(true); toast(user.enabled ? '用户已禁用，其登录已失效。' : '用户已启用。'); }
    catch (error) { if (generation === userManagement.generation && error.status !== 401) $('#users-status').textContent = error.message; }
    finally { if (generation === userManagement.generation) setUserBusy(false); }
  }
  async function loadVisibleLibraries(force = false) {
    if (!state.session?.authenticated || (visibleLibraries.loaded && !force)) return;
    const generation = ++visibleLibraries.generation;
    try {
      const result = await api('/api/my-libraries');
      if (generation !== visibleLibraries.generation) return;
      visibleLibraries.libraries = result.libraries || [];
      visibleLibraries.loaded = true;
      if (state.loaded && !$('#empty-state').hidden && ['home', 'libraries', 'magazines'].includes(state.view)) renderEmpty();
      return visibleLibraries.libraries;
    } catch (error) {
      // The startup prefetch is optional. An explicit request can be retried in the editor.
      if (force && generation === visibleLibraries.generation) throw error;
    }
  }
  function renderPagination(container, page, onChange) {
    if (window.GravelleBoardControls) return window.GravelleBoardControls.renderPagination(container, page, onChange);
    container.setAttribute('role', 'navigation');
    container.setAttribute('aria-label', container.dataset.paginationLabel);
    container.replaceChildren();
    const previous = node('button', 'button button-secondary', '上一页'); previous.type = 'button'; previous.disabled = page.page === 0; previous.addEventListener('click', () => onChange(page.page - 1));
    const current = node('span', '', `第 ${page.page + 1} / ${page.count} 页`); current.setAttribute('aria-live', 'polite');
    const next = node('button', 'button button-secondary', '下一页'); next.type = 'button'; next.disabled = page.page >= page.count - 1; next.addEventListener('click', () => onChange(page.page + 1));
    container.append(previous, current, next); container.hidden = page.count < 2;
  }
  function stopCatalogFlow() {
    catalogFlow.observer?.disconnect(); catalogFlow.observer = null; catalogFlow.epoch += 1;
    cancelAnimationFrame(catalogFlow.frame); catalogFlow.frame = 0;
    catalogFlow.resizing = false; catalogFlow.resizeAnchor = null;
  }

  function currentCatalogAnchor() {
    const card = $$('#book-grid .book-open').find(element => { const rect = element.getBoundingClientRect(); return rect.bottom > 0 && rect.top < innerHeight; });
    return card ? { id: card.dataset.bookId, offset: card.getBoundingClientRect().top } : null;
  }
  function measureCatalogMetrics() {
    const grid = $('#book-grid'); const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(value => parseFloat(value) > 0).length;
    const sample = $('.book-card', grid); if (!columns || !sample?.catalogParts) return null;
    const parts = sample.catalogParts; const original = { hidden: parts.meta.hidden, text: parts.meta.textContent };
    // Measure the natural button, not the row-stretched article. Rows may have
    // dates on only some cards; both heights are needed for exact spacers.
    parts.meta.hidden = true; const compact = parts.open.getBoundingClientRect().height;
    parts.meta.hidden = false; parts.meta.textContent = '日期'; const expanded = parts.open.getBoundingClientRect().height;
    parts.meta.hidden = original.hidden; parts.meta.textContent = original.text;
    return compact > 0 ? { columns, compact, date: Math.max(0, expanded - compact), gap: parseFloat(getComputedStyle(grid).rowGap) || 0 } : null;
  }
  function catalogBookHasDate(book) {
    return state.view === 'recent' && book.progress || state.view === 'home' || state.view !== 'recent' && ['added', 'added_asc'].includes(state.sort) || Boolean(book.release_date);
  }
  function rebuildCatalogLayout() {
    const metrics = measureCatalogMetrics();
    if (!metrics) { catalogFlow.layout = null; return; }
    const books = catalogFlow.books; const count = Math.min(books.length, catalogPaging.revealed);
    catalogFlow.layout = Catalog.createGridLayout({ count, columns: metrics.columns, gap: metrics.gap,
      rowHeight(row) { return metrics.compact + (books.slice(row * metrics.columns, Math.min(count, (row + 1) * metrics.columns)).some(catalogBookHasDate) ? metrics.date : 0); } });
  }
  function renderCatalogWindow({ anchor = null, focusIndex = null } = {}) {
    const grid = $('#book-grid'); const layout = catalogFlow.layout;
    if (!layout || reader.open || $('#catalog-section').hidden || Performance.get().bookPageSize !== 0) return;
    const top = grid.getBoundingClientRect().top + window.scrollY;
    const focused = document.activeElement?.closest?.('.book-card')?.catalogBook?.id;
    const pinned = [catalogFlow.indices.get(String(focused)), focusIndex].filter(Number.isInteger);
    const restoring = listRestoration?.key === Routes.hash(currentViewRoute()) ? listRestoration.saved : null;
    const wanted = anchor || restoring?.anchor;
    const anchorIndex = wanted ? catalogFlow.indices.get(String(wanted.id)) : null;
    const viewportTop = Number.isInteger(anchorIndex) ? layout.offset(anchorIndex) : Math.max(0, (restoring?.y ?? window.scrollY) - top);
    const segments = layout.window({ top: viewportTop, height: innerHeight, pinned });
    const windowKey = segments.map(segment => `${segment.start}:${segment.end}:${segment.spacer ? 1 : 0}`).join(',');
    if (catalogFlow.drawnLayout === layout && catalogFlow.drawnWindow === windowKey) { catalogFlow.anchor = currentCatalogAnchor(); return; }
    const items = segments.flatMap(segment => segment.spacer ? [{ id: '__catalog-gap-' + segment.start + '-' + segment.end, catalogSpacer: true, height: segment.height }] : catalogFlow.books.slice(segment.start, segment.end));
    grid.classList.add('catalog-windowed'); grid.setAttribute('role', 'list'); catalogCards.render(grid, items);
    $$('.book-card', grid).forEach(card => { card.setAttribute('role', 'listitem'); card.setAttribute('aria-setsize', String(catalogFlow.books.length)); card.setAttribute('aria-posinset', String(catalogFlow.indices.get(String(card.catalogBook.id)) + 1)); });
    catalogFlow.drawnLayout = layout; catalogFlow.drawnWindow = windowKey;
    catalogFlow.anchor = currentCatalogAnchor();
  }
  function scheduleCatalogWindow() {
    if (catalogFlow.frame || catalogFlow.resizing || reader.open || !catalogFlow.layout || $('#catalog-section').hidden || Performance.get().bookPageSize !== 0) return;
    catalogFlow.frame = requestAnimationFrame(() => { catalogFlow.frame = 0; renderCatalogWindow(); });
  }

  function updateCatalogCount(books, page) {
    const label = state.view === 'search' && $('#search-group-magazine').getAttribute('aria-pressed') === 'true' ? '杂志' : '作品';
    $('#results-label').textContent = state.loading ? '正在读取媒体库…' : `${books.length} 本${label}${page.flow && page.hasMore ? ` · 已显示 ${page.end}` : page.count > 1 ? ` · 当前 ${page.start + 1}–${page.end}` : ''}`;
  }

  function watchCatalogFlow(sentinel) {
    if (sentinel.hidden || typeof IntersectionObserver === 'undefined') return;
    const epoch = catalogFlow.epoch;
    catalogFlow.observer ||= new IntersectionObserver(entries => {
      if (epoch === catalogFlow.epoch && entries.some(entry => entry.isIntersecting)) loadMoreCatalogBooks();
    }, { rootMargin: '400px 0px' });
    // Re-arm after appending so a tall viewport keeps filling until the end is below it.
    catalogFlow.observer.unobserve(sentinel); catalogFlow.observer.observe(sentinel);
  }

  function catalogBatchSize() {
    const columns = getComputedStyle($('#book-grid')).gridTemplateColumns.split(' ').filter(value => parseFloat(value) > 0).length;
    return Math.max(12, Math.max(1, columns) * 3);
  }

  function updateCatalogFlowLayout() {
    if (reader.open || !state.session?.authenticated || Performance.get().bookPageSize !== 0 || $('#catalog-section').hidden) return;
    const anchor = catalogFlow.resizeAnchor || catalogFlow.anchor || currentCatalogAnchor();
    catalogFlow.batchSize = catalogBatchSize();
    rebuildCatalogLayout(); renderCatalogWindow({ anchor });
    if (anchor) { const target = $$('#book-grid .book-open').find(element => element.dataset.bookId === String(anchor.id)); if (target) window.scrollTo({ top: Math.max(0, window.scrollY + target.getBoundingClientRect().top - anchor.offset), behavior: 'instant' }); }
    catalogFlow.resizing = false; catalogFlow.resizeAnchor = null;
    scheduleCatalogWindow();
    const sentinel = $('#book-flow-sentinel');
    if (sentinel && !sentinel.hidden) watchCatalogFlow(sentinel);
  }

  function loadMoreCatalogBooks(manual = false) {
    const sentinel = $('#book-flow-sentinel');
    if (!sentinel || sentinel.hidden || reader.open || !state.session?.authenticated || Performance.get().bookPageSize !== 0 || $('#catalog-section').hidden) return;
    const start = catalogPaging.revealed;
    const page = Performance.catalogWindow(catalogFlow.books.length, 0, 0, start + catalogFlow.batchSize, catalogFlow.batchSize);
    if (page.end <= start) return;
    catalogPaging.revealed = page.end; rebuildCatalogLayout();
    if (catalogFlow.layout) renderCatalogWindow({ focusIndex: manual ? start : null });
    else catalogCards.append($('#book-grid'), catalogFlow.books.slice(start, page.end));
    updateCatalogCount(catalogFlow.books, page);
    sentinel.hidden = !page.hasMore;
    if (sentinel.hidden) catalogFlow.observer?.disconnect(); else watchCatalogFlow(sentinel);
    if (manual) $$('#book-grid .book-open').find(element => element.dataset.bookId === String(catalogFlow.books[start]?.id))?.focus({ preventScroll: true });
  }

  function renderLibrary() {
    stopCatalogFlow();
    ensureImageSearchUI();
    const imageSearch = state.view === 'search' && searchMode === 'image';
    $('#search-tabs').hidden = state.view !== 'search'; $('#image-search-panel').hidden = !imageSearch;
    ['text', 'image'].forEach(mode => { const tab = $('#search-tab-' + mode); tab.setAttribute('aria-selected', String(searchMode === mode)); tab.tabIndex = searchMode === mode ? 0 : -1; });
    imageSearchUI.syncCatalog(JSON.stringify([state.session?.user?.id, state.libraries.map(library => String(library.id)).sort(), state.books.map(book => String(book.id)).sort()]));
    if (imageSearch && !reader.open) imageSearchUI.showSearch(); else imageSearchUI.hideSearch();
    const active = document.activeElement; const focusBookId = active?.closest('#book-grid') ? active.dataset.bookId : null; const focusClass = active?.classList.contains('favorite-button') ? '.favorite-button' : '.book-open';
    $('#app').dataset.view = state.view; document.documentElement.dataset.view = state.view;
    const overview = ['libraries', 'magazines'].includes(state.view);
    const home = state.view === 'home';
    orderBrowseSections();
    updateCounts(); renderContinue(); renderNotice(); renderLibraryOverview(); renderHomeLibraries();
    $('#home-empty-preferences').hidden = !home || homePreferences.hidden.length !== homeSectionIds.length;
    $('#message-center').hidden = state.view !== 'messages';
    renderMessages();
    const catalog = !overview && !['bookmarks', 'models', 'settings', 'messages'].includes(state.view) && !imageSearch &&
      (!home || (!homePreferences.hidden.includes('latest') && (state.books.length > 0 || state.loading)));
    $('#catalog-section').hidden = !catalog; $('#bookmark-section').hidden = state.view !== 'bookmarks'; $('#models-section').hidden = state.view !== 'models'; $('#settings-page').hidden = state.view !== 'settings';
    $('#loading-state').hidden = !state.loading; $('#shelf-heading').textContent = { home: '最近加入', library: '', recent: '阅读记录', favorite: '收藏的作品', search: '', model: '关联作品' }[state.view] ?? '作品';
    $('#shelf-heading').hidden = ['library', 'search'].includes(state.view);
    $('#search').closest('.search-box').hidden = !['library', 'search', 'model', 'favorite', 'recent'].includes(state.view); $('#sort').parentElement.hidden = ['home', 'recent'].includes(state.view);
    $('.select-tools').hidden = state.view === 'home' || Array.from($('.select-tools').children).every(field => field.hidden);
    $('.shelf-meta').hidden = state.view === 'home';
    const textSearch = state.view === 'search' && !imageSearch;
    const matches = catalog ? filteredBooks({ allSearchMedia: textSearch }) : [];
    const results = textSearch ? splitSearchResults(matches) : null;
    const books = results?.visible ?? matches;
    renderSearchGroups(results);
    renderSelection(catalog ? books : null);
    const capacity = Performance.get().bookPageSize;
    const signature = JSON.stringify([state.view, state.libraryId, state.modelId, state.query, state.series, state.sort, results?.media, capacity]);
    if (catalogPaging.signature !== signature || listRestoration?.key === Routes.hash(currentViewRoute())) {
      const saved = listRestoration?.key === Routes.hash(currentViewRoute()) ? listRestoration.saved : null;
      catalogPaging.signature = signature; catalogPaging.page = saved?.page || 0; catalogPaging.revealed = saved?.revealed || 0;
    }
    const grid = $('#book-grid');
    const page = Performance.catalogWindow(books.length, catalogPaging.page, capacity, catalogPaging.revealed, catalogBatchSize());
    catalogPaging.page = page.page; catalogPaging.revealed = page.end;
    catalogFlow.books = books; catalogFlow.indices = new Map(books.map((book, index) => [String(book.id), index])); catalogFlow.batchSize = page.size;
    if (catalog && page.flow && page.end) {
      if (!$('.book-card', grid)) catalogCards.render(grid, books.slice(0, Math.min(page.end, page.size)));
      rebuildCatalogLayout();
      if (catalogFlow.layout) renderCatalogWindow();
      else catalogCards.render(grid, books.slice(0, page.end));
    } else {
      catalogFlow.layout = catalogFlow.drawnLayout = null; grid.classList.remove('catalog-windowed'); grid.removeAttribute('role'); catalogCards.render(grid, catalog ? books.slice(page.start, page.end) : []);
      $$('.book-card', grid).forEach(card => { card.removeAttribute('role'); card.removeAttribute('aria-posinset'); card.removeAttribute('aria-setsize'); });
    }
    updateCatalogCount(books, page);
    let pagination = $('#book-pagination'); if (!pagination) { pagination = node('div', 'page-pagination'); pagination.id = 'book-pagination'; pagination.dataset.paginationLabel = '作品分页'; grid.after(pagination); }
    renderPagination(pagination, page, value => { catalogPaging.page = value; renderLibrary(); $('#catalog-section').scrollIntoView({ block: 'start', behavior: 'smooth' }); }); pagination.hidden = !catalog || page.flow || page.count < 2;
    let sentinel = $('#book-flow-sentinel');
    if (!sentinel) { sentinel = node('div', 'book-flow-sentinel'); sentinel.id = 'book-flow-sentinel'; const more = node('button', 'button button-secondary', '加载更多作品'); more.type = 'button'; more.addEventListener('click', () => loadMoreCatalogBooks(true)); sentinel.append(more); pagination.after(sentinel); }
    sentinel.hidden = !catalog || !page.flow || !page.hasMore;
    watchCatalogFlow(sentinel);
    if (state.view === 'bookmarks') renderBookmarks(); else $('#bookmark-list').replaceChildren();
    if (state.view === 'models') renderModels(); else $('#models-grid').replaceChildren();
    if (state.view === 'settings') renderSettings();
    const empty = state.view === 'bookmarks' ? !state.bookmarks.length : state.view === 'models' ? !state.models.length :
      overview ? !groupLibraries().length && !state.query.trim() :
      home ? !state.libraries.length && !homePreferences.hidden.includes('libraries') : catalog && !books.length;
    $('#empty-state').hidden = state.loading || !empty || Boolean(state.libraryError && !state.loaded); if (!$('#empty-state').hidden) renderEmpty();
    if (focusBookId && !reader.open) $$(focusClass).find(element => element.dataset.bookId === focusBookId)?.focus({ preventScroll: true });
    renderedLibraryData = libraryDataSignature();
  }
  function libraryDataSignature() {
    // Compare with what is on screen, since optimistic edits can change state
    // before the server responds. Scan timestamps alone are not visible.
    const libraries = state.libraries.map(({ last_scan, ...library }) => library);
    return JSON.stringify([libraries, state.books, state.models, state.bookmarks, state.rootPath,
      state.scanning, state.scanErrors, state.loading, state.loaded, state.libraryError, state.view, state.libraryId, state.modelId, state.session?.user]);
  }
  async function refreshLibrary({ force = false } = {}) {
    if (state.refreshPromise) return state.refreshPromise; if (!state.session?.authenticated) return;
    const generation = authGeneration;
    let unchanged = false; let pollingStatus = null;
    const operation = (async () => { try {
      const session = await api('/api/session');
      if (!session.authenticated) { handleUnauthorized(); return; }
      state.session = session;
      if (String(session.user?.id) !== String(activeUser?.id)) { showLibrary(); await refreshLibrary(); return; }
      activeUser = session.user;
      const snapshot = await catalogLoader.load({ loaded: state.loaded && !state.libraryError, force });
      if (generation !== authGeneration) return;
      if (snapshot.stale) return;
      pollingStatus = snapshot.status;
      if (snapshot.unchanged) {
        unchanged = !state.loading && !state.libraryError && state.scanning === snapshot.status.scanning;
        state.scanning = snapshot.status.scanning; state.libraryError = null; return;
      }
      const { libraries, data, models, bookmarks } = snapshot;
      state.libraries = libraries.libraries || []; state.rootPath = libraries.root_path || '/library'; if (state.libraryId && !currentLibrary()) { state.libraryId = ''; if (state.view === 'library') state.view = 'libraries'; }
      state.books = (data.books || []).filter(book => book.id !== undefined && book.page_count > 0); state.models = models.models || []; state.bookmarks = bookmarks.bookmarks || []; state.scanning = Boolean(data.scanning); state.lastScan = data.last_scan; state.scanErrors = data.errors || []; state.libraryError = null; state.loaded = true;
      messageState.scan = Messages.scanMessages(state.scanErrors, state.libraries);
      messageState.inbox?.reconcile(messageState.scan, 'scan', state.libraries.map(library => String(library.id)));
      if (isAdmin()) refreshOptimizationMessage();
    } catch (error) { if (generation === authGeneration && error.status !== 401) state.libraryError = error.message; } finally {
      if (generation !== authGeneration) return;
      state.loading = false;
      if (!unchanged && state.session?.authenticated && renderedLibraryData !== libraryDataSignature()) { renderLibraryNavigation(); renderSeries(); renderLibrary(); }
      else if (state.session?.authenticated) renderMessages();
      if ($('#library-dialog').open) renderLibraryCoverEditor();
      const coverPending = pollingStatus?.cover_pending ?? state.libraries.some(library => library.cover?.pending);
    clearTimeout(state.poll); if ((state.scanning || ['home', 'libraries', 'magazines'].includes(state.view) && coverPending || $('#library-dialog').open && state.libraries.some(library => library.id === state.editingLibrary && library.cover?.pending)) && state.session?.authenticated) state.poll = setTimeout(() => refreshLibrary(), 1500);
    } })();
    state.refreshPromise = operation; try { await operation; } finally { if (state.refreshPromise === operation) state.refreshPromise = null; }
    if (state.session?.authenticated && state.loaded && !routing.restoring) {
      const resolved = Routes.resolve(routing.current, state);
      if (!routing.ready || Routes.hash(resolved.route) !== Routes.hash(routing.current)) {
        if (resolved.unavailable) commitRoute(resolved.route, { replace: true });
        await restoreLocation();
      }
    }
  }
  async function reconnectLibrary() {
    if (!state.session?.authenticated) { try { state.session = await api('/api/session'); if (!state.session.authenticated) { showLogin(); return; } showLibrary(); } catch (error) { if (error.status !== 401) { state.libraryError = error.message; renderNotice(); } return; } } await refreshLibrary();
  }
  function renderLibraryNavigation() {
    const shortcutLimit = 5;
    const libraryButton = library => {
      const button = node('button', 'library-nav-item'); button.type = 'button';
      button.append(node('span', '', library.name));
      button.classList.toggle('active', state.view === 'library' && String(library.id) === String(state.libraryId));
      if (button.classList.contains('active')) button.setAttribute('aria-current', 'page');
      button.addEventListener('click', () => selectLibrary(library.id)); return button;
    };
    for (const [group, nav] of [['libraries', '#library-nav'], ['magazines', '#magazine-nav']]) {
      const libraries = groupLibraries(group);
      const shortcuts = libraries.slice(0, shortcutLimit);
      if (state.view === 'library') {
        const active = libraries.findIndex(library => String(library.id) === String(state.libraryId));
        if (active >= shortcutLimit) shortcuts[shortcutLimit - 1] = libraries[active];
      }
      const items = shortcuts.map(libraryButton);
      if (libraries.length > 1) {
        const label = `查看全部 ${libraries.length} 个${viewLabels[group]}`;
        const more = node('button', 'library-nav-item library-nav-more');
        more.type = 'button';
        more.dataset.libraryCount = libraries.length;
        more.hidden = libraries.length <= shortcuts.length;
        more.append(node('span', '', label), icon('right'));
        more.addEventListener('click', () => navigate(group));
        items.push(more);
      }
      $(nav).replaceChildren(...items);
    }
    fitLibraryNavigation();
  }
  function fitLibraryNavigation() {
    const nav = $('#side-nav');
    const height = nav.clientHeight;
    if (!height) return;

    const focused = document.activeElement;
    const focusedList = focused?.closest('.library-nav');
    const groups = $$('.library-nav', nav).filter(list => !list.parentElement.hidden && list.childElementCount).map(list => {
      const shortcuts = $$('.library-nav-item:not(.library-nav-more)', list);
      const more = $('.library-nav-more', list);
      list.hidden = false;
      shortcuts.forEach(button => { button.hidden = false; });
      if (more) more.hidden = Number(more.dataset.libraryCount) <= shortcuts.length;
      const removable = shortcuts.filter(button => !button.classList.contains('active'));
      return { list, more, count: shortcuts.length, removable, active: removable.length < shortcuts.length };
    });

    while (nav.scrollHeight > height) {
      const longest = groups.filter(group => group.count > 1)
        .sort((a, b) => b.count - a.count || Number(a.more.hidden) - Number(b.more.hidden))[0];
      if (longest) {
        longest.removable.pop().hidden = true;
        longest.count -= 1;
        longest.more.hidden = false;
      } else {
        // A single shortcut and its overview link are collapsed together.
        const remaining = groups.filter(group => group.count);
        const group = remaining.find(item => !item.active && item.more) ?? remaining.find(item => !item.active) ?? remaining[0];
        if (!group) break;
        group.list.hidden = true;
        group.count = 0;
      }
    }
    if (focusedList && (focused.hidden || focusedList.hidden)) {
      $('.nav-item', focusedList.parentElement)?.focus({ preventScroll: true });
    }
  }
  function selectLibrary(id) { navigate('library', { libraryId: id }); }
  let libraryBrowseRow = null;
  let libraryBrowseRequest = 0;
  let libraryFormGeneration = 0;
  let librarySources = [];
  let sourceRequest = 0;

  function clearDirectoryPicker() {
    libraryBrowseRow = null;
    libraryBrowseRequest += 1;
    $('#directory-picker').hidden = true;
    $('#directory-list').replaceChildren();
  }

  function displayDirectory(path) {
    if (!path.startsWith('dav://')) return path;
    const slash = path.indexOf('/', 6);
    return slash < 0 ? '/' : path.slice(slash);
  }

  function librarySourcePath(row) {
    const input = $('.library-path-input', row);
    const value = input.value.trim();
    const source = $('.library-source', row).value;
    if (!source) return value;
    const relative = value.replace(/^\/+|\/+$/g, '');
    return relative ? source + '/' + relative : source;
  }

  function updateSourceOptions(select, value = select.value) {
    const choices = [new Option('本地存储', '')];
    for (const source of librarySources || []) {
      const option = new Option(source.name, 'dav://' + source.id);
      option.disabled = !!source.error;
      choices.push(option);
    }
    if (value && !choices.some(option => option.value === value)) {
      choices.push(new Option(librarySources === null ? '读取网盘中…' : '网盘不可用', value));
    }
    select.replaceChildren(...choices);
    select.value = value;
  }

  function updateSources(sources) {
    librarySources = sources;
    for (const select of $$('.library-source')) updateSourceOptions(select);
    if (libraryBrowseRow) $('#directory-source').textContent = $('.library-source', libraryBrowseRow).selectedOptions[0].textContent;
  }

  async function loadLibrarySources() {
    const request = ++sourceRequest;
    const hint = $('#library-source-error');
    hint.hidden = true;
    try {
      const result = await api('/api/webdav');
      if (request !== sourceRequest || !$('#library-dialog').open) return;
      updateSources(result.sources || []);
    } catch (error) {
      if (request !== sourceRequest || !$('#library-dialog').open) return;
      updateSources([]);
      hint.textContent = '暂时无法读取网盘列表。' + error.message;
      hint.hidden = false;
    }
  }

  function syncLibraryPathRows() {
    const rows = $$('.library-path-row', $('#library-paths'));
    rows.forEach((row, index) => {
      const input = $('.library-path-input', row);
      input.id = index ? 'library-path-' + index : 'library-path';
      input.setAttribute('aria-label', '媒体目录路径 ' + (index + 1));
      const browse = $('.library-path-browse', row);
      browse.id = index ? 'browse-directories-' + index : 'browse-directories';
      browse.setAttribute('aria-label', '浏览媒体目录 ' + (index + 1));
      const remove = $('.library-path-remove', row);
      remove.hidden = rows.length === 1;
      remove.setAttribute('aria-label', '移除媒体目录 ' + (index + 1));
    });
    const hasCloud = rows.some(row => $('.library-source', row).value);
    const onlyCloud = rows.length && rows.every(row => $('.library-source', row).value);
    $('#library-add-path').disabled = rows.length >= 20;
    $('#webdav-library-hint').hidden = !hasCloud;
    $('#library-cloud-settings').hidden = !hasCloud;
    $('#library-incremental-field').hidden = Boolean(onlyCloud);
  }

  function disposeLibraryPath(row) {
    if (libraryBrowseRow === row) clearDirectoryPicker();
    boardControls.unmountTextField($('.library-path-input', row));
    row.sourceControl.unmount();
    row.remove();
  }

  function browseLibraryRow(row) {
    const value = librarySourcePath(row);
    if (!$('.library-source', row).value && value.startsWith('dav://')) {
      clearDirectoryPicker();
      toast('请先选择网盘存储来源。');
      return;
    }
    libraryBrowseRow = row;
    browseDirectory(value);
  }

  function addLibraryPath(path = '', focus = false) {
    const row = node('div', 'library-path-row');
    const select = node('select', 'library-source');
    select.setAttribute('aria-label', '存储来源');
    const current = path.startsWith('dav://') ? path.split('/').slice(0, 3).join('/') : '';
    updateSourceOptions(select, current);
    const field = node('input', 'library-path-input');
    field.required = true;
    field.autocomplete = 'off';
    const browse = node('button', 'button button-secondary library-path-browse');
    browse.type = 'button';
    browse.append(icon('folder'), document.createTextNode('浏览'));
    const remove = node('button', 'icon-button library-path-remove');
    remove.type = 'button';
    remove.append(icon('close'));
    remove.title = '移除此目录';
    row.append(select, field, browse, remove);
    $('#library-paths').append(row);
    row.sourceControl = window.GravelleFormSelect.mount(select);
    const input = boardControls.mountTextField(field);
    input.value = displayDirectory(path);
    input.placeholder = current ? '选择网盘文件夹' : '输入或浏览本地目录';
    let selected = current;
    const drafts = new Map();
    function validatePath() {
      const value = input.value.trim();
      input.setCustomValidity(!value ? '请填写或选择文件夹路径。' :
        value.startsWith('dav://') ? '请通过存储来源选择网盘，只填写文件夹路径。' : '');
    }
    select.addEventListener('change', () => {
      clearDirectoryPicker();
      drafts.set(selected, input.value);
      selected = select.value;
      input.value = drafts.get(selected) ?? (selected ? '' : state.rootPath);
      input.placeholder = selected ? '选择网盘文件夹' : '输入或浏览本地目录';
      validatePath();
      syncLibraryPathRows();
      if (selected && !input.value) browseLibraryRow(row);
    });
    input.addEventListener('input', () => {
      if (libraryBrowseRow === row) clearDirectoryPicker();
      validatePath();
    });
    browse.addEventListener('click', () => browseLibraryRow(row));
    remove.addEventListener('click', () => {
      disposeLibraryPath(row);
      syncLibraryPathRows();
    });
    syncLibraryPathRows();
    if (focus) requestAnimationFrame(() => { if (row.isConnected) row.sourceControl.focus(); });
    return row;
  }
  function updateCloudScanHint() {
    const interval = Number($('#library-cloud-interval').value);
    $('#library-cloud-scan-hint').textContent = interval === 0
      ? '只在保存媒体库或手动扫描时检查网盘，启动时跳过。'
      : interval === -1 ? '启动时检查网盘，之后按「性能设置」中的自动扫描间隔检查。'
      : '从上次网盘扫描结束后计时，独立于全局自动扫描间隔。';
  }
  function renderLibraryAuthors(selected = '') {
    const select = $('#library-author'); const choices = [node('option', '', '不设置默认模特')]; choices[0].value = '';
    state.models.slice().sort((a, b) => collator.compare(a.name, b.name)).forEach(model => { const option = node('option', '', model.name); option.value = String(model.id); choices.push(option); });
    const create = node('option', '', '＋ 新建模特…'); create.value = '__new__'; choices.push(create); select.replaceChildren(...choices); select.value = String(selected || ''); if (select.selectedIndex < 0) select.value = '';
  }
  function updateLibraryReadingDirection() {
    const select = $('#library-direction');
    const mode = $('#library-mode').value;
    const options = mode === 'webtoon' ? [['ttb', '从上到下']] : [['ltr', '从左到右'], ['rtl', '从右到左'], ...(mode === 'single' ? [['ttb', '上下翻页']] : [])];
    select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    select.disabled = mode === 'webtoon';
    select.value = Model.effectiveDirection(mode, select.dataset.pagedDirection || 'ltr');
  }
  function showLibraryForm(library = null) {
    if (!requireAccess()) return;
    libraryFormGeneration += 1; $('#library-create-author').disabled = false; $('#library-save').disabled = false;
    libraryCoverRequest += 1; libraryCoverBusy = false;
    $('#library-remove').hidden = !library; $('#library-remove').disabled = false;
    const type = library?.media_type || (state.view === 'magazines' ? 'magazine' : 'photo');
    const typeSelect = $('#library-type');
    const label = libraryLabel({ media_type: type });
    typeSelect.replaceChildren(new Option(typeLabels[type] || '写真', type));
    typeSelect.disabled = true;
    state.editingLibrary = library?.id || null;
    $('#library-dialog-title').textContent = (library ? '管理' : '创建') + label;
    $('#library-dialog-close').setAttribute('aria-label', '关闭' + label + '设置');
    $('#library-cover-preview').alt = label + '封面预览';
    $('label[for="library-type"]').textContent = label + '类型';
    $('#library-remove').textContent = '移除' + label;
    $('label[for="library-name"]').firstChild.textContent = label + '名称 ';
    $('#library-name').placeholder = type === 'magazine' ? '例如：FRIDAY' : '例如：模特名 · 写真收藏';
    $('#library-name').value = library?.name || ''; $('#library-mode').value = library?.reading_mode || 'single';
    $('#library-apply-reading-label').textContent = `全部作品跟随${label}阅读设置`;
    renderLibraryCoverEditor();
    const direction = $('#library-direction'); direction.dataset.pagedDirection = ['ltr', 'rtl', 'ttb'].includes(library?.reading_direction) ? library.reading_direction : 'ltr'; updateLibraryReadingDirection();
    clearDirectoryPicker();
    librarySources = null;
    for (const row of $$('.library-path-row', $('#library-paths'))) disposeLibraryPath(row);
    const paths = library?.paths?.length ? library.paths : [library?.path || state.rootPath];
    const hasCloud = paths.some(path => path.startsWith('dav://'));
    $('#library-cloud-interval').value = String(hasCloud ? library.webdav_scan_interval ?? -1 : 0);
    $('#library-cloud-precache').checked = Boolean(hasCloud && library.webdav_precache);
    updateCloudScanHint();
    paths.forEach(path => addLibraryPath(path));
    loadLibrarySources();
    $('#library-excludes').value = (library?.exclude_rules || []).join('\n');
    libraryScanOption ??= window.GravelleIndexControls.mountLibraryScanOption($('#library-incremental-scan'));
    libraryScanOption.update(!library || library.incremental_scan === true);
    if (type !== 'magazine') {
      const author = library?.default_author_id || state.models.find(model => model.name.normalize('NFKC').toLocaleLowerCase('zh-CN') === String(library?.default_author || '').normalize('NFKC').toLocaleLowerCase('zh-CN'))?.id || '';
      renderLibraryAuthors(author);
    }
    $('#library-author-new').hidden = true; $('#library-new-author').value = ''; $('#library-author-error').hidden = true;
    $('#library-hide-date').checked = Boolean(library?.hide_date_prefix); $('#library-apply-reading').checked = false; $('#library-apply-reading-field').hidden = !library; $('#library-save').textContent = library ? '保存并扫描' : '创建并扫描'; $('#library-form-error').hidden = true; $('#directory-picker').hidden = true; updateLibraryTypeFields(); if (!$('#library-dialog').open) $('#library-dialog').showModal(); $('#library-name').focus();
  }
  function renderLibraryCoverEditor() {
    const library = state.libraries.find(item => item.id === state.editingLibrary);
    const host = $('#library-cover-editor'); host.hidden = !library || !isAdmin();
    if (host.hidden) return;
    const image = $('#library-cover-preview'); const cover = library.cover;
    const url = cover?.url ? cover.url + '?v=' + encodeURIComponent(cover.version || 'pending') : '';
    image.hidden = !url;
    if (url && image.getAttribute('src') !== url) image.src = url;
    const pending = libraryCoverBusy || Boolean(cover?.pending);
    const button = $('#library-cover-shuffle'); button.disabled = pending || !library.book_count;
    button.textContent = pending ? '正在生成…' : '换一组封面';
    const status = $('#library-cover-status'); status.textContent = pending ? '正在生成封面…' : cover?.error || ''; status.hidden = !status.textContent; status.classList.toggle('form-error', Boolean(cover?.error));
  }
  $('#library-cover-shuffle').addEventListener('click', async () => {
    const libraryId = state.editingLibrary; if (!libraryId || libraryCoverBusy || !isAdmin()) return;
    const request = ++libraryCoverRequest; const auth = authGeneration; const form = libraryFormGeneration;
    libraryCoverBusy = true; renderLibraryCoverEditor();
    try {
      const cover = await post('/api/libraries/' + encodeURIComponent(libraryId) + '/cover/shuffle', {});
      if (request !== libraryCoverRequest || auth !== authGeneration || form !== libraryFormGeneration) return;
      const library = state.libraries.find(item => item.id === libraryId); if (library) library.cover = cover;
      await refreshLibrary();
      if (request === libraryCoverRequest && auth === authGeneration) toast('已换一组封面，正在生成');
    } catch (error) {
      if (request === libraryCoverRequest && auth === authGeneration && error.status !== 401) toast(error.message);
    } finally {
      if (request === libraryCoverRequest && auth === authGeneration) { libraryCoverBusy = false; renderLibraryCoverEditor(); }
    }
  });
  function updateLibraryTypeFields() {
    const type = $('#library-type').value;
    $('#library-hide-date-field').hidden = type !== 'photo' && type !== 'magazine';
    $('#library-author-field').hidden = type === 'magazine';
  }
  async function browseDirectory(path) {
    if (!requireAccess()) return;
    const request = ++libraryBrowseRequest;
    const select = $('.library-source', libraryBrowseRow);
    $('#directory-source').textContent = select.selectedOptions[0].textContent;
    $('#directory-current').textContent = '';
    $('#directory-current').title = '';
    $('#directory-roots-field').hidden = true;
    $('#directory-picker').hidden = false; $('#directory-list').replaceChildren(node('p', 'field-hint', '正在读取目录…')); $('#directory-error').hidden = true; $('#directory-select').disabled = true; $('#directory-parent').disabled = true; $('#directory-roots').disabled = true;
    $('#directory-picker').scrollIntoView({ block: 'nearest' });
    try { const data = await api('/api/directories?path=' + encodeURIComponent(path || state.rootPath)); if (request !== libraryBrowseRequest) return; state.directoryPath = data.path; const visiblePath = displayDirectory(data.path); $('#directory-current').textContent = visiblePath; $('#directory-current').title = visiblePath; $('#directory-select').disabled = false; $('#directory-parent').disabled = !data.parent; $('#directory-parent').dataset.path = data.parent || '';
      const roots = (data.root_paths || [data.root_path || state.rootPath]).filter(value => typeof value === 'string' && value); const select = $('#directory-roots'); select.replaceChildren(...roots.map(root => { const option = node('option', '', displayDirectory(root)); option.value = root; return option; })); select.value = data.root_path || roots[0] || ''; select.disabled = false; $('#directory-roots-field').hidden = roots.length < 2;
      const buttons = (data.directories || []).map(directory => { const button = node('button', 'directory-item'); button.type = 'button'; button.append(icon('folder'), node('span', '', directory.name), icon('right')); button.addEventListener('click', () => browseDirectory(directory.path)); return button; }); $('#directory-list').replaceChildren(...(buttons.length ? buttons : [node('p', 'field-hint', '没有子目录')]));
      if (data.path.startsWith('dav://')) {
        $('#directory-list').scrollTop = 0;
        $('#directory-picker').scrollIntoView({ block: 'nearest' });
      }
    } catch (error) {
      if (request !== libraryBrowseRequest) return;
      if (path && !path.startsWith('dav://') && path !== state.rootPath && [400, 403, 422].includes(error.status)) { await browseDirectory(''); if ($('#library-dialog').open) toast('原目录暂不可访问，请重新选择。'); return; }
      $('#directory-list').replaceChildren(); $('#directory-error').textContent = error.message; $('#directory-error').hidden = false; $('#directory-roots').disabled = false;
    }
  }
  async function scanLibrary() {
    if (!requireAccess('scan_libraries')) return;
    if (['home', 'libraries', 'magazines'].includes(state.view) && !groupLibraries(state.view === 'magazines' ? 'magazines' : 'libraries').length) { showLibraryForm(); return; }
    if (state.scanning) return; state.scanning = true; state.libraryError = null; renderLibrary();
    const generation = authGeneration;
    try { await post(state.view === 'library' && state.libraryId ? '/api/libraries/' + encodeURIComponent(state.libraryId) + '/scan' : '/api/scan', {}); if (generation === authGeneration) await refreshLibrary(); }
    catch (error) { if (generation === authGeneration) { state.scanning = false; if (error.status !== 401) toast(error.message); renderLibrary(); } }
  }
  function showSettings() { navigate('settings'); }
  async function handleUnavailableBook(book, error) {
    if (![403, 404].includes(error.status) || !['book', 'reader'].includes(routing.current.view) || routing.current.id !== String(book.id)) return false;
    commitRoute({ view: libraryGroup(book) }, { replace: true });
    await restoreLocation(); toast('作品不存在，或当前账号无权访问。'); return true;
  }
  async function showBookDetail(book, options = {}) {
    catalogSearch?.flush();
    if (!book) return;
    if (!options.fromRoute && routing.ready) {
      routing.generation += 1; routing.restoring = false;
      commitRoute({ view: 'book', id: String(book.id), from: Routes.base(routing.current) });
    }
    state.detailBook = book; $('#detail-content').replaceChildren(makeLoading('正在打开作品资料…')); if (!$('#book-detail').open) $('#book-detail').showModal();
    try { const latest = await api(bookUrl(book.id)); if (state.detailBook?.id !== book.id) return; state.detailBook = latest; const cached = state.books.find(item => item.id === latest.id); if (cached) Object.assign(cached, latest); renderDetail(latest); }
    catch (error) { if (state.detailBook?.id !== book.id || await handleUnavailableBook(book, error)) return; if (error.status !== 401) $('#detail-content').replaceChildren(makePageError(error.message, () => showBookDetail(book))); }
  }
  function renderMagazineInfo(host, value) {
    const groups = [];
    let label = '杂志资料';
    let lines = [];
    const addGroup = () => {
      if (lines.some(line => line.trim())) groups.push({ label, lines });
    };
    for (const line of value.split('\n')) {
      const heading = /^\s*【(简介|介绍|目录)】\s*(.*)$/.exec(line);
      if (heading) {
        addGroup();
        label = heading[1] === '介绍' ? '简介' : heading[1];
        lines = heading[2] ? [heading[2]] : [];
      } else {
        lines.push(line);
      }
    }
    addGroup();
    for (const group of groups) {
      const section = node('section', 'magazine-detail-section');
      section.append(node('h3', 'detail-section-label', group.label));
      const isContents = group.label === '目录';
      const body = isContents ? node('ul', 'magazine-detail-text magazine-detail-contents') : node('div', 'magazine-detail-text');
      const text = group.lines.join('\n').trim();
      const entries = isContents ? group.lines.filter(line => line.trim()) : [];
      const previewLimit = 5;
      const expandLabel = isContents ? `展开全部 ${entries.length} 条` : group.label === '简介' ? '展开简介' : '展开全部';
      function renderBody(expanded) {
        if (isContents) {
          const visible = expanded ? entries : entries.slice(0, previewLimit);
          body.replaceChildren(...visible.map(entry => node('li', '', entry)));
        } else {
          body.textContent = text;
          body.classList.toggle('is-clamped', !expanded);
        }
      }
      renderBody(false);
      const button = node('button', 'button button-secondary magazine-detail-toggle', expandLabel);
      button.type = 'button';
      button.hidden = !isContents || entries.length <= previewLimit;
      button.setAttribute('aria-expanded', 'false');
      button.addEventListener('click', () => {
        const expanded = button.getAttribute('aria-expanded') === 'false';
        button.setAttribute('aria-expanded', String(expanded));
        button.textContent = expanded ? '收起' : expandLabel;
        renderBody(expanded);
      });
      section.append(body, button);
      host.append(section);
      if (!isContents) {
        // The preview limit is based on rendered lines, including narrow screens.
        const observer = new ResizeObserver(() => {
          if (!body.isConnected) { observer.disconnect(); return; }
          button.hidden = body.classList.contains('is-clamped') && body.scrollHeight <= body.clientHeight;
        });
        observer.observe(body);
      }
    }
  }
  function renderDetail(book) {
    const layout = node('div', 'detail-layout'); const poster = makeCover(book, 'detail-poster', false); const info = node('div', 'detail-info');
    const label = libraryLabel(book);
    const libraryName = book.library_name?.trim() || label;
    const libraryLink = boardControls.createLibraryLink(libraryName, libraryIcon(book));
    libraryLink.id = 'detail-library-link';
    libraryLink.setAttribute('aria-label', libraryName === label ? `打开${label}` : `打开${label} ${libraryName}`);
    libraryLink.addEventListener('click', () => { $('#book-detail').close(); selectLibrary(book.library_id); });
    info.append(libraryLink, node('h2', '', book.title)); info.lastElementChild.id = 'detail-title';
    const facts = node('div', 'detail-facts'); if (['pdf', 'epub', 'rar'].includes(book.format)) facts.append(node('span', '', book.format.toUpperCase())); facts.append(node('span', '', book.release_date || '发布日期未设置'), node('span', '', `${book.page_count} 页`), node('span', '', `${modeLabels[book.reading_mode] || '单页'} · ${book.reading_mode === 'webtoon' ? '从上到下' : book.reading_direction === 'ttb' ? '上下翻页' : book.reading_direction === 'rtl' ? '从右到左' : '从左到右'}`)); info.append(facts);
    if (book.format === 'epub' && book.document_author) info.append(node('p', 'detail-author', book.document_author));
    info.append(node('p', 'detail-author', `加入时间 · ${formatAddedDate(book.added_at)}`));
    if (!isMagazine(book)) {
      const modelHeading = node('p', 'detail-section-label', '模特'); const chips = node('div', 'model-chips'); (book.models || []).forEach(model => { const button = node('button', 'model-chip'); button.append(modelAvatar(model, 'model-chip-avatar'), node('span', '', model.name)); button.addEventListener('click', () => { $('#book-detail').close(); navigate('model', { modelId: model.id }); }); chips.append(button); }); if (!chips.childElementCount) chips.append(node('span', 'detail-muted', '尚未关联模特')); info.append(modelHeading, chips);
    }
    if (book.author && joinDistinctText([...(book.models || []).map(model => model.name), book.author]) !== joinDistinctText((book.models || []).map(model => model.name))) info.append(node('p', 'detail-author', `作者 · ${book.author}`));
    const actions = node('div', 'detail-actions'); const read = node('button', 'button button-primary', book.progress ? '▶ 继续阅读' : '▶ 开始阅读'); read.id = 'detail-read'; read.addEventListener('click', () => { $('#book-detail').close(); openBook(book); });
    const favorite = node('button', 'button button-secondary');
    favorite.append(icon(book.favorite ? 'heart-filled' : 'heart'), node('span', '', book.favorite ? '已收藏' : '收藏'));
    favorite.id = 'detail-favorite'; favorite.setAttribute('aria-pressed', String(Boolean(book.favorite))); favorite.addEventListener('click', async () => { favorite.disabled = true; try { await toggleFavorite(book); } catch (error) { toast(error.message); favorite.disabled = false; } });
    const edit = node('button', 'button button-secondary', '编辑资料'); edit.id = 'detail-edit'; edit.addEventListener('click', () => showMetadataForm(book)); actions.append(read, favorite); if (can('edit_metadata')) actions.append(edit);
    if (isAdmin() && book.format !== 'webdav') { const share = node('button', 'button button-secondary', '分享'); share.id = 'detail-share'; share.addEventListener('click', () => sharingUI.showCreate(book)); actions.append(share); }
    info.append(actions);
    if (isMagazine(book)) renderMagazineInfo(info, book.magazine_info || '');
    const history = node('div', 'detail-history'); history.append(node('h3', '', '阅读记录')); if (book.progress) history.append(node('p', '', `上次读到第 ${book.progress.page + 1} / ${book.page_count} 页`), node('small', '', `最近阅读 · ${formatDate(book.progress.updated_at, true)}`)); else history.append(node('p', 'detail-muted', '还没有阅读记录，翻开后会自动记录位置与时间。')); info.append(history);
    if ((book.bookmarks || []).length) { const saved = node('div', 'detail-bookmarks'); saved.append(node('h3', '', `书签 · ${book.bookmarks.length}`)); book.bookmarks.forEach(bookmark => { const button = node('button', 'detail-bookmark', `第 ${bookmark.page + 1} 页${bookmark.note ? ' · ' + bookmark.note : ''}`); button.addEventListener('click', () => { $('#book-detail').close(); openBook(book, bookmark.page, null, { position: bookmark.position }); }); saved.append(button); }); info.append(saved); }
    const path = node('p', 'detail-path', book.path); path.title = book.path; info.append(path); layout.append(poster, info); $('#detail-content').replaceChildren(layout);
  }
  let metadataDirectionValue = '';
  let metadataFormGeneration = 0;
  let metadataCoverUpload = null;
  let metadataCoverGeneration = 0;

  function clearMetadataCoverUpload(resetInput = true) {
    metadataCoverGeneration += 1;
    if (metadataCoverUpload?.url) URL.revokeObjectURL(metadataCoverUpload.url);
    metadataCoverUpload = null;
    if (resetInput) $('#metadata-cover-upload').value = '';
    $('#metadata-save').disabled = false;
  }
  function showMetadataForm(book) {
    if (!requireAccess('edit_metadata')) return;
    metadataFormGeneration += 1;
    clearMetadataCoverUpload();
    $('#metadata-remove').disabled = false;
    $('#metadata-remove').hidden = !can('remove_books');
    $('#metadata-show-new-model').hidden = !can('manage_models');
    state.editingBook = book;
    const magazine = isMagazine(book);
    $('#metadata-title').textContent = magazine ? '编辑杂志资料' : '编辑作品资料';
    $('#metadata-model-field').hidden = magazine;
    $('#magazine-info-field').hidden = !magazine;
    $('#metadata-magazine-info').value = magazine ? book.magazine_info || '' : '';
    for (const key of ['mode', 'direction']) $(`#metadata-${key} option[value=""]`).textContent = '跟随' + libraryLabel(book);
    state.selectedModels = new Set((book.models || []).map(model => String(model.id)));
    $('#metadata-name').value = book.title;
    $('#metadata-release').value = book.release_date || '';
    releaseDatePicker?.sync();
    $('#metadata-mode').value = book.reading_mode_override || '';
    metadataDirectionValue = book.reading_direction_override || '';
    $('#metadata-direction').value = metadataDirectionValue;
    metadataCover.max = book.page_count;
    metadataCover.value = (book.cover_page || 0) + 1;
    $('#metadata-cover-hint').textContent = `可选第 1–${book.page_count} 页`;
    $('#metadata-cover-source').value = book.cover_source === 'upload' ? 'upload' : 'page';
    $('#metadata-mode').closest('.form-columns').hidden = false;
    $('#metadata-cover-source option[value="page"]').textContent = '从作品内选页';
    $('#metadata-new-model').value = '';
    $('#metadata-new-model-row').hidden = true;
    $('#metadata-show-new-model').setAttribute('aria-expanded', 'false');
    $('#metadata-error').hidden = true;
    if (!magazine) renderMetadataModels();
    updateMetadataReadingDirection(); updateCoverPreview();
    if (!$('#metadata-dialog').open) $('#metadata-dialog').showModal();
  }
  function renderModelOptions(container, search, selected, onChange) {
    const query = search.trim().normalize('NFKC').toLocaleLowerCase('zh-CN');
    const models = state.models.filter(model => !query || model.name.normalize('NFKC').toLocaleLowerCase('zh-CN').includes(query));
    container.replaceChildren(...models.map(model => {
      const label = node('label', 'model-checkbox'); const input = node('input');
      input.type = 'checkbox'; input.value = model.id; input.checked = selected.has(String(model.id));
      input.addEventListener('change', () => {
        if (input.checked) selected.add(String(model.id)); else selected.delete(String(model.id));
        onChange();
      });
      label.append(input, node('span', '', model.name)); return label;
    }));
    if (!models.length) container.append(node('p', 'field-hint', query ? '未找到模特' : '暂无模特'));
  }
  const metadataModelPicker = boardControls.mountModelPicker($('#metadata-models'), selected => {
    state.selectedModels = selected;
    updateMetadataModelCount();
  });
  function updateMetadataModelCount() {
    const count = state.selectedModels.size;
    $('#metadata-model-selection').textContent = count ? `已选 ${count} 位` : '可多选';
  }
  function renderMetadataModels() {
    const models = new Map(state.models.map(model => [String(model.id), model]));
    for (const model of state.editingBook.models || []) {
      if (!models.has(String(model.id))) models.set(String(model.id), model);
    }
    metadataModelPicker.update([...models.values()], state.selectedModels);
    updateMetadataModelCount();
  }
  function updateMetadataReadingDirection() {
    const book = state.editingBook; if (!book) return;
    const library = state.libraries.find(item => String(item.id) === String(book.library_id));
    const mode = $('#metadata-mode').value || library?.reading_mode || book.library_reading_mode || book.reading_mode || 'single';
    const direction = $('#metadata-direction');
    direction.disabled = mode === 'webtoon';
    const vertical = $('option[value="ttb"]', direction);
    vertical.disabled = mode === 'double'; vertical.hidden = mode === 'double'; vertical.textContent = mode === 'webtoon' ? '从上到下' : '上下翻页';
    direction.value = mode === 'webtoon' ? 'ttb' : mode === 'double' && metadataDirectionValue === 'ttb' ? 'ltr' : metadataDirectionValue;
  }
  function updateCoverPreview() {
    const book = state.editingBook; if (!book) return;
    const upload = $('#metadata-cover-source').value === 'upload';
    $('#metadata-cover-page-field').hidden = upload;
    $('#metadata-cover-upload-field').hidden = !upload;
    metadataCover.required = !upload;
    metadataCover.disabled = upload;
    const preview = $('#metadata-cover-preview');
    if (upload) {
      const existing = book.cover_source === 'upload';
      const url = metadataCoverUpload?.url || (existing ? `${bookUrl(book.id)}/cover?v=${encodeURIComponent(book.cover_version || book.cover_revision || '')}` : '');
      preview.hidden = !url;
      if (url) preview.src = url; else preview.removeAttribute('src');
      preview.alt = '上传的作品封面预览';
      $('#metadata-upload-status').textContent = metadataCoverUpload ? (metadataCoverUpload.pending ? '正在读取图片…' : `已选择 ${metadataCoverUpload.name}`) : existing ? '已上传封面' : 'JPG / PNG / WebP，最大 6 MB';
    } else {
      const page = Math.max(1, Math.min(book.page_count, Number(metadataCover.value) || 1)) - 1;
      preview.hidden = false;
      preview.src = book.cover_source !== 'upload' && page === (book.cover_page || 0) ? `${bookUrl(book.id)}/cover?v=${encodeURIComponent(book.cover_version || book.cover_revision || '')}` : pageUrl(book, page, 800);
      preview.alt = `作品第 ${page + 1} 页封面预览`;
    }
  }
  async function readMetadataCover(file) {
    clearMetadataCoverUpload(false);
    if (!file) { updateCoverPreview(); return; }
    const generation = metadataCoverGeneration;
    $('#metadata-error').hidden = true;
    try {
      if (file.size > 6 * 1024 * 1024) throw new Error('封面图片不能超过 6 MB。');
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && !(file.type === '' && /\.(jpe?g|png|webp)$/i.test(file.name))) throw new Error('请选择 JPEG、PNG 或 WebP 图片。');
      const selection = { name: file.name, url: URL.createObjectURL(file), data: null, pending: true };
      metadataCoverUpload = selection; $('#metadata-save').disabled = true; updateCoverPreview();
      const read = new Promise((resolve, reject) => {
        const fileReader = new FileReader();
        fileReader.onload = () => resolve(String(fileReader.result).split(',')[1]);
        fileReader.onerror = () => reject(new Error('无法读取封面图片，请重新选择。'));
        fileReader.readAsDataURL(file);
      });
      const decode = new Promise((resolve, reject) => {
        const image = new Image(); image.onload = resolve; image.onerror = () => reject(new Error('图片无法打开，请选择有效的 JPEG、PNG 或 WebP 文件。')); image.src = selection.url;
      });
      const [data] = await Promise.all([read, decode]);
      if (generation !== metadataCoverGeneration || metadataCoverUpload !== selection) return;
      selection.data = data; selection.pending = false; updateCoverPreview();
    } catch (error) {
      if (generation !== metadataCoverGeneration) return;
      clearMetadataCoverUpload(); updateCoverPreview();
      $('#metadata-error').textContent = error.message; $('#metadata-error').hidden = false;
    } finally { if (generation === metadataCoverGeneration) $('#metadata-save').disabled = false; }
  }
  function setModelMutationBusy(busy) {
    modelMutationBusy = busy;
    ['model-name', 'model-avatar-upload', 'model-avatar-reset', 'model-remove', 'model-close'].forEach(id => { $('#' + id).disabled = busy; });
    $('#model-save').disabled = busy || Boolean(avatarEdits.model?.pending || avatarEdits.model?.invalid);
    syncModelAvatarRegenerate();
  }
  function showModelForm(model = null) { if (!requireAccess('manage_models') || modelMutationBusy) return; state.editingModel = model?.id || null; beginAvatarEdit('model', model); setModelMutationBusy(false); $('#model-dialog-title').textContent = model ? '编辑模特' : '新建模特'; $('#model-name').value = model?.name || ''; $('#model-remove').hidden = !model; $('#model-error').hidden = true; $('#model-dialog').showModal(); $('#model-name').focus(); }
  function showBookmarkForm() { if (!reader.book || reader.loadedPage === null) { toast('请等当前图片加载完成。'); return; } state.bookmarkTarget = { bookId: reader.book.id, page: reader.index }; $('#bookmark-page-label').textContent = `《${reader.book.title}》 · 第 ${reader.index + 1} 页`; $('#bookmark-note').value = ''; $('#bookmark-error').hidden = true; $('#bookmark-dialog').showModal(); $('#bookmark-note').focus(); }

  function readerMessage(message, type = 'info', actionLabel, action) {
    const element = $('#reader-notice');
    element.replaceChildren(node('span', '', message));
    if (actionLabel && action) {
      const button = node('button', '', actionLabel);
      button.addEventListener('click', action);
      element.append(button);
    }
    element.hidden = false;
    reader.noticeType = type;
  }

  function clearReaderMessage(type) {
    if (type && reader.noticeType !== type) return;
    $('#reader-notice').hidden = true;
    reader.noticeType = '';
  }

  function scheduleReaderChrome() {
    clearTimeout(reader.chromeTimer);
    if (!reader.open || $('#reader').dataset.controls !== 'visible' || readerBarHover.active()) return;
    reader.chromeTimer = setTimeout(() => {
      const editing = $('.reader-toolbar input:focus, .reader-toolbar select:focus, .reader-toolbar .board-form-select-trigger:focus-visible, .reader-footer input:focus');
      if (editing || reader.choice?.active || !$('#reader-menu').hidden || !$('#reader-help-panel').hidden || !$('#chapter-drawer').hidden || $('#bookmark-dialog').open) { scheduleReaderChrome(); return; }
      setReaderChrome(false);
    }, 3200);
  }

  function setReaderChrome(visible, intro = false) {
    clearTimeout(reader.chromeTimer);
    const dialog = $('#reader');
    dialog.dataset.controls = visible ? 'visible' : 'hidden';
    for (const element of readerBars) {
      if (!visible && element.contains(document.activeElement)) $('#reader-viewport').focus({ preventScroll: true });
      element.inert = !visible;
    }
    $('#reader-turn-hint').hidden = !intro || !reader.book;
    if (!visible) { readerBarHover.reset(); closeReaderChoice(); setReaderSpreadOptions(false); }
    if (visible) scheduleReaderChrome();
  }

  function setReaderSpreadOptions(open, restoreFocus = false) {
    const trigger = $('#reader-menu-toggle');
    $('#reader-menu').hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) $('#cover-alone').focus({ preventScroll: true });
    else if (restoreFocus) trigger.focus({ preventScroll: true });
    scheduleReaderChrome();
  }

  function setupFormSelects() {
    const mount = window.GravelleFormSelect?.mount;
    if (!mount) return;
    for (const id of ['series-filter', 'sort', 'interface-skin', 'interface-theme', 'pref-fit', 'pref-theme',
      'library-type', 'library-mode', 'library-direction', 'directory-roots', 'library-author', 'library-cloud-interval',
      'metadata-mode', 'metadata-direction', 'metadata-cover-source']) {
      mount($('#' + id));
    }
    reader.choice = { active: null, controls: new Map() };
    for (const key of ['mode', 'direction', 'fit']) {
      const control = mount($('#reader-' + key), { reader: true, onOpenChange(open) {
        if (open) {
          if (reader.choice.active && reader.choice.active !== key) closeReaderChoice();
          setReaderSpreadOptions(false);
          reader.choice.active = key;
          setReaderChrome(true);
        } else if (reader.choice.active === key) {
          reader.choice.active = null;
          scheduleReaderChrome();
        }
      } });
      reader.choice.controls.set(key, control);
    }
  }

  function closeReaderChoice(restoreFocus = false) {
    if (!reader.choice?.active) return;
    const control = reader.choice.controls.get(reader.choice.active);
    control.close();
    if (restoreFocus && reader.open) control.focus({ preventScroll: true });
  }

  function cancelPageTurn(keepDrag = false) {
    if (!keepDrag) mousePager.reset();
    reader.turnAnimations.forEach(animation => animation.cancel());
    reader.turnAnimations = [];
    $$('.page-turn-layer:not(.reader-drag-neighbor)').forEach(element => element.remove());
  }

  function animatePageTurn(wrap, outgoing, side, dragOffset, neighborOffset) {
    if (!outgoing || !side || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    outgoing.classList.add('page-turn-layer');
    outgoing.removeAttribute('id');
    outgoing.setAttribute('aria-hidden', 'true');
    $('#paged-view').append(outgoing);
    const options = { duration: 300, easing: 'cubic-bezier(.22,.61,.36,1)' };
    const axis = verticalPaging() ? 'Y' : 'X';
    const distance = verticalPaging() ? $('#reader-viewport').clientHeight : 100;
    const unit = verticalPaging() ? 'px' : '%';
    const incomingOffset = neighborOffset || (dragOffset ? `calc(${side * distance}${unit} + ${dragOffset}px)` : `${side * distance}${unit}`);
    const oldAnimation = outgoing.animate([{ transform: `translate${axis}(${dragOffset}px)` }, { transform: `translate${axis}(${-side * distance}${unit})` }], options);
    const newAnimation = wrap.animate([{ transform: `translate${axis}(${incomingOffset})` }, { transform: `translate${axis}(0)` }], options);
    reader.turnAnimations = [oldAnimation, newAnimation];
    Promise.allSettled(reader.turnAnimations.map(animation => animation.finished)).then(() => outgoing.remove());
  }

  function changeReaderSetting(key, value) {
    if (!reader.book || !allowedPrefs[key]?.includes(value)) return;
    if (key === 'direction' && (state.prefs.mode === 'webtoon' || (state.prefs.mode === 'double' && value === 'ttb'))) return;
    const field = key === 'mode' ? 'reading_mode' : 'reading_direction';
    savePref(key, value);
    reader.book[field] = value;
    reader.book.reading_direction = readerDirection();
    reader.book.reading_direction_stored = state.prefs.direction;
    saveBookPreference(field, value);
    applyReaderPrefs();
    reader.wheelPager.reset();
    if (key === 'mode') setReaderMode();
    else if (state.prefs.mode !== 'webtoon') renderPage();
    scheduleReaderChrome();
  }

  function changeSpreadSetting(field, checked) {
    if (!reader.book) return;
    saveBookPreference(field, checked);
    if (readerMode() === 'double') setReaderMode();
  }

  function saveBookPreference(field, value) {
    const book = reader.book;
    book.reading_preferences = { ...book.reading_preferences, [field]: value };
    const cached = state.books.find(item => item.id === book.id);
    if (cached) {
      cached.reading_preferences = book.reading_preferences;
      cached.reading_mode = book.reading_mode;
      cached.reading_direction = book.reading_direction;
      cached.reading_direction_stored = book.reading_direction_stored;
    }
    reader.pendingSettings[field] = value;
    flushBookPreferences();
  }

  function flushBookPreferences() {
    const { book, pendingSettings } = reader;
    const bookId = book.id;
    const generation = authGeneration;
    // Queue by book. Only clear acknowledged changes so a later toggle also
    // retries earlier unsaved fields without overwriting unrelated preferences.
    const previous = reader.settingsChains.get(bookId) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      if (generation !== authGeneration || !state.session?.authenticated) return;
      const changes = { ...pendingSettings };
      if (!Object.keys(changes).length) return;
      try {
        await post(bookUrl(bookId) + '/reading-preferences', changes, { keepalive: true });
        for (const [field, value] of Object.entries(changes)) {
          if (pendingSettings[field] === value) delete pendingSettings[field];
        }
        if (reader.open && reader.book === book) clearReaderMessage('settings-error');
      } catch (error) {
        if (error.status !== 401 && generation === authGeneration) {
          if (reader.open && reader.book === book) readerMessage('阅读设置未保存：' + error.message, 'settings-error', '重试保存', () => {
            if (reader.book === book) flushBookPreferences();
          });
          else toast('阅读设置未能保存：' + error.message);
        }
      }
    });
    reader.settingsChains.set(bookId, operation);
    operation.finally(() => { if (reader.settingsChains.get(bookId) === operation) reader.settingsChains.delete(bookId); });
  }

  function applyReaderPrefs() {
    const dialog = $('#reader');
    const viewport = $('#reader-viewport');
    if (viewport.clientHeight) dialog.style.setProperty('--viewport-height', viewport.clientHeight + 'px');
    ['fit', 'theme'].forEach(key => { dialog.dataset[key] = state.prefs[key]; });
    dialog.dataset.mode = readerMode();
    const scroll = state.prefs.mode === 'webtoon';
    const vertical = verticalPaging();
    const direction = readerDirection();
    dialog.dataset.direction = direction;
    dialog.dataset.paging = vertical ? 'vertical' : 'horizontal';
    const imageVolume = isImageVolume();
    ['reader-chapters', 'chapter-hover-edge'].forEach(id => { $('#' + id).hidden = imageVolume; });
    if (imageVolume) toggleChapters(false);
    $('#reader-help-arrows').textContent = vertical && imageVolume ? '上下翻页时使用 ↑ / ↓' : imageVolume ? '上一页 / 下一页，跟随阅读方向' : '上一话 / 下一话，跟随阅读方向';
    $('#reader-help-description').textContent = scroll ? '上下连续滚动阅读，点击画面中央显示阅读菜单。' : vertical ? '点击画面上方返回上一页，下方翻到下一页；中央显示阅读菜单。也可使用滚轮或上下滑动。长图会先在当前页内滚动，到达边缘后再次操作才翻页。' : '点击画面中央显示阅读菜单。点击两侧、在触屏上左右滑动，或按住鼠标左键左右拖动均可翻页。双页时从右到左会交换图片左右位置。';
    ['mode', 'fit'].forEach(key => { $('#reader-' + key).value = state.prefs[key]; });
    $('#reader-mode').disabled = !reader.book;
    $('#reader-fit').disabled = !reader.book;
    $('#reader-menu-toggle').disabled = !reader.book;
    $('#reader-direction').disabled = scroll || !reader.book;
    $('#reader-direction-vertical').hidden = state.prefs.mode === 'double';
    $('#reader-direction-vertical').disabled = state.prefs.mode === 'double';
    $('#reader-direction-vertical').textContent = scroll ? '从上到下' : '上下翻页';
    $('#reader-direction').value = direction;
    $('#reader-direction').title = scroll ? '条漫模式固定从上到下' : '翻页方向';
    const themeButton = $('#reader-theme');
    themeButton.title = `切换为${state.prefs.theme === 'dark' ? '浅' : '深'}色阅读背景`;
    themeButton.setAttribute('aria-label', themeButton.title);
    $('#tap-left').setAttribute('aria-label', direction === 'rtl' ? '下一页' : '上一页');
    $('#tap-right').setAttribute('aria-label', direction === 'rtl' ? '上一页' : '下一页');
    $('#previous-page use').setAttribute('href', vertical ? '#i-up' : direction === 'rtl' ? '#i-right' : '#i-left');
    $('#next-page use').setAttribute('href', vertical ? '#i-down' : direction === 'rtl' ? '#i-left' : '#i-right');
    $('.page-navigation').dir = direction === 'rtl' ? 'rtl' : 'ltr';
    $('#page-slider').dir = direction === 'rtl' ? 'rtl' : 'ltr';
    $('#reader-turn-hint').dataset.side = vertical ? 'bottom' : scroll ? 'center' : direction === 'rtl' ? 'left' : 'right';
    $('#reader-turn-arrow').textContent = vertical || scroll ? '↓' : direction === 'rtl' ? '←' : '→';
    $('#reader-turn-text').textContent = scroll ? '上下滚动，继续阅读' : vertical ? '点击下方，翻到下一页' : direction === 'rtl' ? '点击左侧，翻到下一页' : '点击右侧，翻到下一页';
  }

  async function openBook(book, startPage = null, sequence = null, options = {}) {
    catalogSearch?.flush();
    if (!book) return;
    if (!options.fromRoute && routing.ready) {
      routing.generation += 1; routing.restoring = false;
      let from = routing.current.view === 'reader' ? Routes.returnTo(routing.current) : routing.current;
      if (routing.current.view === 'reader' && from.view === 'book') from = { ...from, id: String(book.id) };
      commitRoute({ view: 'reader', id: String(book.id), page: startPage === null ? undefined : Number(startPage) + 1, from });
    }
    if ($('#book-detail').open) $('#book-detail').close();
    hideReaderEnd(false);
    reader.endSequence = sequence?.libraryId === String(book.library_id) ? sequence : End.readingSequence(state.books, book, librarySort(book.library_id));
    reader.endBoundaryAt = 0; reader.lastWheelAt = 0;
    flushProgress(true);
    const queuedSave = Promise.allSettled([reader.saveChains.get(book.id), reader.settingsChains.get(book.id)].filter(Boolean));
    cancelPageTurn();
    clearTimeout(reader.chromeTimer);
    disconnectScroll();
    clearReaderImages();
    reader.token += 1;
    const token = reader.token;
    reader.open = true;
    imageSearchUI?.hideSearch();
    reader.book = null;
    reader.loadedPage = null;
    reader.lastVisible = null;
    reader.restoring = null;
    clearReaderMessage();
    $('#reader-title').textContent = book.title;
    $('#reader-series').textContent = book.series || '独立作品';
    $('#page-image-wrap').replaceChildren(readerLoading('正在打开作品…'));
    $('#paged-view').hidden = false;
    $('#scroll-view').hidden = true;
    $('#page-input').value = '';
    $('#page-total').textContent = '/ —';
    $('#page-slider').disabled = true;
    $('#previous-page').disabled = true;
    $('#next-page').disabled = true;
    $('#save-status').textContent = '进度自动保存';
    applyReaderPrefs();
    if (!$('#reader').open) $('#reader').showModal();
    setReaderChrome(true);
    document.body.style.overflow = 'hidden';
    try {
      if (queuedSave) await queuedSave;
      if (!reader.open || token !== reader.token) return;
      const latest = await api(bookUrl(book.id));
      if (!reader.open || token !== reader.token) return;
      if (!latest.page_count) throw new ApiError(latest.format === 'pdf' ? '这个 PDF 暂时没有可阅读的页面。' : '这个文件夹里暂时没有可阅读的图片。', 404);
      reader.book = latest;
      reader.pendingSettings = {};
      if (reader.endSequence?.libraryId !== String(latest.library_id)) reader.endSequence = End.readingSequence(state.books, latest, librarySort(latest.library_id));
      const library = state.libraries.find(item => String(item.id) === String(latest.library_id));
      state.prefs.mode = latest.reading_mode || library?.reading_mode || 'single';
      state.prefs.direction = Users.readingDirection(latest, library);
      reader.sizes = Array.from({ length: latest.page_count }, (_, index) => Model.pageDimensions(latest.page_sizes?.[index]) || {});
      const { coverAlone, offset } = readerSpreadOptions();
      $('#cover-alone').checked = coverAlone;
      $('#spread-offset').checked = offset;
      setReaderSpreadOptions(false);
      toggleChapters(false); $('#reader-help-panel').hidden = true;
      applyReaderPrefs(); renderChapters();
      const cached = state.books.find(item => item.id === latest.id);
      if (cached) Object.assign(cached, latest);
      reader.index = Math.min(latest.page_count - 1, Math.max(0, startPage === null ? latest.progress?.page || 0 : Number(startPage) || 0));
      $('#reader-title').textContent = latest.title;
    $('#reader-series').textContent = joinDistinctText([latest.library_name || library?.name, ...(isImageVolume(latest) ? (latest.models || []).map(model => model.name) : [latest.series]), latest.author]);
      $('#page-slider').disabled = false;
      $('#page-slider').max = latest.page_count - 1;
      $('#page-input').max = latest.page_count;
      setReaderMode();
      updateReaderPosition();
      $('#reader-viewport').focus({ preventScroll: true });
      setReaderChrome(true, true);
    } catch (error) {
      if (token !== reader.token || !reader.open) return;
      if (await handleUnavailableBook(book, error)) return;
      if (error.status !== 401) {
        $('#page-image-wrap').replaceChildren(makePageError(error.message, () => openBook(book)));
        readerMessage(error.message, 'error', '重新打开', () => openBook(book));
      }
    }
  }

  function makeLoading(text) {
    const loading = node('div', 'page-loading');
    loading.setAttribute('role', 'status');
    loading.append(node('span', 'spinner'), node('span', '', text));
    return loading;
  }

  let readerLoadingView;
  function readerLoading(text) {
    if (!readerLoadingView) {
      readerLoadingView = node('div', 'page-loading');
      readerLoadingView.setAttribute('role', 'status');
      const spinner = node('span', 'reader-spinner');
      readerLoadingView.append(spinner, node('span'));
      window.GravelleIndexControls.mountSpinner(spinner, 'xl');
    }
    readerLoadingView.lastElementChild.textContent = text;
    return readerLoadingView;
  }

  function makePageError(text, retry) {
    const error = node('div', 'page-error');
    error.setAttribute('role', 'alert');
    const button = node('button', 'button button-secondary', '重新加载');
    button.addEventListener('click', event => { event.stopPropagation(); retry(); });
    error.append(icon('book'), node('span', '', text), button);
    return error;
  }

  function updateReaderPosition() {
    if (!reader.book) return;
    if (routing.ready && routing.current.view === 'reader' && routing.current.id === String(reader.book.id)) commitRoute({ ...routing.current, page: reader.index + 1 }, { replace: true });
    const spread = state.prefs.mode === 'webtoon' ? [reader.index] : currentSpread();
    $('#page-input').value = spread[0] + 1;
    $('#page-total').textContent = (spread.length > 1 ? '–' + (spread[spread.length - 1] + 1) : '') + ' / ' + reader.book.page_count;
    $('#page-slider').value = reader.index;
    $('#page-slider').setAttribute('aria-valuetext', `第 ${reader.index + 1} 页，共 ${reader.book.page_count} 页`);
    $('#page-slider').style.setProperty('--page-progress', `${reader.book.page_count > 1 ? reader.index / (reader.book.page_count - 1) * 100 : 100}%`);
    $('#previous-page').disabled = reader.index <= 0;
    // The final page keeps its forward control so another click can open the end panel.
    $('#next-page').disabled = false;
    if (reader.index < reader.book.page_count - 1) clearReaderMessage('complete');
  }

  function disconnectScroll() {
    reader.observer?.disconnect();
    reader.observer = null;
    reader.visible.clear();
    cancelAnimationFrame(reader.frame);
    reader.frame = 0;
  }

  function readerMode() {
    const viewport = $('#reader-viewport');
    return Model.effectiveMode(state.prefs.mode, viewport.clientWidth || window.innerWidth, viewport.clientHeight || window.innerHeight);
  }

  // Keep the saved direction separate from the current mode's display fallback.
  function readerDirection() { return Model.effectiveDirection(state.prefs.mode, state.prefs.direction); }
  function verticalPaging() { return state.prefs.mode === 'single' && readerDirection() === 'ttb'; }
  function pagingBlocked() { return !reader.book || reader.endOverlay || reader.turnAnimations.some(animation => animation.playState === 'running') || (window.visualViewport?.scale || 1) > 1.01; }

  function rebuildSpreads() {
    reader.effective = readerMode();
    reader.spreads = reader.effective === 'double' ? doublePageSpreads() : Array.from({ length: reader.book.page_count }, (_, index) => [index]);
  }

  function readerSpreadOptions() {
    const prefs = reader.book?.reading_preferences;
    return { coverAlone: prefs?.cover_alone !== false, offset: prefs?.spread_offset !== false };
  }
  function doublePageSpreads() { return Model.buildSpreads(reader.sizes, readerSpreadOptions()); }

  function currentSpread() {
    if (!reader.book) return [];
    return reader.spreads[Model.spreadForPage(reader.spreads, reader.index)] || [reader.index];
  }

  function neighborSpread(delta) {
    return reader.spreads[Model.spreadForPage(reader.spreads, reader.index) + delta];
  }

  function setReaderMode() {
    if (!reader.book) return;
    disconnectScroll();
    clearReaderImages();
    cancelPageTurn();
    reader.scrollJumpBehavior = 'instant';
    reader.wheelPager.reset();
    reader.epoch += 1;
    reader.loadedPage = null;
    rebuildSpreads(); applyReaderPrefs();
    const scroll = state.prefs.mode === 'webtoon';
    $('#paged-view').hidden = scroll;
    $('#scroll-view').hidden = !scroll;
    $('#reader-viewport').scrollTop = 0;
    if (scroll) buildScrollView();
    else { $('#scroll-view').replaceChildren(); reader.rows = []; renderPage(); }
    updateReaderPosition();
  }

  async function renderPage(turnSide = 0, dragOffset = 0, neighbor = null) {
    if (!reader.book || !reader.open) return;
    const token = reader.token;
    const epoch = ++reader.epoch;
    const spread = currentSpread();
    const wrap = $('#page-image-wrap');
    // Animate a ready spread without flashing a loader. A cache miss commits
    // the turn immediately, even when a speculative preload is still running.
    const ready = spread.every(index => {
      const entry = reader.pageCache.peek(index);
      return entry?.loaded && entry.width >= readerPageWidth(index);
    });
    cancelPageTurn(ready && Boolean(dragOffset));
    const outgoing = ready && turnSide && $('img', wrap) ? wrap.cloneNode(true) : null;
    if (outgoing) {
      outgoing.style.translate = '';
      outgoing.style.top = -$('#reader-viewport').scrollTop + 'px';
      outgoing.style.height = wrap.getBoundingClientRect().height + 'px';
      outgoing.style.bottom = 'auto';
      if (dragOffset) wrap.style.translate = `${dragOffset}px`;
    }
    reader.loadedPage = null;
    if (!ready) {
      wrap.dataset.pages = spread.length;
      wrap.replaceChildren(readerLoading('第 ' + spread.map(index => index + 1).join('、') + ' 页加载中…'));
      $('#reader-viewport').scrollTop = 0;
    }
    try {
      const pendingImages = spread.map(index => loadReaderImage(index));
      configureReaderCache([...spread, ...$$('img', wrap).map(image => Number(image.dataset.page))]);
      const images = await Promise.all(pendingImages);
      if (!reader.open || token !== reader.token || epoch !== reader.epoch || state.prefs.mode === 'webtoon') return;
      rebuildSpreads();
      const nextSpread = currentSpread();
      // Once dimensions are known, a wide original stays intact on its own spread.
      if (nextSpread.join(',') !== spread.join(',')) { reader.index = nextSpread[0]; updateReaderPosition(); renderPage(turnSide, dragOffset, neighbor); return; }
      reader.index = spread[0];
      wrap.dataset.pages = spread.length;
      const byPage = new Map(images.map(image => [Number(image.dataset.page), image]));
      $('#reader-viewport').scrollTop = 0;
      const neighborOffset = neighbor?.firstElementChild ? neighbor.style.translate : '';
      mousePager.reset();
      wrap.replaceChildren(...Model.visualPages(spread, readerDirection()).map(index => byPage.get(index)));
      animatePageTurn(wrap, outgoing, turnSide, dragOffset, neighborOffset);
      reader.loadedPage = Math.max(...spread);
      updateReaderPosition();
      markVisiblePage(reader.loadedPage);
      preloadNeighbors();
      refreshPdfResolution();
    } catch (error) {
      if (!reader.open || token !== reader.token || epoch !== reader.epoch) return;
      mousePager.reset();
      wrap.replaceChildren(makePageError(error.message, () => renderPage()));
    }
  }

  function readerMemoryBudget() { return Performance.get().imageCacheMemoryMB * 1024 * 1024; }
  function readerCacheProtection() { return [...currentSpread(), ...$$('#page-image-wrap img').map(image => Number(image.dataset.page))]; }
  function configureReaderCache(protectedPages = readerCacheProtection()) {
    reader.pageCache.setLimits(Performance.get().imageCacheLimit, readerMemoryBudget(), protectedPages);
  }
  function pageMemoryEstimate(index) {
    if (reader.book?.format === 'pdf') {
      const width = readerPageWidth(index); const known = Model.pageDimensions(reader.sizes[index]);
      return Math.min(16000000 * 4, width * width * (known ? known.height / known.width : 1.5) * 4);
    }
    const known = reader.sizes[index];
    const nearby = state.prefs.mode === 'webtoon' ? reader.sizes[reader.index] : reader.sizes[currentSpread()[0]];
    return Performance.decodedImageBytes(known, Performance.decodedImageBytes(nearby));
  }
  function reserveReaderPreload(index, protectedPages) {
    if (reader.pageCache.peek(index)) return true;
    const estimate = pageMemoryEstimate(index); const budget = readerMemoryBudget();
    if (!budget) return true;
    for (const key of reader.pageCache.keys()) {
      if (reader.pageCache.availableBytes >= estimate) break;
      if (!protectedPages.includes(key)) reader.pageCache.delete(key);
    }
    return reader.pageCache.availableBytes >= estimate;
  }
  function preloadNeighbors() {
    if (!reader.book || state.prefs.mode === 'webtoon') return;
    const protectedPages = currentSpread(); const limit = Performance.get().imageCacheLimit;
    const next = neighborSpread(1) || [], previous = neighborSpread(-1) || [];
    const candidates = [next[0], previous.at(-1), next[1], previous.length > 1 ? previous[0] : undefined].filter(Number.isInteger);
    configureReaderCache(protectedPages);
    reader.preloads = [];
    candidates.slice(0, limit ? Math.max(0, limit - protectedPages.length) : candidates.length).forEach(value => {
      if (!reserveReaderPreload(value, [...protectedPages, ...reader.preloads])) return;
      reader.preloads.push(value); loadReaderImage(value).catch(() => {});
    });
    configureReaderCache(protectedPages);
    if (!verticalPaging() && window.PointerEvent) mousePager.prepare();
  }

  function previewReaderNeighbor(delta) {
    const spread = neighborSpread(delta);
    if (!spread) return null;
    const epoch = reader.epoch, direction = readerDirection();
    const current = currentSpread();
    const limit = Performance.get().imageCacheLimit;
    async function load(spread) {
      if (limit && current.length + spread.length > limit) return [];
      const requests = [];
      for (const index of Model.visualPages(spread, direction)) {
        if (!reserveReaderPreload(index, [...current, ...reader.preloads, ...spread])) break;
        requests.push(loadReaderImage(index));
      }
      const images = await Promise.all(requests);
      return images.length === spread.length ? images : [];
    }
    return load(spread).then(images => {
      if (reader.epoch !== epoch || reader.effective !== 'double' || !images.length) return images;
      const groups = doublePageSpreads();
      const actual = groups[Model.spreadForPage(groups, spread[0])];
      if (actual.join(',') === spread.join(',')) return images;
      return load(actual);
    });
  }

  function clearReaderImages() {
    reader.pdfUpgrades.forEach(entry => entry.cancel?.()); reader.pdfUpgrades.clear();
    reader.pageCache.clear(); reader.preloads = [];
    reader.scrollRetained.keys().forEach(index => reader.rows[index]?.cancel?.()); reader.scrollRetained.clear();
  }

  function loadReaderImage(index) {
    const width = readerPageWidth(index);
    const existing = reader.pageCache.get(index); if (existing && (!width || existing.width >= width || !existing.loaded)) return existing.promise;
    const upgrading = reader.pdfUpgrades.get(index);
    if (upgrading?.width >= width) return upgrading.promise;
    upgrading?.cancel();
    const book = reader.book; const image = node('img');
    image.alt = `${book.title}，第 ${index + 1} 页`; image.dataset.page = index; image.decoding = 'async'; image.draggable = false;
    const entry = { image, promise: null, cancel: null, width, loaded: false, bytes: pageMemoryEstimate(index) };
    const upgrade = Boolean(existing);
    entry.promise = new Promise((resolve, reject) => {
      let settled = false;
      entry.cancel = () => { image.onload = null; image.onerror = null; image.removeAttribute('src'); if (reader.pdfUpgrades.get(index) === entry) reader.pdfUpgrades.delete(index); if (!settled) { settled = true; reject(new Error('图片加载已取消。')); } };
      image.onload = async () => {
        // Download completion can precede decoding by several frames on large
        // pages. Keep the loader visible until the image can actually paint.
        if (image.decode) {
          try { await image.decode(); }
          catch (_) { if (!settled) image.onerror?.(); return; }
          if (settled) return;
        }
        settled = entry.loaded = true; entry.bytes = Performance.decodedImageBytes({ width: image.naturalWidth, height: image.naturalHeight });
        if (reader.book?.id === book.id) reader.sizes[index] = { width: image.naturalWidth, height: image.naturalHeight };
        if (upgrade && reader.pdfUpgrades.get(index) === entry) {
          // Keep the current page intact until its sharper replacement has decoded.
          if (existing.image.parentElement === $('#page-image-wrap')) existing.image.replaceWith(image);
          reader.pdfUpgrades.delete(index); reader.pageCache.set(index, entry);
        }
        resolve(image); queueMicrotask(() => { if (reader.pageCache.peek(index) === entry) { configureReaderCache(); if (image.parentElement === $('#page-image-wrap') && width < readerPageWidth(index)) refreshPdfResolution(); } });
      };
      image.onerror = () => { settled = true; if (reader.pdfUpgrades.get(index) === entry) reader.pdfUpgrades.delete(index); if (reader.pageCache.peek(index) === entry) reader.pageCache.delete(index); reject(new Error(`第 ${index + 1} 页加载失败。请检查网络，或确认${book.format === 'pdf' ? 'PDF 文件' : '图片文件'}仍在写真库中。`)); };
      image.src = pageUrl(book, index, width || 1600);
    });
    if (upgrade) reader.pdfUpgrades.set(index, entry); else reader.pageCache.set(index, entry);
    return entry.promise;
  }

  function readerPageWidth(index) {
    if (reader.book?.format !== 'pdf') return 0;
    const viewport = $('#reader-viewport'); const scroll = state.prefs.mode === 'webtoon';
    return Model.pdfPageWidth({ width: viewport.clientWidth || window.innerWidth, height: viewport.clientHeight || window.innerHeight,
      pixelRatio: window.devicePixelRatio, pages: scroll ? 1 : currentSpread().length, fit: state.prefs.fit, scroll, size: reader.sizes[index] });
  }

  function refreshPdfResolution() {
    if (!reader.open || reader.book?.format !== 'pdf') return;
    if (state.prefs.mode === 'webtoon') {
      reader.visible.forEach(index => loadScrollPage(index, false, true));
      return;
    }
    // No page rerender, scroll reset or new reading-progress event on resize.
    currentSpread().forEach(index => { if (reader.pageCache.peek(index)) loadReaderImage(index).catch(() => {}); });
  }

  function scrollProtectedPages() {
    return new Set([...reader.visible, reader.index, ...(reader.restoring === null ? [] : [reader.restoring])]);
  }

  function scrollRetainedBytes() {
    return reader.scrollRetained.bytes;
  }
  function trimScrollImages(reserveBytes = 0, reserveCount = 0, additionalProtected = []) {
    const limit = Performance.get().imageCacheLimit; const budget = readerMemoryBudget(); if (!limit && !budget) return;
    const protectedPages = new Set([...scrollProtectedPages(), ...additionalProtected]); const retained = reader.scrollRetained.keys().map(index => ({ row: reader.rows[index], index }));
    let count = retained.length; let bytes = scrollRetainedBytes();
    retained.sort((a, b) => Math.abs(b.index - reader.index) - Math.abs(a.index - reader.index)).forEach(({ row, index }) => {
      if ((!limit || count + reserveCount <= limit) && (!budget || bytes + reserveBytes <= budget) || protectedPages.has(index)) return;
      const image = $('img', row.element);
      if (image?.naturalWidth && image.naturalHeight) row.ratio = image.naturalWidth / image.naturalHeight;
      bytes -= row.bytes || pageMemoryEstimate(index); row.bytes = 0;
      row.cancel?.(); row.loaded = false; row.loading = false; row.failed = false; row.element.classList.remove('loaded');
      reader.scrollRetained.delete(index);
      if (row.ratio) row.element.style.aspectRatio = String(row.ratio);
      row.element.replaceChildren(node('span', 'scroll-placeholder', `第 ${index + 1} 页`)); count -= 1;
    });
  }

  function loadScrollBuffer(index) {
    const step = Performance.get().webtoonStep; const limit = Performance.get().imageCacheLimit;
    const protectedPages = scrollProtectedPages();
    const candidates = [];
    for (let distance = 1; distance <= step; distance += 1) candidates.push(index + distance, index - distance);
    const available = limit ? Math.max(0, limit - protectedPages.size) : candidates.length;
    const retainedCandidates = [];
    candidates.filter(value => value >= 0 && value < reader.rows.length && !protectedPages.has(value)).slice(0, available).forEach(value => {
      const row = reader.rows[value]; if (row.loaded || row.loading) { retainedCandidates.push(value); return; }
      const estimate = pageMemoryEstimate(value); trimScrollImages(estimate, 1, retainedCandidates);
      if (readerMemoryBudget() && scrollRetainedBytes() + estimate > readerMemoryBudget()) return;
      loadScrollPage(value); retainedCandidates.push(value);
    });
    trimScrollImages();
  }

  function buildScrollView() {
    const container = $('#scroll-view');
    container.replaceChildren();
    const fragment = document.createDocumentFragment();
    reader.rows = [];
    reader.scrollRetained.clear();
    const token = reader.token;
    const epoch = reader.epoch;
    for (let index = 0; index < reader.book.page_count; index += 1) {
      const row = node('div', 'scroll-page');
      row.dataset.index = index;
      row.setAttribute('aria-label', `第 ${index + 1} 页`);
      row.append(node('span', 'scroll-placeholder', `第 ${index + 1} 页`));
      const dimensions = Model.pageDimensions(reader.sizes[index]);
      const ratio = dimensions ? dimensions.width / dimensions.height : null;
      if (ratio) row.style.aspectRatio = String(ratio);
      reader.rows.push({ element: row, loaded: false, loading: false, failed: false, ratio });
      fragment.append(row);
    }
    container.append(fragment);
    reader.restoring = reader.index;
    reader.observer = new IntersectionObserver(entries => {
      if (!reader.open || token !== reader.token || epoch !== reader.epoch) return;
      entries.forEach(entry => {
        const index = Number(entry.target.dataset.index);
        if (entry.isIntersecting) {
          reader.visible.add(index);
          loadScrollPage(index);
        } else reader.visible.delete(index);
      });
      scheduleVisibleScroll();
    }, { root: $('#reader-viewport'), threshold: [0, .1, .25, .5, .75, 1] });
    reader.rows.forEach(row => reader.observer.observe(row.element));
    const target = reader.index;
    reader.rows[target].element.scrollIntoView({ block: 'start', behavior: 'instant' });
    loadScrollPage(target);
    loadScrollBuffer(target);
  }

  function loadScrollPage(index, retry = false, refresh = false) {
    const row = reader.rows[index];
    const width = readerPageWidth(index);
    const upgrade = Boolean(refresh && row?.loaded && width && width > (row.width || 0));
    if (!row || (row.loaded && !upgrade) || row.loading || (row.failed && !retry)) return;
    const token = reader.token;
    const epoch = reader.epoch;
    const book = reader.book;
    const previousBytes = row.bytes || 0;
    row.loading = true;
    row.bytes = pageMemoryEstimate(index);
    reader.scrollRetained.set(index, row.bytes);
    row.failed = false;
    if (!upgrade) row.element.replaceChildren(node('span', 'scroll-placeholder', `正在加载第 ${index + 1} 页…`));
    const image = node('img');
    image.alt = `${book.title}，第 ${index + 1} 页`;
    image.decoding = 'async';
    image.draggable = false;
    const onLoad = () => {
      if (!reader.open || token !== reader.token || epoch !== reader.epoch || reader.rows[index] !== row || !row.loading) return;
      row.loaded = true;
      row.loading = false;
      row.width = width;
      row.bytes = Performance.decodedImageBytes({ width: image.naturalWidth, height: image.naturalHeight });
      reader.scrollRetained.set(index, row.bytes);
      reader.sizes[index] = { width: image.naturalWidth, height: image.naturalHeight };
      row.ratio = image.naturalWidth / image.naturalHeight;
      row.element.style.aspectRatio = '';
      row.element.classList.add('loaded');
      row.element.replaceChildren(image);
      if (reader.restoring === index) {
        row.element.scrollIntoView({ block: 'start', behavior: reader.scrollJumpBehavior });
        reader.restoring = null;
      }
      trimScrollImages();
      scheduleVisibleScroll();
      if (book.format === 'pdf' && width < readerPageWidth(index)) queueMicrotask(() => {
        if (reader.open && token === reader.token && epoch === reader.epoch && reader.rows[index] === row && reader.visible.has(index)) loadScrollPage(index, false, true);
      });
    };
    const onError = () => {
      if (!reader.open || token !== reader.token || epoch !== reader.epoch || reader.rows[index] !== row || !row.loading) return;
      row.loading = false;
      if (upgrade) { row.failed = false; row.bytes = previousBytes; reader.scrollRetained.set(index, row.bytes); return; }
      row.bytes = 0;
      reader.scrollRetained.delete(index);
      row.failed = true;
      row.element.replaceChildren(makePageError(`第 ${index + 1} 页加载失败`, () => loadScrollPage(index, true)));
    };
    image.addEventListener('load', onLoad, { once: true });
    image.addEventListener('error', onError, { once: true });
    row.cancel = () => {
      image.removeEventListener('load', onLoad); image.removeEventListener('error', onError); image.removeAttribute('src');
      const wasLoading = row.loading; row.loading = false;
      if (reader.rows[index] !== row) return;
      if (!row.loaded) { row.bytes = 0; reader.scrollRetained.delete(index); }
      else if (wasLoading && upgrade) { row.bytes = previousBytes; reader.scrollRetained.set(index, row.bytes); }
    };
    image.src = pageUrl(book, index, width || 1600);
  }

  function scheduleVisibleScroll() {
    if (reader.frame || !reader.open || state.prefs.mode !== 'webtoon') return;
    reader.frame = requestAnimationFrame(() => { reader.frame = 0; chooseVisibleScroll(); syncReaderEndBoundary(); });
  }

  function chooseVisibleScroll() {
    if (!reader.book || !reader.open || state.prefs.mode !== 'webtoon') return;
    const viewport = $('#reader-viewport').getBoundingClientRect();
    const readingLine = viewport.top + Math.min(viewport.height * .35, 220);
    let current = null;
    let distance = Infinity;
    // Only pages the IntersectionObserver reports as visible can affect progress.
    reader.visible.forEach(index => {
      const row = reader.rows[index];
      const rect = row.element.getBoundingClientRect();
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return;
      const delta = rect.top <= readingLine && rect.bottom >= readingLine ? 0 : Math.min(Math.abs(rect.top - readingLine), Math.abs(rect.bottom - readingLine));
      if (delta < distance) { distance = delta; current = index; }
    });
    if (current === null || (reader.restoring !== null && current !== reader.restoring)) return;
    if (reader.index !== current) { reader.index = current; updateReaderPosition(); }
    loadScrollBuffer(current);
    if (reader.rows[current].loaded) {
      reader.loadedPage = current;
      markVisiblePage(current);
    }
  }

  function setReaderPage(value, dragOffset = 0, neighbor = null) {
    if (!reader.book || !reader.open) return;
    const index = Math.min(reader.book.page_count - 1, Math.max(0, Math.round(Number(value)) || 0));
    if (index === reader.index && state.prefs.mode !== 'webtoon') return;
    const turnSide = Math.sign(index - reader.index) * (readerDirection() === 'rtl' ? -1 : 1);
    reader.index = index;
    updateReaderPosition();
    if (state.prefs.mode !== 'webtoon') renderPage(turnSide, dragOffset, neighbor);
    else {
      reader.scrollJumpBehavior = 'smooth';
      reader.restoring = index;
      reader.rows[index].element.scrollIntoView({ block: 'start', behavior: 'smooth' });
      loadScrollPage(index);
      loadScrollBuffer(index);
      if (reader.rows[index].loaded) { reader.restoring = null; scheduleVisibleScroll(); }
    }
  }

  function canFinishReader() {
    if (!reader.open || !reader.book || reader.endOverlay) return false;
    const vertical = state.prefs.mode === 'webtoon';
    return End.canFinish({
      mode: state.prefs.mode, pageCount: reader.book.page_count,
      loadedPage: vertical ? (reader.rows[reader.book.page_count - 1]?.loaded ? reader.book.page_count - 1 : null) : reader.loadedPage,
      pages: vertical ? [] : currentSpread(), restoring: reader.restoring,
      atBottom: vertical && End.atScrollBottom($('#reader-viewport'))
    });
  }

  function syncReaderEndBoundary() {
    if (canFinishReader()) reader.endBoundaryAt ||= Date.now();
    else reader.endBoundaryAt = 0;
  }

  function hideReaderEnd(restoreFocus = true) {
    const overlay = reader.endOverlay;
    if (!overlay) return;
    reader.endOverlay = null;
    overlay.element.remove();
    overlay.siblings.forEach(([element, wasInert]) => { if (element.isConnected) element.inert = wasInert; });
    $('#reader').removeAttribute('data-end-open');
    if (restoreFocus && reader.open) {
      setReaderChrome(true);
      $('#reader-viewport').focus({ preventScroll: true });
    }
    reader.endBoundaryAt = 0;
    reader.lastWheelAt = Date.now();
  }

  function showReaderEnd() {
    if (!canFinishReader()) return false;
    const book = reader.book;
    if (state.prefs.mode === 'webtoon') {
      reader.index = book.page_count - 1; reader.loadedPage = reader.index;
      updateReaderPosition(); markVisiblePage(reader.index);
    }
    const sequence = reader.endSequence || End.readingSequence(state.books, book, librarySort(book.library_id));
    const next = End.nextInSequence(state.books, book, sequence);
    const overlay = node('section', 'reader-end-overlay'); overlay.id = 'reader-end';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'reader-end-title');
    const panel = node('div', 'reader-end-panel');
    const heading = node('header', 'reader-end-heading');
    const title = node('h2', '', book.title); title.id = 'reader-end-title';
    heading.append(node('p', '', '已到作品最后一页'), title);
    const actions = node('div', 'reader-end-actions');
    const primary = node('div', 'reader-end-action-row'); const secondary = node('div', 'reader-end-action-row secondary');
    const action = (name, text, handler, className = '') => {
      const button = node('button', 'reader-end-action ' + className); button.type = 'button';
      button.append(icon(name), node('span', '', text)); button.addEventListener('click', handler); return button;
    };
    const favorite = action('heart', book.favorite ? '取消收藏' : '收藏作品', async () => {
      favorite.disabled = true;
      try { await toggleFavorite(book); updateFavorite(); }
      catch (error) { if (error.status !== 401) showError(error.message); }
      finally { favorite.disabled = false; }
    });
    favorite.id = 'reader-end-favorite';
    const updateFavorite = () => {
      favorite.setAttribute('aria-pressed', String(Boolean(book.favorite)));
      $('use', favorite)?.setAttribute('href', book.favorite ? '#i-heart-filled' : '#i-heart');
      $('span', favorite).textContent = book.favorite ? '取消收藏' : '收藏作品';
    };
    updateFavorite();
    const nextButton = action('arrow', '阅读下一本', async () => {
      if (nextButton.disabled) return;
      const token = reader.token;
      nextButton.disabled = true;
      error.hidden = true;
      await Promise.allSettled([flushProgress(true), ...reader.saveChains.values(), ...reader.settingsChains.values()]);
      if (!reader.open || reader.token !== token || reader.endOverlay?.element !== overlay) return;
      if (reader.pending?.bookId === book.id || reader.noticeType === 'settings-error') {
        showError('阅读记录或设置尚未保存，请检查连接后重试。');
        nextButton.disabled = false; return;
      }
      const target = End.nextInSequence(state.books, book, sequence);
      if (!target) { note.textContent = '已是当前排列中的最后一本。'; return; }
      hideReaderEnd(false);
      openBook(target, 0, sequence);
    }, 'next');
    nextButton.id = 'reader-end-next'; nextButton.disabled = !next;
    const last = action('left', '返回最后一页', () => hideReaderEnd()); last.id = 'reader-end-last';
    const first = action('book', '返回第一页', () => { hideReaderEnd(); setReaderPage(0); }); first.id = 'reader-end-first';
    const library = action('folder', '返回' + libraryLabel(book), () => { closeReader(true, { fromRoute: true }); if ($('#book-detail').open) $('#book-detail').close(); selectLibrary(book.library_id); }); library.id = 'reader-end-library';
    const detail = action('book', '返回作品详情', () => { closeReader(true, { fromRoute: true }); showBookDetail(book); }); detail.id = 'reader-end-detail';
    primary.append(favorite, nextButton); secondary.append(last, first, library, detail); actions.append(primary, secondary);
    const note = node('p', 'reader-end-next-note', next ? `下一本 · ${next.title}` : '已是当前排列中的最后一本。'); note.id = 'reader-end-next-note';
    const error = node('p', 'reader-end-error'); error.hidden = true; error.setAttribute('role', 'alert');
    const showError = message => { error.textContent = message; error.hidden = false; };
    const related = node('section', 'reader-end-recommendations'); related.setAttribute('aria-label', '同写真库作品推荐');
    related.append(node('h3', '', '作品推荐'), node('p', '', `来自 ${book.library_name || '同一写真库'}`));
    const grid = node('div', 'reader-end-recommendation-grid');
    const suggestions = End.recommendations(state.books, book, sequence.sort);
    suggestions.forEach(item => {
      const button = node('button', 'reader-end-recommendation'); button.type = 'button'; button.dataset.bookId = String(item.id);
      button.setAttribute('aria-label', `查看推荐作品《${item.title}》详情`);
      button.append(makeCover(item, 'reader-end-cover'), node('strong', '', item.title), node('small', '', `${item.page_count} 页`));
      button.addEventListener('click', () => { closeReader(true, { fromRoute: true }); showBookDetail(item); }); grid.append(button);
    });
    related.append(suggestions.length ? grid : node('p', 'reader-end-empty', '这个写真库暂时没有其他作品。'));
    panel.append(heading, actions, note, error, related); overlay.append(panel);
    setReaderChrome(false); toggleChapters(false); $('#reader-help-panel').hidden = true; clearReaderMessage('complete');
    const shell = $('.reader-shell');
    const siblings = Array.from(shell.children).map(element => [element, element.inert]);
    siblings.forEach(([element]) => { element.inert = true; });
    reader.endOverlay = { element: overlay, siblings };
    shell.append(overlay); $('#reader').dataset.endOpen = 'true';
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hideReaderEnd(); return; }
      if (event.key === 'Tab') {
        const buttons = $$('button:not(:disabled)', overlay); const first = buttons[0]; const lastButton = buttons.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); lastButton?.focus(); }
        else if (!event.shiftKey && document.activeElement === lastButton) { event.preventDefault(); first?.focus(); }
      }
      // Keep reader shortcuts from turning pages behind this modal.
      event.stopPropagation();
    });
    last.focus({ preventScroll: true });
    flushProgress(true);
    return true;
  }

  function scrollReader(delta, allowFinish = true) {
    if (delta > 0 && allowFinish && showReaderEnd()) return;
    $('#reader-viewport').scrollBy({ top: delta * $('#reader-viewport').clientHeight * .8, behavior: 'smooth' });
  }

  function movePage(delta, dragOffset = 0, neighbor = null) {
    if (!reader.book || reader.endOverlay) return false;
    if (delta > 0 && showReaderEnd()) return false;
    if (state.prefs.mode === 'webtoon') { setReaderPage(reader.index + delta); return false; }
    const spread = neighborSpread(delta);
    if (!spread) return false;
    setReaderPage(spread[0], dragOffset, neighbor);
    return true;
  }
  function physicalPage(side) { movePage(side * (readerDirection() === 'rtl' ? -1 : 1)); }
  function verticalKeyPage(delta, event) {
    if (pagingBlocked()) return;
    const viewport = $('#reader-viewport');
    if (Model.canScrollPage(delta, viewport)) viewport.scrollBy({ top: delta * viewport.clientHeight * .8, behavior: 'smooth' });
    else if (!event.repeat) movePage(delta);
  }

  function chapterBooks() {
    if (!reader.book || isImageVolume()) return [];
    const parentPath = book => { const path = String(book.path || '').replaceAll('\\', '/'); return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''; };
    const parent = parentPath(reader.book);
    return state.books.filter(book => String(book.library_id) === String(reader.book.library_id) && parentPath(book) === parent).sort((a, b) => collator.compare(a.path || a.title, b.path || b.title));
  }

  function moveChapter(delta) {
    if (!reader.book || isImageVolume()) return;
    const chapters = chapterBooks();
    const current = chapters.findIndex(book => book.id === reader.book.id);
    const next = chapters[current + delta];
    if (next) openBook(next);
    else readerMessage(delta > 0 ? '已经是最后一话。' : '已经是第一话。', 'info');
  }

  function renderChapters(requestedPage = null) {
    const chapters = chapterBooks();
    $('#chapter-context').textContent = reader.book?.series || reader.book?.title || '';
    const size = Performance.get().chapterPageSize || Math.max(5, Math.floor((window.innerHeight - 210) / 54));
    const signature = JSON.stringify([reader.book?.id, chapters.map(book => book.id), size]);
    if (chapterPaging.signature !== signature) { chapterPaging.signature = signature; chapterPaging.page = Math.floor(Math.max(0, chapters.findIndex(book => book.id === reader.book?.id)) / size); }
    if (requestedPage !== null) chapterPaging.page = requestedPage;
    const page = Performance.paginate(chapters.length, chapterPaging.page, size); chapterPaging.page = page.page;
    $('#chapter-list').replaceChildren(...chapters.slice(page.start, page.end).map((book, offset) => {
      const index = page.start + offset;
      const button = node('button', 'chapter-item'); button.type = 'button';
      button.classList.toggle('active', book.id === reader.book.id);
      if (book.id === reader.book.id) button.setAttribute('aria-current', 'page');
      button.append(node('span', 'chapter-order', String(index + 1).padStart(2, '0')), node('span', '', book.title), node('small', '', `${book.page_count} 页`));
      button.addEventListener('click', () => { toggleChapters(false); if (book.id !== reader.book.id) openBook(book); });
      return button;
    }));
    let pagination = $('#chapter-pagination'); if (!pagination) { pagination = node('div', 'page-pagination chapter-pagination'); pagination.id = 'chapter-pagination'; pagination.dataset.paginationLabel = '章节分页'; $('#chapter-list').after(pagination); }
    renderPagination(pagination, page, value => renderChapters(value));
  }

  function toggleChapters(value = $('#chapter-drawer').hidden) {
    if (isImageVolume()) value = false;
    $('#chapter-drawer').hidden = !value;
    $('#reader-chapters').setAttribute('aria-expanded', String(value));
    if (value) $('#chapter-list .active')?.scrollIntoView({ block: 'nearest' });
  }

  function toggleHelp() {
    setReaderSpreadOptions(false);
    $('#reader-help-panel').hidden = !$('#reader-help-panel').hidden;
  }

  function markVisiblePage(index) {
    if (!reader.book || !reader.open || document.visibilityState === 'hidden') return;
    const completed = !isImageVolume() && index === reader.book.page_count - 1;
    // The first visible page of every visit refreshes its reading timestamp,
    // including a return to the same saved page on another device.
    const alreadyCaptured = reader.lastVisible?.bookId === reader.book.id
      && reader.lastVisible.page === index && reader.lastVisible.completed === completed;
    if (!alreadyCaptured) {
      reader.pending = { bookId: reader.book.id, page: index, completed, seq: ++reader.saveSeq, accountGeneration: authGeneration };
      reader.lastVisible = { bookId: reader.book.id, page: index, completed };
      $('#save-status').textContent = '等待保存…';
      clearTimeout(reader.saveTimer);
      reader.saveTimer = setTimeout(() => flushProgress(), 550);
    }
  }

  function flushProgress(keepalive = false) {
    clearTimeout(reader.saveTimer);
    const item = reader.pending;
    if (!item) return Promise.resolve();
    reader.pending = null;
    const predecessor = reader.saveChains.get(item.bookId) || Promise.resolve();
    const operation = predecessor.catch(() => {}).then(async () => {
      if (item.accountGeneration !== authGeneration || !state.session?.authenticated) return;
      if (reader.open && reader.book?.id === item.bookId) $('#save-status').textContent = '正在保存…';
      try {
        const data = await post(bookUrl(item.bookId) + '/progress', { page: item.page, completed: item.completed }, { keepalive });
        const progress = data.progress || { page: item.page, completed: item.completed, updated_at: Date.now() / 1000 };
        const cached = state.books.find(book => book.id === item.bookId);
        if (cached) cached.progress = progress;
        if (reader.book?.id === item.bookId) reader.book.progress = progress;
        if (reader.open && reader.book?.id === item.bookId && !reader.pending) {
          $('#save-status').textContent = '进度已保存';
          clearReaderMessage('error');
        }
        if (!reader.open) renderLibrary();
      } catch (error) {
        if (error.status !== 401) {
          if (!reader.pending || reader.pending.seq < item.seq) reader.pending = item;
          if (reader.open && reader.book?.id === item.bookId) {
            $('#save-status').textContent = '进度未保存';
            readerMessage('进度保存失败：' + error.message, 'error', '重试保存', () => flushProgress(true));
          } else toast('进度未能保存：' + error.message);
        }
      }
    });
    reader.saveChains.set(item.bookId, operation);
    operation.finally(() => { if (reader.saveChains.get(item.bookId) === operation) reader.saveChains.delete(item.bookId); });
    return operation;
  }

  function closeReader(save = true, options = {}) {
    closeReaderChoice();
    hideReaderEnd(false);
    const saved = save ? Promise.allSettled([flushProgress(true), ...reader.saveChains.values(), ...reader.settingsChains.values()]) : Promise.resolve();
    const closingBookId = reader.book?.id;
    reader.open = false;
    readerBarHover.reset();
    readerFullscreen.reset();
    reader.token += 1;
    reader.epoch += 1;
    clearTimeout(reader.chromeTimer);
    cancelPageTurn();
    disconnectScroll();
    clearReaderImages();
    reader.rows = [];
    $('#page-image-wrap').replaceChildren();
    $('#scroll-view').replaceChildren();
    if ($('#reader').open) $('#reader').close();
    document.body.style.overflow = '';
    renderLibrary();
    if (save) {
      const returnTo = $$('.book-open').find(element => element.dataset.bookId === String(closingBookId));
      (returnTo || $('#search')).focus({ preventScroll: true });
    }
    if (save) saved.then(() => { if (!reader.open && state.session?.authenticated) refreshLibrary(); });
    if (save && !options.fromRoute && routing.current.view === 'reader') returnFromOverlay();
  }

  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#login-submit');
    button.disabled = true;
    $('#login-error').hidden = true;
    try {
      if (!state.session) { state.session = await api('/api/session'); showLogin(); return; }
      const registering = Boolean(state.session?.registration_required);
      if (registering && $('#password').value !== $('#password-confirm').value) throw new Error('两次输入的密码不一致。');
      const payload = { username: $('#username').value.trim(), password: $('#password').value };
      if (registering) {
        if (state.session?.password_required) payload.setup_password = $('#setup-password').value;
      }
      await post(registering ? '/api/register' : '/api/login', payload);
      state.session = await api('/api/session');
      ['password', 'password-confirm', 'setup-password'].forEach(id => { $('#' + id).value = ''; });
      showLibrary();
      state.loading = !state.loaded;
      await refreshLibrary();
      await restoreLocation();
    } catch (error) {
      $('#login-error').textContent = error.status === 401 ? '用户名或密码不正确，请再试一次。' : error.message;
      $('#login-error').hidden = false;
      $('#password').focus();
    } finally { button.disabled = false; }
  });

  $('#sidebar-settings').addEventListener('click', () => navigate('settings'));
  $('#manage-shares').addEventListener('click', () => { if (requireAccess() && isAdmin()) navigate('settings', { section: 'shares' }); });
  $('#interface-theme').addEventListener('change', event => applyInterfaceTheme(event.target.value));
  $('#sidebar-display-open').addEventListener('click', () => openDisplaySettings());
  $('#home-display-open').addEventListener('click', () => openDisplaySettings(true));
  $('#home-edit-display').addEventListener('click', () => openDisplaySettings(true));
  $('#sidebar-display-save').addEventListener('click', () => {
    if (!displayDraft) return;
    const { home, order, hidden } = displayDraft;
    const preferences = { order, hidden };
    storePreference(home ? 'home-sections' : 'sidebar-items', JSON.stringify(preferences));
    if (home) {
      homePreferences = preferences;
      if (state.view === 'home') renderLibrary();
    } else applySidebarPreferences(preferences);
    $('#sidebar-display-dialog').close();
  });
  ['sidebar-display-close', 'sidebar-display-cancel'].forEach(id => $('#' + id).addEventListener('click', () => $('#sidebar-display-dialog').close()));
  $('#sidebar-display-dialog').addEventListener('close', event => { if (!event.currentTarget.open) displayDraft = null; });
  bindOrderDrag($('#sidebar-item-settings'), moveDisplayEntry);
  $('#check-updates').addEventListener('click', checkUpdates);
  $('#manage-users').addEventListener('click', showUsersList);
  ['users-close', 'users-done'].forEach(id => $('#' + id).addEventListener('click', () => { if (!userManagement.busy) $('#users-dialog').close(); }));
  $('#users-dialog').addEventListener('cancel', event => { if (userManagement.busy) event.preventDefault(); });
  $('#user-create').addEventListener('click', () => showUserForm());
  $('#edit-profile').addEventListener('click', showProfileForm);
  $('#create-library').addEventListener('click', () => showLibraryForm());
  $('#home-all-libraries').addEventListener('click', () => navigate('libraries'));
  $('#home-all-magazines').addEventListener('click', () => navigate('magazines'));
  ['selection-manage', 'selection-toggle'].forEach(id => $('#' + id).addEventListener('click', () => {
    if (selection.busy || !Batch.kind(state.view, isAdmin())) return;
    selection.enabled = !selection.enabled; selection.ids.clear(); renderSelection();
    if (state.view === 'models') renderModels();
    if (!selection.enabled) $('#selection-manage').focus({ preventScroll: true });
  }));
  $('#selection-all').addEventListener('click', () => {
    if (selection.busy) return;
    const items = selectionItems();
    const limitModels = state.view === 'models' && items.length > 500;
    const clear = limitModels ? selection.ids.size > 0 : selection.ids.size === items.length;
    selection.ids = new Set(clear ? [] : (limitModels ? items.slice(0, 500) : items).map(item => String(item.id)));
    renderSelection();
  });
  $('#selection-unused').addEventListener('click', () => {
    if (!selection.enabled || selection.busy || Batch.kind(state.view, isAdmin()) !== 'models') return;
    const unused = Batch.unusedModels(state.models);
    selection.ids = new Set(unused.slice(0, 500).map(model => String(model.id)));
    if (unused.length > 500) toast('已选前 500 位未使用的模特，其余可分批移除。');
    renderSelection();
  });
  ['models', 'remove', 'scan', 'favorite', 'random'].forEach(action => $('#selection-' + action).addEventListener('click', () => batchAction(action)));
  $('#selection-order').addEventListener('click', openLibraryOrder);
  bindOrderDrag($('#library-order-list'), moveLibraryEntry);
  $('#library-order-save').addEventListener('click', saveLibraryOrder);
  ['library-order-close', 'library-order-cancel'].forEach(id => $('#' + id).addEventListener('click', () => $('#library-order-dialog').close()));
  $('#library-order-dialog').addEventListener('cancel', event => { if (libraryOrderDraft?.saving) event.preventDefault(); });
  $('#library-order-dialog').addEventListener('close', event => { if (!event.currentTarget.open) libraryOrderDraft = null; });
  ['batch-model-close', 'batch-model-cancel'].forEach(id => $('#' + id).addEventListener('click', closeBatchModelForm));
  $('#batch-model-dialog').addEventListener('cancel', event => { if (batchModels.busy) event.preventDefault(); });
  $('#batch-model-dialog').addEventListener('close', () => { batchModels.context = null; batchModels.generation += 1; batchModels.ids = []; batchModels.selected.clear(); batchModels.busy = false; });
  $('#batch-model-search').addEventListener('input', renderBatchModels);
  $('#batch-model-search').addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
  $('#batch-model-show-new').addEventListener('click', () => {
    if (batchModels.busy || !requireAccess('manage_models')) return;
    const row = $('#batch-model-new-row'); row.hidden = !row.hidden;
    $('#batch-model-show-new').setAttribute('aria-expanded', String(!row.hidden));
    if (!row.hidden) { if (!$('#batch-model-new').value) $('#batch-model-new').value = $('#batch-model-search').value.trim(); $('#batch-model-new').focus(); }
  });
  $('#batch-model-new').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); createBatchModel(); } });
  $('#batch-model-add').addEventListener('click', createBatchModel);
  $('#batch-model-clear').addEventListener('change', syncBatchModelForm);
  $('#batch-model-form').addEventListener('submit', saveBatchModels);
  $('#library-remove').addEventListener('click', () => removeCurrent('libraries'));
  $('#metadata-remove').addEventListener('click', () => removeCurrent('books'));
  $('#remove-cancel').addEventListener('click', () => finishRemoval(false));
  $('#remove-confirm').addEventListener('click', () => finishRemoval(true));
  $('#remove-dialog').addEventListener('cancel', event => { event.preventDefault(); finishRemoval(false); });
  $('#remove-dialog').addEventListener('close', () => finishRemoval(false));
  const modelAvatarInput = $('#model-avatar-upload');
  const chooseModelAvatar = file => readAvatarEdit('model', file);
  boardControls?.mountFileUpload?.(modelAvatarInput, {
    variant: 'avatar', target: $('#model-avatar-picker'), preview: $('#model-avatar-preview'),
    label: '上传头像', description: $('#model-avatar-hint').textContent, onSelect: chooseModelAvatar
  });
  modelAvatarInput.addEventListener('change', () => chooseModelAvatar(modelAvatarInput.files[0]));
  $('#model-avatar-reset').addEventListener('click', resetModelAvatar);
  $('#model-dialog').addEventListener('close', () => clearAvatarEdit('model'));
  $('#model-avatar-regenerate').addEventListener('click', regenerateModelAvatar);
  $('#edit-model').addEventListener('click', () => showModelForm(currentModel()));
  $('#edit-library').addEventListener('click', () => showLibraryForm(currentLibrary()));
  $$('#side-nav [data-view]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
  $('#nav-toggle').addEventListener('click', () => {
    const open = $('#sidebar').classList.toggle('is-open'); $('#nav-backdrop').hidden = !open; $('#nav-toggle').setAttribute('aria-expanded', String(open));
  });
  $('#nav-backdrop').addEventListener('click', () => { $('#sidebar').classList.remove('is-open'); $('#nav-backdrop').hidden = true; $('#nav-toggle').setAttribute('aria-expanded', 'false'); });
  $('#library-dialog-close').addEventListener('click', () => $('#library-dialog').close());
  $('#library-dialog').addEventListener('close', () => {
    if ($('#library-dialog').open) return;
    libraryFormGeneration += 1; sourceRequest++; clearDirectoryPicker(); librarySources = [];
    for (const row of $$('.library-path-row', $('#library-paths'))) disposeLibraryPath(row);
  });
  $('#library-type').addEventListener('change', updateLibraryTypeFields);
  $('#library-mode').addEventListener('change', updateLibraryReadingDirection);
  $('#library-cloud-interval').addEventListener('change', updateCloudScanHint);
  $('#library-direction').addEventListener('change', event => { if (!event.target.disabled) event.target.dataset.pagedDirection = event.target.value; });
  $('#library-add-path').addEventListener('click', () => { if ($$('.library-path-row', $('#library-paths')).length < 20) addLibraryPath('', true); });
  $('#directory-parent').addEventListener('click', event => browseDirectory(event.currentTarget.dataset.path));
  $('#directory-roots').addEventListener('change', event => browseDirectory(event.currentTarget.value));
  $('#webdav-connect').addEventListener('click', () => {
    if (!requireAccess()) return;
    const rows = $$('.library-path-row');
    const target = rows.find(row => !$('.library-path-input', row).value.trim()) ||
      (!state.editingLibrary && rows.length === 1 && librarySourcePath(rows[0]) === state.rootPath ? rows[0] : null);
    if (!target && rows.length >= 20) { toast('单个媒体库最多添加 20 个目录。'); return; }
    const generation = libraryFormGeneration;
    storageUI.openEditor({ inline: true, onSaved(source) {
      if (generation !== libraryFormGeneration || !$('#library-dialog').open) return;
      sourceRequest++;
      const refreshSources = !librarySources || !$('#library-source-error').hidden;
      updateSources([...(librarySources || []).filter(s => s.id !== source.id), source]);
      $('#library-source-error').hidden = true;
      if (refreshSources) loadLibrarySources();
      const select = $('.library-source', target || addLibraryPath());
      select.value = 'dav://' + source.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } });
  });
  $('#directory-select').addEventListener('click', () => {
    if (!libraryBrowseRow?.isConnected) return;
    const input = $('.library-path-input', libraryBrowseRow);
    input.value = displayDirectory(state.directoryPath);
    input.setCustomValidity('');
    clearDirectoryPicker();
    input.focus();
  });
  $('#directory-cancel').addEventListener('click', clearDirectoryPicker);
  $('#library-author').addEventListener('change', () => { const creating = $('#library-author').value === '__new__'; $('#library-author-new').hidden = !creating; $('#library-author-error').hidden = true; if (creating) $('#library-new-author').focus(); });
  $('#library-new-author').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); $('#library-create-author').click(); } });
  $('#library-create-author').addEventListener('click', async () => {
    if (!requireAccess()) return;
    const name = $('#library-new-author').value.trim(); if (!name) { $('#library-author-error').textContent = '请输入新模特名称。'; $('#library-author-error').hidden = false; $('#library-new-author').focus(); return; }
    const generation = libraryFormGeneration;
    const button = $('#library-create-author'); button.disabled = true; $('#library-save').disabled = true; $('#library-author-error').hidden = true;
    try {
      const result = await post('/api/models', { name }); const existing = state.models.find(model => String(model.id) === String(result.model.id)); if (existing) Object.assign(existing, result.model); else state.models.push(result.model);
      state.models.sort((a, b) => collator.compare(a.name, b.name)); updateCounts(); if (generation !== libraryFormGeneration || !$('#library-dialog').open) return;
      renderLibraryAuthors(result.model.id); $('#library-author-new').hidden = true; $('#library-new-author').value = ''; (window.GravelleFormSelect?.mount($('#library-author')) || $('#library-author')).focus();
    } catch (error) { if (generation === libraryFormGeneration && $('#library-dialog').open) { $('#library-author-error').textContent = error.message; $('#library-author-error').hidden = false; } }
    finally { if (generation === libraryFormGeneration) { button.disabled = false; $('#library-save').disabled = false; } }
  });
  $('#library-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!requireAccess()) return;
    const magazine = $('#library-type').value === 'magazine';
    if (!magazine && $('#library-author').value === '__new__') { $('#library-author-error').textContent = '请先新建模特，或从已有模特中选择一人。'; $('#library-author-error').hidden = false; $('#library-new-author').focus(); return; }
    const button = $('#library-save'); button.disabled = true; $('#library-form-error').hidden = true;
    const generation = authGeneration; const formGeneration = libraryFormGeneration;
    const data = { name: $('#library-name').value.trim(), media_type: $('#library-type').value, paths: $$('.library-path-row', $('#library-paths')).map(librarySourcePath), reading_mode: $('#library-mode').value, reading_direction: $('#library-direction').dataset.pagedDirection || 'ltr', hide_date_prefix: $('#library-hide-date').checked, apply_reading_defaults: Boolean(state.editingLibrary && $('#library-apply-reading').checked), exclude_rules: $('#library-excludes').value.split(/\r?\n/).map(value => value.trim()).filter(value => value && !value.startsWith('#')), default_author_id: $('#library-author').value || null };
    data.incremental_scan = !$('#library-incremental-field').hidden && libraryScanOption.value();
    if (!$('#library-cloud-settings').hidden) {
      data.webdav_scan_interval = Number($('#library-cloud-interval').value);
      data.webdav_precache = $('#library-cloud-precache').checked;
    }
    if (magazine) delete data.default_author_id;
    try {
      if (generation !== authGeneration || !isAdmin() || formGeneration !== libraryFormGeneration || !$('#library-dialog').open) return;
      const result = await post('/api/libraries' + (state.editingLibrary ? '/' + encodeURIComponent(state.editingLibrary) : ''), data);
      if (state.refreshPromise) await state.refreshPromise;
      if (generation !== authGeneration || formGeneration !== libraryFormGeneration || !$('#library-dialog').open) return;
      // The edit button is available again before the next catalogue fetch completes.
      const saved = state.libraries.find(item => item.id === result.library.id);
      if (saved) Object.assign(saved, result.library);
      state.libraryId = String(result.library.id); state.query = ''; state.series = ''; $('#search').value = '';
      storePreference('library', state.libraryId);
      $('#library-dialog').close();
      resetSelection(); state.view = 'library'; state.sort = librarySort(state.libraryId); $('#sort').value = state.sort; state.loading = true; syncViewRoute(); await refreshLibrary();
      toast(libraryLabel(result.library) + (state.editingLibrary ? '设置已保存，正在重新扫描。' : '已创建，正在扫描。'));
    } catch (error) { $('#library-form-error').textContent = error.message; $('#library-form-error').hidden = false; }
    finally { button.disabled = false; }
  });
  $$('.scan-trigger').forEach(button => button.addEventListener('click', scanLibrary));
  catalogSearch = Catalog.createSearchInput(value => {
    if (selection.busy) return;
    state.query = value;
    if (['libraries', 'magazines'].includes(state.view)) {
      renderLibraryOverview();
      renderSelection();
    } else renderLibrary();
    syncViewRoute(true);
  });
  for (const input of [$('#search'), $('#library-name-search')]) {
    input.addEventListener('input', event => catalogSearch.input(input.value, event.isComposing));
    input.addEventListener('compositionstart', () => catalogSearch.compositionStart());
    input.addEventListener('compositionend', () => catalogSearch.compositionEnd(input.value));
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter') catalogSearch.flush();
      if (event.key === 'Escape' && input.value && input.id === 'library-name-search') {
        event.preventDefault();
        input.value = '';
        catalogSearch.input('');
        catalogSearch.flush();
      }
    });
  }
  ['text', 'image'].forEach(mode => $('#search-tab-' + mode).addEventListener('click', event => changeSearchMode(mode, Boolean(event.currentTarget.dataset.boardSource))));
  ['photo', 'magazine'].forEach(media => $('#search-group-' + media).addEventListener('click', () => changeSearchMedia(media)));
  $('#search-tabs').addEventListener('keydown', event => { if (event.target.closest('.board-tabs-host') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); changeSearchMode(event.key === 'Home' ? 'text' : event.key === 'End' ? 'image' : searchMode === 'text' ? 'image' : 'text'); });
  $('#series-filter').addEventListener('change', event => { catalogSearch.flush(); state.series = event.target.value; renderLibrary(); syncViewRoute(true); });
  $('#sort').addEventListener('change', event => { catalogSearch.flush(); state.sort = End.normalizeSort(event.target.value); if (state.view === 'library') saveLibrarySort(state.libraryId, state.sort); renderLibrary(); syncViewRoute(true); });
  Object.keys(defaultPrefs).forEach(key => $('#pref-' + key).addEventListener('change', event => savePref(key, event.target.value)));
  const detailDialog = $('#book-detail');
  let detailBackdropPressed = false;
  function isDetailBackdrop(event) {
    if (event.target !== detailDialog) return false;
    const { left, right, top, bottom } = detailDialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  detailDialog.addEventListener('pointerdown', event => {
    if (event.isPrimary) detailBackdropPressed = event.button === 0 && isDetailBackdrop(event);
  });
  detailDialog.addEventListener('click', event => {
    const close = detailBackdropPressed && event.detail > 0 && isDetailBackdrop(event);
    detailBackdropPressed = false;
    if (close) detailDialog.close();
  });
  $('#detail-close').addEventListener('click', () => { state.detailBook = null; detailDialog.close(); });
  detailDialog.addEventListener('close', () => {
    detailBackdropPressed = false;
    if (detailDialog.open) return;
    state.detailBook = null;
    if (routing.current.view === 'book') returnFromOverlay();
  });
  const releaseDatePicker = window.GravelleReleaseDatePicker?.enhance($('#metadata-release'));
  $('#metadata-close').addEventListener('click', () => $('#metadata-dialog').close());
  $('#metadata-dialog').addEventListener('close', () => { metadataFormGeneration += 1; metadataModelPicker.clear(); clearMetadataCoverUpload(); state.editingBook = null; });
  $('#metadata-show-new-model').addEventListener('click', () => {
    if (!requireAccess('manage_models')) return;
    const row = $('#metadata-new-model-row'); row.hidden = !row.hidden;
    $('#metadata-show-new-model').setAttribute('aria-expanded', String(!row.hidden));
    if (!row.hidden) { if (!$('#metadata-new-model').value) $('#metadata-new-model').value = metadataModelPicker.query(); $('#metadata-new-model').focus(); }
  });
  $('#metadata-new-model').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); $('#metadata-add-model').click(); } });
  $('#metadata-mode').addEventListener('change', updateMetadataReadingDirection);
  $('#metadata-direction').addEventListener('change', () => { if (!$('#metadata-direction').disabled) metadataDirectionValue = $('#metadata-direction').value; });
  $('#metadata-cover-source').addEventListener('change', updateCoverPreview);
  metadataCover.addEventListener('input', updateCoverPreview);
  const coverInput = $('#metadata-cover-upload');
  const coverTrigger = boardControls?.mountFileUpload?.(coverInput, { label: '选择封面', onSelect: readMetadataCover });
  coverInput.addEventListener('change', () => {
    const file = coverInput.files[0];
    coverInput.value = '';
    if (file) readMetadataCover(file);
  });
  $('#metadata-add-model').addEventListener('click', async () => {
    if (!requireAccess('manage_models')) return;
    const name = $('#metadata-new-model').value.trim(); if (!name) { $('#metadata-new-model').focus(); return; }
    const generation = metadataFormGeneration;
    const button = $('#metadata-add-model'); button.disabled = true; $('#metadata-error').hidden = true;
    try {
      const result = await post('/api/models', { name });
      const existing = state.models.find(model => model.id === result.model.id); if (existing) Object.assign(existing, result.model); else state.models.push(result.model);
      state.models.sort((a, b) => collator.compare(a.name, b.name)); updateCounts();
      if (generation === metadataFormGeneration) {
        state.selectedModels.add(String(result.model.id)); $('#metadata-new-model').value = '';
        $('#metadata-new-model-row').hidden = true; $('#metadata-show-new-model').setAttribute('aria-expanded', 'false'); renderMetadataModels();
      }
    } catch (error) { if (generation === metadataFormGeneration) { $('#metadata-error').textContent = error.message; $('#metadata-error').hidden = false; } }
    finally { button.disabled = false; }
  });
  $('#metadata-form').addEventListener('submit', async event => {
    event.preventDefault(); if (!requireAccess('edit_metadata')) return; const book = state.editingBook; if (!book) return;
    const generation = metadataFormGeneration;
    const button = $('#metadata-save'); button.disabled = true; $('#metadata-error').hidden = true;
    try {
      const payload = { reading_mode: $('#metadata-mode').value || null, reading_direction: metadataDirectionValue || null, cover_source: $('#metadata-cover-source').value };
      if (payload.cover_source === 'page') payload.cover_page = Number(metadataCover.value) - 1;
      else if (metadataCoverUpload?.pending) throw new Error('正在读取封面图片，请稍后保存。');
      else if (metadataCoverUpload?.data) payload.cover_upload = { data: metadataCoverUpload.data };
      else if (book.cover_source !== 'upload') { (coverTrigger || coverInput).focus(); throw new Error('请选择要上传的封面图片。'); }
      // Only changed fields become manual overrides; cover/title edits retain automatic import values.
      const title = $('#metadata-name').value.trim();
      if (title !== book.title) payload.title = title || null;
      const releaseDate = $('#metadata-release').value;
      if (releaseDate !== (book.release_date || '')) payload.release_date = releaseDate;
      if (isMagazine(book)) {
        const value = $('#metadata-magazine-info').value;
        if (value !== (book.magazine_info || '')) payload.magazine_info = value;
      } else {
        const previousModels = new Set((book.models || []).map(model => String(model.id)));
        if (previousModels.size !== state.selectedModels.size || [...state.selectedModels].some(id => !previousModels.has(String(id)))) payload.model_ids = [...state.selectedModels];
      }
      const result = await post(bookUrl(book.id) + '/metadata', payload);
      Object.assign(book, result.book); const cached = state.books.find(item => item.id === book.id); if (cached) Object.assign(cached, result.book);
      if (state.detailBook?.id === book.id) { state.detailBook = result.book; renderDetail(result.book); }
      if (generation === metadataFormGeneration) $('#metadata-dialog').close();
      await refreshLibrary(); toast('作品资料已保存');
    } catch (error) { if (generation === metadataFormGeneration) { $('#metadata-error').textContent = error.message; $('#metadata-error').hidden = false; } }
    finally { if (generation === metadataFormGeneration) button.disabled = Boolean(metadataCoverUpload?.pending); }
  });
  $('#create-model').addEventListener('click', () => showModelForm());
  $('#model-close').addEventListener('click', () => { if (!modelMutationBusy) $('#model-dialog').close(); });
  $('#model-dialog').addEventListener('cancel', event => { if (modelMutationBusy) event.preventDefault(); });
  $('#model-remove').addEventListener('click', async () => {
    if (!requireAccess('manage_models')) return;
    if (modelMutationBusy || !state.editingModel) return;
    const id = state.editingModel;
    const model = state.models.find(item => String(item.id) === String(id));
    const edit = avatarEdits.model;
    if (!model || !await confirmRemoval('models', 1, model.name) || avatarEdits.model !== edit) return;
    setModelMutationBusy(true); $('#model-error').hidden = true;
    try {
      await post('/api/models/' + encodeURIComponent(id) + '/remove', {});
      if (avatarEdits.model === edit) $('#model-dialog').close();
      state.models = state.models.filter(item => String(item.id) !== String(id));
      state.selectedModels.delete(String(id));
      if (String(state.modelId) === String(id)) { state.modelId = ''; if (state.view === 'model') navigate('models'); }
      await refreshLibrary(); toast('模特已删除，作品和源文件保留。');
    } catch (error) {
      if (avatarEdits.model === edit) { $('#model-error').textContent = error.message; $('#model-error').hidden = false; }
      else if (error.status !== 401) toast(error.message);
    } finally {
      setModelMutationBusy(false);
    }
  });
  $('#model-form').addEventListener('submit', async event => {
    event.preventDefault(); if (!requireAccess('manage_models') || modelMutationBusy) return; setModelMutationBusy(true); $('#model-error').hidden = true;
    const edit = avatarEdits.model;
    try { await post('/api/models' + (state.editingModel ? '/' + encodeURIComponent(state.editingModel) : ''), { name: $('#model-name').value.trim(), ...avatarPayload('model') }); if (avatarEdits.model === edit) $('#model-dialog').close(); await refreshLibrary(); toast('模特资料已保存。'); }
    catch (error) { if (avatarEdits.model === edit) { $('#model-error').textContent = error.message; $('#model-error').hidden = false; } }
    finally { setModelMutationBusy(false); }
  });
  $('#reader-bookmark').addEventListener('click', showBookmarkForm);
  $('#bookmark-close').addEventListener('click', () => $('#bookmark-dialog').close());
  $('#bookmark-form').addEventListener('submit', async event => {
    event.preventDefault(); const target = state.bookmarkTarget; if (!target) return;
    const button = $('#bookmark-save'); button.disabled = true; $('#bookmark-error').hidden = true;
    try {
      const result = await post(bookUrl(target.bookId) + '/bookmarks', { page: target.page, note: $('#bookmark-note').value.trim(), ...(target.position !== undefined ? { position: target.position } : {}) });
      const book = reader.book?.id === target.bookId ? reader.book : state.books.find(item => item.id === target.bookId);
      state.bookmarks = [{ ...result.bookmark, book }, ...state.bookmarks.filter(item => item.id !== result.bookmark.id)];
      if (reader.book?.id === target.bookId) reader.book.bookmarks = [result.bookmark, ...(reader.book.bookmarks || []).filter(item => item.id !== result.bookmark.id)];
      $('#bookmark-dialog').close(); updateCounts(); toast('书签已保存');
    } catch (error) { $('#bookmark-error').textContent = error.message; $('#bookmark-error').hidden = false; }
    finally { button.disabled = false; }
  });

  const readerFullscreen = Model.createFullscreen(document, $('#reader-fullscreen'), mode => {
    if (reader.open) setReaderChrome(mode !== 'immersive');
  });
  $('#reader-close').addEventListener('click', () => closeReader());
  $('#reader').addEventListener('cancel', event => {
    event.preventDefault();
    if (reader.choice?.active) closeReaderChoice(true);
    else if (!$('#reader-menu').hidden) setReaderSpreadOptions(false, true);
    else if (reader.endOverlay) hideReaderEnd();
    else if (readerFullscreen.active()) readerFullscreen.toggle();
    else closeReader();
  });
  $('#reader-mode').addEventListener('change', event => changeReaderSetting('mode', event.target.value));
  $('#reader-direction').addEventListener('change', event => changeReaderSetting('direction', event.target.value));
  $('#reader-fit').addEventListener('change', event => {
    savePref('fit', event.target.value);
    applyReaderPrefs();
    refreshPdfResolution();
    if (state.prefs.mode === 'webtoon' && reader.book) {
      reader.restoring = reader.index;
      reader.rows[reader.index]?.element.scrollIntoView({ block: 'start', behavior: 'instant' });
      reader.restoring = null;
      scheduleVisibleScroll();
    }
  });
  $('#reader-theme').addEventListener('click', () => { savePref('theme', state.prefs.theme === 'dark' ? 'light' : 'dark'); applyReaderPrefs(); });
  $('#reader-chapters').addEventListener('click', () => toggleChapters());
  $('#chapter-drawer-close').addEventListener('click', () => toggleChapters(false));
  $('#chapter-hover-edge').addEventListener('mouseenter', () => { if (!isImageVolume() && matchMedia('(hover:hover) and (min-width: 900px)').matches) toggleChapters(true); });
  $('#reader-fullscreen').addEventListener('click', readerFullscreen.toggle);
  $('#reader-help').addEventListener('click', toggleHelp);
  $('#reader-help-close').addEventListener('click', toggleHelp);
  $('#reader-menu-toggle').addEventListener('click', () => {
    const open = $('#reader-menu').hidden;
    if (open) {
      closeReaderChoice();
      $('#reader-help-panel').hidden = true;
    }
    setReaderSpreadOptions(open);
  });
  $('#reader').addEventListener('pointerdown', event => {
    if (!$('#reader-menu').hidden && !event.target.closest('#reader-menu, #reader-menu-toggle')) setReaderSpreadOptions(false);
  }, true);
  $('#cover-alone').addEventListener('change', event => changeSpreadSetting('cover_alone', event.target.checked));
  $('#spread-offset').addEventListener('change', event => changeSpreadSetting('spread_offset', event.target.checked));
  let resizeTimer;
  new ResizeObserver(fitLibraryNavigation).observe($('#side-nav'), { box: 'border-box' });
  new ResizeObserver(() => {
    if (!reader.open || !reader.book) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!reader.open || !reader.book) return;
      applyReaderPrefs();
      if (state.prefs.mode === 'double' && readerMode() !== reader.effective) setReaderMode();
      else refreshPdfResolution();
    }, 120);
  }).observe($('#reader-viewport'));
  $('#previous-page').addEventListener('click', () => movePage(-1));
  $('#next-page').addEventListener('click', () => movePage(1));
  $('#tap-left').addEventListener('click', () => { if (Date.now() >= reader.suppressClickUntil) { physicalPage(-1); if (!reader.endOverlay) $('#reader-viewport').focus({ preventScroll: true }); } });
  $('#tap-right').addEventListener('click', () => { if (Date.now() >= reader.suppressClickUntil) { physicalPage(1); if (!reader.endOverlay) $('#reader-viewport').focus({ preventScroll: true }); } });
  $('#page-slider').addEventListener('input', event => setReaderPage(event.target.value));
  $('#page-input').addEventListener('change', event => setReaderPage(Number(event.target.value) - 1));
  $('#page-input').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); setReaderPage(Number(event.target.value) - 1); event.target.blur(); } });
  $('#reader-viewport').addEventListener('scroll', scheduleVisibleScroll, { passive: true });
  $('#reader-viewport').addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey) return;
    const now = Date.now(); const idle = now - reader.lastWheelAt;
    reader.lastWheelAt = now;
    if (verticalPaging()) {
      const viewport = $('#reader-viewport');
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
      const scrolling = Model.canScrollPage(delta, viewport);
      const turn = reader.wheelPager.next(delta, now, { scrolling, blocked: pagingBlocked() || Math.abs(event.deltaX) > Math.abs(event.deltaY) });
      if (!scrolling) event.preventDefault();
      if (turn) movePage(turn);
    } else if (state.prefs.mode === 'webtoon' && event.deltaY > 0 && canFinishReader()) {
      syncReaderEndBoundary();
      // A fresh wheel gesture after reaching the bottom opens the panel;
      // momentum from the scroll that arrived there cannot open it accidentally.
      if (idle > 180 && now - reader.endBoundaryAt >= 250) { event.preventDefault(); showReaderEnd(); }
    }
    reader.restoring = null;
  }, { passive: false });
  $('#reader-viewport').addEventListener('click', event => {
    if (Date.now() < reader.suppressClickUntil || event.target.closest('button,input,select,a')) return;
    const rect = $('#reader-viewport').getBoundingClientRect();
    const position = verticalPaging() ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width;
    if (verticalPaging() && (position < .25 || position > .75)) {
      if (!pagingBlocked()) movePage(position < .25 ? -1 : 1);
      return;
    }
    if (position >= .25 && position <= .75) setReaderChrome($('#reader').dataset.controls !== 'visible');
  });
  for (const bar of readerBars) {
    bar.addEventListener('pointerdown', scheduleReaderChrome);
    bar.addEventListener('focusout', scheduleReaderChrome);
  }
  $('#reader').addEventListener('keydown', event => {
    if (!reader.endOverlay && event.key === 'Tab' && $('#reader').dataset.controls !== 'visible') setReaderChrome(true);
  });
  const mousePager = Model.bindMousePager($('#reader-viewport'), $('#page-image-wrap'), () => {
    if (!reader.open || !reader.book || reader.endOverlay || state.prefs.mode === 'webtoon' || verticalPaging() || (window.visualViewport?.scale || 1) > 1.01 ||
        reader.choice?.active || !$('#reader-help-panel').hidden || !$('#reader-menu').hidden || !$('#chapter-drawer').hidden) return null;
    return { revision: reader.epoch, direction: readerDirection(), blocked: pagingBlocked() };
  }, movePage, previewReaderNeighbor);
  let touchStart = null;
  $('#reader').addEventListener('touchstart', event => {
    if (event.touches.length > 1) { touchStart = null; mousePager.reset(); reader.suppressClickUntil = Date.now() + 500; }
  }, { passive: true, capture: true });
  $('#reader-viewport').addEventListener('touchstart', event => {
    if (state.prefs.mode !== 'webtoon' && !verticalPaging()) { touchStart = null; return; }
    const atBottom = state.prefs.mode === 'webtoon' && canFinishReader();
    reader.restoring = null;
    if (event.touches.length !== 1) { touchStart = null; reader.suppressClickUntil = Date.now() + 500; return; }
    const viewport = $('#reader-viewport');
    touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY, mode: state.prefs.mode, direction: readerDirection(), page: reader.index, token: reader.token, scrollTop: viewport.scrollTop, canUp: Model.canScrollPage(-1, viewport), canDown: Model.canScrollPage(1, viewport), atBottom };
  }, { passive: true });
  $('#reader-viewport').addEventListener('touchmove', event => {
    if (event.touches.length !== 1 || (window.visualViewport?.scale || 1) > 1.01) { touchStart = null; reader.suppressClickUntil = Date.now() + 500; }
  }, { passive: true });
  $('#reader-viewport').addEventListener('touchend', event => {
    if (!touchStart || event.changedTouches.length !== 1 || event.touches.length) return;
    const dx = event.changedTouches[0].clientX - touchStart.x;
    const dy = event.changedTouches[0].clientY - touchStart.y;
    const origin = touchStart;
    touchStart = null;
    const changed = origin.mode !== state.prefs.mode || origin.direction !== readerDirection() || origin.page !== reader.index || origin.token !== reader.token || (window.visualViewport?.scale || 1) > 1.01;
    if (changed || Math.max(Math.abs(dx), Math.abs(dy)) > 10) reader.suppressClickUntil = Date.now() + 500;
    if (changed) return;
    if (origin.mode === 'webtoon') {
      if (origin.atBottom && dy < -55 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        reader.suppressClickUntil = Date.now() + 500; showReaderEnd();
      }
      return;
    }
    const vertical = verticalPaging();
    const scrolled = Math.abs($('#reader-viewport').scrollTop - origin.scrollTop) > 2;
    const scrolling = vertical && (dy < 0 ? origin.canDown : origin.canUp);
    const delta = Model.swipePageDelta({ dx, dy, vertical, direction: readerDirection(), blocked: pagingBlocked() || scrolled || scrolling });
    if (delta) {
      reader.suppressClickUntil = Date.now() + 500;
      movePage(delta);
    }
  }, { passive: true });
  $('#reader-viewport').addEventListener('touchcancel', () => { touchStart = null; mousePager.reset(); }, { passive: true });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const editable = /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName);
    if (reader.open) {
      if (editable || reader.choice?.active || event.target.closest('.board-form-select-popover') || !reader.book || reader.endOverlay) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); if (!isImageVolume()) moveChapter(readerDirection() === 'rtl' ? 1 : -1); else if (!verticalPaging()) physicalPage(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); if (!isImageVolume()) moveChapter(readerDirection() === 'rtl' ? -1 : 1); else if (!verticalPaging()) physicalPage(1); }
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); const delta = event.key === 'ArrowDown' ? 1 : -1; if (state.prefs.mode === 'webtoon') scrollReader(delta, !event.repeat); else if (verticalPaging()) verticalKeyPage(delta, event); else movePage(delta); }
      else if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); readerFullscreen.toggle(); }
      else if (event.key === 'Backspace') { event.preventDefault(); closeReader(); }
      else if (event.key === '?') { event.preventDefault(); toggleHelp(); }
      else if (event.key.toLowerCase() === 'm') { event.preventDefault(); setReaderChrome($('#reader').dataset.controls !== 'visible'); }
      else if (event.key === ' ' || event.key === 'PageDown') { event.preventDefault(); const delta = event.shiftKey ? -1 : 1; if (state.prefs.mode === 'webtoon') scrollReader(delta, !event.repeat); else if (verticalPaging()) verticalKeyPage(delta, event); else movePage(delta); }
      else if (event.key === 'PageUp') { event.preventDefault(); if (state.prefs.mode === 'webtoon') scrollReader(-1); else if (verticalPaging()) verticalKeyPage(-1, event); else movePage(-1); }
      else if (event.key === 'Home') { event.preventDefault(); setReaderPage(0); }
      else if (event.key === 'End') { event.preventDefault(); setReaderPage(reader.book.page_count - 1); }
    } else if (event.key === '/' && !editable && !$('dialog[open]') && $('#login-screen').hidden) {
      event.preventDefault();
      if (['libraries', 'magazines'].includes(state.view)) $('#library-name-search').focus();
      else navigate('search');
    }
  });

  function refreshOnReturn() {
    if (document.visibilityState === 'visible' && state.session?.authenticated) {
      startScanEvents();
      if (!reader.open) {
        const writes = [...reader.saveChains.values()];
        Promise.allSettled(writes).then(() => { if (!reader.open) refreshLibrary(); });
      }
      else if (reader.loadedPage !== null) {
        // A tab hidden while an image was loading gets recorded when it is visible again.
        if (state.prefs.mode === 'webtoon') scheduleVisibleScroll();
        else markVisiblePage(reader.loadedPage);
      }
    }
  }
  window.addEventListener('focus', refreshOnReturn);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { stopScanEvents(); flushProgress(true); }
    else refreshOnReturn();
  });
  window.addEventListener('scroll', () => { clearTimeout(listPositionTimer); listPositionTimer = setTimeout(saveListPosition, 150); }, { passive: true });
  window.addEventListener('scroll', scheduleCatalogWindow, { passive: true });
  $('#book-grid').addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !catalogFlow.layout || Performance.get().bookPageSize !== 0) return;
    const card = document.activeElement?.closest?.('.book-card'); if (!card?.catalogBook) return;
    const controls = $$('button,input', card).filter(element => !element.disabled && !element.hidden);
    const boundary = event.shiftKey ? controls[0] : controls.at(-1); if (document.activeElement !== boundary) return;
    const next = catalogFlow.indices.get(String(card.catalogBook.id)) + (event.shiftKey ? -1 : 1);
    if (next < 0 || next >= catalogFlow.books.length) return;
    if (next >= catalogPaging.revealed) loadMoreCatalogBooks();
    event.preventDefault(); renderCatalogWindow({ focusIndex: next });
    const target = $$('.book-card', $('#book-grid')).find(element => String(element.catalogBook.id) === String(catalogFlow.books[next].id));
    const choices = target ? $$('button,input', target).filter(element => !element.disabled && !element.hidden) : [];
    (event.shiftKey ? choices.at(-1) : choices[0])?.focus();
  });
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(type => window.addEventListener(type, () => { if (!reader.open) cancelListRestoration(); }, { passive: true, capture: true }));
  window.addEventListener('pagehide', () => { stopScanEvents(); saveListPosition(); flushProgress(true); });
  window.addEventListener('pageshow', event => { if (event.persisted) refreshOnReturn(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveListPosition(); });
  window.addEventListener('hashchange', restoreLocation);

  let performanceResizeTimer;
  window.addEventListener('resize', () => {
    if (!catalogFlow.resizing && !reader.open && catalogFlow.layout) { catalogFlow.resizeAnchor = catalogFlow.anchor || currentCatalogAnchor(); catalogFlow.resizing = true; }
    clearTimeout(performanceResizeTimer);
    performanceResizeTimer = setTimeout(() => {
      if (!state.session?.authenticated) return;
      if (!reader.open && !Performance.get().bookPageSize) updateCatalogFlowLayout();
      if (reader.open && !Performance.get().chapterPageSize) renderChapters();
    }, 180);
  });
  window.addEventListener('gravelle-performance-change', () => {
    catalogPaging.signature = ''; chapterPaging.signature = '';
    if (state.session?.authenticated && state.view !== 'settings') renderLibrary();
    if (reader.open && reader.book) {
      renderChapters();
      if (state.prefs.mode === 'webtoon') loadScrollBuffer(reader.index);
      else preloadNeighbors();
    } else configureReaderCache([]);
  });

  setupFormSelects();
  if (boardControls) {
    for (const input of $$('#search, #library-name-search, #batch-model-search')) boardControls.mountSearch(input);
    boardControls.mountTabs($('#search-tabs'), { showIndicator: false });
    boardControls.mountToggle($('#batch-model-clear'));
    for (const input of $$('#library-apply-reading, #library-hide-date, #library-cloud-precache, #cover-alone, #spread-offset')) boardControls.mountSwitch(input);
  }
  (async function init() {
    try {
      state.session = await api('/api/session');
      if (!state.session.authenticated) { showLogin(); return; }
      showLibrary();
      await refreshLibrary();
      await restoreLocation();
    } catch (error) {
      if (error.status === 401) return;
      state.loading = false;
      state.libraryError = error.message;
      showLogin();
      $('#login-error').textContent = error.message;
      $('#login-error').hidden = false;
    }
  })();
})();
