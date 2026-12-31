/**
 * Admin Panel JavaScript
 *
 * Handles all admin interface interactions.
 */

// Every write of the admin carries the CSRF token that the server put in a
// cookie (middleware/admin-auth.js): another site cannot read it, so it cannot
// forge these requests.
(function sendCsrfTokenWithWrites() {
  const nativeFetch = window.fetch.bind(window);
  const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
  const csrfToken = () => {
    const match = document.cookie.match(/(?:^|;\s*)csrfToken=([a-f0-9]{64})(?:;|$)/);
    return match ? match[1] : '';
  };
  window.fetch = (input, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const url = typeof input === 'string' ? input : String(input && input.url || '');
    const sameSite = url.startsWith('/') && !url.startsWith('//');
    if (SAFE_METHODS.includes(method) || !sameSite) return nativeFetch(input, init);
    const headers = new Headers(init.headers || {});
    headers.set('X-CSRF-Token', csrfToken());
    return nativeFetch(input, { ...init, headers });
  };
})();

const admin = {
  token: '',
  currentSection: 'dashboard',
  currentGame: null,
  games: [],
  gamesPage: 1,
  gamesLimit: 20,
  currentResourcesFilter: null,
  dragState: null,
  resourceModalState: null,
  resourceModalTranslations: {},
  // Game form: categories and history, edited in the site's languages
  gameCategories: [],
  gameCategorySettings: [],
  categoriesDirty: false,
  categoriesLang: 'fr',
  history: null,
  historyExists: false,
  historyDirty: false,
  historyLang: 'fr',
  dashboardStats: null,
  syncLogJob: null,
  syncJobsTimer: null,
  players: [],
  playersPage: 1,
  // Race-linking state
  rlTournamentsPage: 1,
  rlCurrentTournament: null,
  rlMatches: [],
  rlRaces: [],
  rlPhases: [],
  rlStats: null,
  rlPhaseFilter: '',
  rlLinkFilter: '',
  rlCurrentMatchId: null,
  rlAutoLinkData: null,
  
  // ==================== INITIALIZATION ====================
  
  init() {
    // Restore the admin UI from the server-side cookie session if present.
    this.checkSession();
    
    this.fillLanguageSelects();

    // Setup event listeners
    this.setupEventListeners();
    this.setupDelegatedActions();
    this.setupTooltips();
  },

  /**
   * One tooltip for every element with data-tooltip, shown at once on hover or
   * focus (the browser's title waits a second), fixed to the viewport so a
   * scrolling table does not cut it.
   */
  setupTooltips() {
    const tip = document.createElement('div');
    tip.className = 'admin-tooltip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let current = null;

    const show = (el) => {
      const text = el.getAttribute('data-tooltip');
      if (!text) return;
      current = el;
      tip.textContent = text;
      tip.classList.add('visible');
      const rect = el.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
      const above = rect.top - height - 8;
      tip.style.left = `${left}px`;
      tip.style.top = `${above >= 8 ? above : rect.bottom + 8}px`;
    };
    const hide = () => {
      current = null;
      tip.classList.remove('visible');
    };

    document.addEventListener('mouseover', (event) => {
      const el = event.target.closest?.('[data-tooltip]');
      if (el && el !== current) show(el);
      else if (!el && current) hide();
    });
    document.addEventListener('focusin', (event) => {
      const el = event.target.closest?.('[data-tooltip]');
      if (el) show(el);
    });
    document.addEventListener('focusout', hide);
    document.addEventListener('click', hide, true);
    window.addEventListener('scroll', hide, true);
  },

  /**
   * Serialize handler arguments for a data-args attribute (JSON, HTML-escaped).
   * Values never go through JavaScript source code, so a tournament or player
   * name cannot break out of the handler, whatever characters it contains.
   */
  attrArgs(args) {
    return this.escapeHtml(JSON.stringify(args));
  },

  /**
   * Event delegation replacing inline handlers (blocked by the CSP).
   * Markup declares data-click / data-change / data-input / data-submit with
   * the admin method name, optional data-args (JSON array, where "$value" and
   * "$checked" stand for the element's value / checked state), optional
   * data-stop (stop propagation) and data-debounce (milliseconds).
   */
  setupDelegatedActions() {
    const debounced = new WeakMap();
    const resolveArgs = (el) => {
      const raw = el.getAttribute('data-args');
      if (!raw) return [];
      let args;
      try {
        args = JSON.parse(raw);
      } catch (e) {
        console.error('Invalid data-args', raw);
        return null;
      }
      if (!Array.isArray(args)) return null;
      return args.map(arg => {
        if (arg === '$value') return el.value;
        if (arg === '$checked') return el.checked;
        return arg;
      });
    };

    ['click', 'change', 'input', 'submit'].forEach(type => {
      document.addEventListener(type, (event) => {
        const target = event.target;
        if (!target || !target.closest) return;
        const el = target.closest(`[data-${type}]`);
        if (!el) return;

        if (type === 'submit') event.preventDefault();
        if (el.hasAttribute('data-stop')) event.stopPropagation();

        const method = el.getAttribute(`data-${type}`);
        if (!method || !Object.prototype.hasOwnProperty.call(this, method) || typeof this[method] !== 'function') {
          console.error('Unknown admin action', method);
          return;
        }
        const args = resolveArgs(el);
        if (!args) return;

        const delay = parseInt(el.getAttribute('data-debounce'), 10);
        if (Number.isFinite(delay) && delay > 0) {
          if (!debounced.has(el)) {
            debounced.set(el, this.debounce((callArgs) => this[method](...callArgs), delay));
          }
          debounced.get(el)(args);
          return;
        }

        this[method](...args);
      });
    });
  },
  
  setupEventListeners() {
    // Login form
    document.getElementById('login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.login();
    });
    
    // Logout button
    document.getElementById('logout-btn').addEventListener('click', () => {
      this.logout();
    });
    
    // Navigation
    document.querySelectorAll('.nav-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const section = item.dataset.section;
        this.navigateTo(section);
      });
    });
    
    // Games search
    document.getElementById('games-search').addEventListener('input', 
      this.debounce(() => this.loadGames(1), 300)
    );
    
    document.getElementById('games-filter-enabled').addEventListener('change', 
      () => this.loadGames(1)
    );
    
    // Games per page
    document.getElementById('games-limit').addEventListener('change', (e) => {
      this.gamesLimit = e.target.value === 'all' ? 'all' : parseInt(e.target.value);
      this.loadGames(1);
    });
    
    // Resources game select
    document.getElementById('resources-game-select').addEventListener('change', (e) => {
      if (e.target.value) {
        this.loadGameResources(e.target.value);
      } else {
        document.getElementById('resources-editor').style.display = 'none';
        document.getElementById('resources-placeholder').style.display = 'block';
      }
    });
    
    // Game form tabs
    document.querySelectorAll('.form-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        this.switchFormTab(tab.dataset.tab);
      });
    });
    
    // Game form submit
    document.getElementById('game-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveGame();
    });

    // Race-linking tournament search
    document.getElementById('rl-tournament-search').addEventListener('input',
      this.debounce(() => this.rlLoadTournaments(1), 400)
    );

    // Tournament management search
    document.getElementById('tm-search').addEventListener('input',
      this.debounce(() => this.tmLoadTournaments(1), 400)
    );
  },
  
  // ==================== AUTH ====================
  
  async login() {
    const tokenInput = document.getElementById('admin-token');
    const errorEl = document.getElementById('login-error');
    const submitBtn = document.querySelector('#login-form button[type="submit"]');
    
    submitBtn.querySelector('.btn-text').style.display = 'none';
    submitBtn.querySelector('.btn-loading').style.display = 'inline';
    submitBtn.disabled = true;
    errorEl.style.display = 'none';
    
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ token: tokenInput.value })
      });
      
      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'Login failed');
      }
      
      this.showApp();
      this.initSections();
      
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.style.display = 'block';
    } finally {
      submitBtn.querySelector('.btn-text').style.display = 'inline';
      submitBtn.querySelector('.btn-loading').style.display = 'none';
      submitBtn.disabled = false;
      tokenInput.value = '';
    }
  },
  
  async checkSession() {
    try {
      const response = await fetch('/api/admin/session', { credentials: 'same-origin' });
      
      if (response.ok) {
        this.showApp();
        this.initSections();
      } else {
        this.logout(false);
      }
    } catch (error) {
      this.logout(false);
    }
  },
  
  async logout(callApi = true) {
    if (callApi) {
      try {
        await fetch('/api/admin/logout', {
          method: 'POST',
          credentials: 'same-origin'
        });
      } catch (e) {
        // Ignore
      }
    }
    
    this.token = '';
    
    document.getElementById('admin-app').style.display = 'none';
    document.getElementById('login-modal').style.display = 'flex';
  },
  
  showApp() {
    document.getElementById('login-modal').style.display = 'none';
    document.getElementById('admin-app').style.display = 'flex';
  },
  
  // ==================== NAVIGATION ====================
  
  // A reload keeps the section open
  isPhone() {
    return window.matchMedia('(max-width: 768px)').matches;
  },

  // Phones have no sidebar: they open on a menu of tiles, one per sidebar entry
  setupPhoneHome() {
    const grid = document.getElementById('home-grid');
    grid.innerHTML = '';
    document.querySelectorAll('.sidebar-nav .nav-item').forEach(item => {
      const tile = item.cloneNode(true);
      tile.className = 'home-tile';
      tile.type = 'button';
      tile.addEventListener('click', () => {
        this.sections.open(item.dataset.section);
        history.replaceState({ ...history.state, fromHome: true }, '');
        window.scrollTo(0, 0);
      });
      grid.appendChild(tile);
    });
    document.getElementById('mobile-home-btn').addEventListener('click', () => {
      // Back to the menu the tab was opened from, otherwise open it
      if (history.state && history.state.fromHome) history.back();
      else this.sections.open('home');
    });
    window.matchMedia('(max-width: 768px)').addEventListener('change', () => {
      if (this.currentSection === 'home' && !this.isPhone()) this.showSection('dashboard');
    });
  },

  // On phones, table rows turn into cards: each cell carries its column title.
  // Small tables of figures (table-plain) stay tables, more readable in a column.
  labelTableCells() {
    document.querySelectorAll('table.table:not(.table-plain)').forEach(table => {
      const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
      if (!headers.length) return;
      table.classList.add('table-cards');
      table.querySelectorAll('tbody tr').forEach(row => {
        let col = 0;
        for (const cell of row.cells) {
          const label = headers[col];
          if (label && cell.colSpan === 1) {
            cell.dataset.label = label;
            // A title on two lines needs a taller cell, or it runs into the next one
            cell.classList.toggle('td-label-long', label.length > 14);
          }
          col += cell.colSpan;
        }
      });
    });
  },

  watchTables() {
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        this.labelTableCells();
      });
    }).observe(document.getElementById('admin-app'), { childList: true, subtree: true });
    this.labelTableCells();
  },

  initSections() {
    if (!this.sections) {
      if (this.isPhone() && !(history.state && history.state.tab)) this.currentSection = 'home';
      this.sections = tabHistory({
        current: () => this.currentSection,
        show: (section) => this.showSection(section),
        isTab: (section) => !!document.getElementById(`section-${section}`)
      });
      this.setupPhoneHome();
      this.watchTables();
    }
    this.showSection(history.state.tab);
  },

  navigateTo(section) {
    if (this.sections) this.sections.select(section);
    else this.showSection(section);
  },

  showSection(section) {
    if (section === 'home' && !this.isPhone()) section = 'dashboard';
    this.currentSection = section;
    document.body.classList.toggle('on-home', section === 'home');
    const navLabel = document.querySelector(`.nav-item[data-section="${section}"] span:last-child`);
    document.getElementById('mobile-bar-title').textContent = navLabel ? navLabel.textContent : '';
    
    // Update nav
    document.querySelectorAll('.nav-item').forEach(item => {
      item.classList.toggle('active', item.dataset.section === section);
    });
    
    // Update sections
    document.querySelectorAll('.admin-section').forEach(sec => {
      sec.classList.toggle('active', sec.id === `section-${section}`);
    });
    
    // Load section data
    switch (section) {
      case 'dashboard':
        this.loadDashboard();
        break;
      case 'games':
        this.loadGames();
        break;
      case 'resources':
        this.loadGamesForSelect();
        break;
      case 'sync':
        this.loadSyncGames();
        this.loadSyncJobs();
        break;
      case 'players':
        this.loadPlayers();
        break;
      case 'race-linking':
        this.rlLoadTournaments();
        break;
      case 'multiworld':
        this.mwLoad();
        break;
      case 'tournaments-mgmt':
        this.tmLoadTournaments();
        break;
      case 'audience':
        this.loadAudience();
        break;
      case 'statistics':
        this.loadStatistics();
        break;
      case 'monitoring':
        this.loadMonitoring();
        break;
    }
  },
  
  // ==================== DASHBOARD ====================
  
  async loadDashboard() {
    try {
      const response = await fetch('/api/admin/stats', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load stats');
      
      const stats = await response.json();
      
      document.getElementById('stat-games').textContent = this.formatNumber(stats.games.enabled);
      document.getElementById('stat-races').textContent = this.formatNumber(stats.races);
      document.getElementById('stat-races-week').textContent = `+${this.formatNumber(stats.racesThisWeek || 0)} ces 7 jours`;
      document.getElementById('stat-tournaments').textContent = this.formatNumber(stats.tournaments);
      document.getElementById('stat-tournaments-ongoing').textContent = `${this.formatNumber(stats.tournamentsOngoing || 0)} en cours`;
      document.getElementById('stat-players').textContent = this.formatNumber(stats.players);
      
      // Store stats for filtering
      this.dashboardStats = stats;
      
      // Alerts
      const alertsEl = document.getElementById('dashboard-alerts');
      let alertsHtml = '';
      
      if (stats.failingJobs?.length) {
        alertsHtml += `
          <div class="alert alert-danger">
            <span class="alert-icon">🚨</span>
            <span class="alert-text">${stats.failingJobs.length} tâche(s) planifiée(s) à vérifier : ${stats.failingJobs.map(j => this.escapeHtml(j.label)).join(', ')}</span>
            <button class="btn btn-sm btn-outline" data-click="navigateTo" data-args="${admin.attrArgs(["sync"])}">Voir</button>
          </div>
        `;
      }
      
      if (stats.randoListToCheck?.length) {
        const names = stats.randoListToCheck.map(({ name, candidates }) =>
          this.escapeHtml(candidates?.length ? `${name} (${candidates.join(', ')} ?)` : name));
        alertsHtml += `
          <div class="alert alert-warning">
            <span class="alert-icon">🔎</span>
            <span class="alert-text">${names.length} jeu(x) de rando-list à vérifier : ${names.join(', ')}</span>
            <button class="btn btn-sm btn-outline" data-click="navigateTo" data-args="${admin.attrArgs(["sync"])}">Voir</button>
          </div>
        `;
      }
      
      if (stats.games.withoutHistory > 0) {
        alertsHtml += `
          <div class="alert alert-info">
            <span class="alert-icon">📜</span>
            <span class="alert-text">${this.formatNumber(stats.games.withoutHistory)} jeu(x) activé(s) sans histoire</span>
            <button class="btn btn-sm btn-outline" data-click="navigateToGamesWithFilter" data-args="${admin.attrArgs(["history"])}">Voir</button>
          </div>
        `;
      }
      
      if (stats.games.withoutCover > 0) {
        alertsHtml += `
          <div class="alert alert-info">
            <span class="alert-icon">🖼️</span>
            <span class="alert-text">${this.formatNumber(stats.games.withoutCover)} jeu(x) activé(s) sans jaquette</span>
            <button class="btn btn-sm btn-outline" data-click="navigateToGamesWithFilter" data-args="${admin.attrArgs(["cover"])}">Voir</button>
          </div>
        `;
      }
      
      if (stats.games.needingResources > 0) {
        alertsHtml += `
          <div class="alert alert-warning">
            <span class="alert-icon">⚠️</span>
            <span class="alert-text">${stats.games.needingResources} jeu(x) sans site officiel configuré</span>
            <button class="btn btn-sm btn-outline" data-click="navigateToResourcesWithFilter" data-args="${admin.attrArgs(["no-official-site"])}">Configurer</button>
          </div>
        `;
      }
      
      if (stats.games.needingOfficialSite > 0) {
        alertsHtml += `
          <div class="alert alert-info">
            <span class="alert-icon">ℹ️</span>
            <span class="alert-text">${stats.games.needingOfficialSite} jeu(x) avec plusieurs sites (site officiel à définir)</span>
            <button class="btn btn-sm btn-outline" data-click="navigateToResourcesWithFilter" data-args="${admin.attrArgs(["multiple-sites"])}">Voir</button>
          </div>
        `;
      }
      
      alertsEl.innerHTML = alertsHtml || `
        <div class="alert alert-success">
          <span class="alert-icon">✓</span>
          <span class="alert-text">Rien à signaler</span>
        </div>
      `;
      
      const origins = { 'rando-list': 'rando-list', archipelago: 'Archipelago', apworld: 'APWorld', manual: 'à la main', 'csv-import': 'CSV', seed: 'seed', randorandy: 'randorandy' };
      const recent = stats.games.recent || [];
      document.getElementById('dashboard-recent-games').innerHTML = recent.length ? `
        <table class="table table-compact">
          <tbody>
            ${recent.map(g => `
              <tr>
                <td>${this.escapeHtml(g.name)} <code class="text-muted">${this.escapeHtml(g.id)}</code></td>
                <td><span class="badge badge-muted">${this.escapeHtml(origins[g.origin] || g.origin)}</span></td>
                <td class="text-muted" data-tooltip="${this.escapeHtml(this.formatDateTime(g.createdAt))}">${this.formatRelativeTime(g.createdAt)}</td>
                <td class="table-actions">
                  <a class="icon-btn" href="/games/${encodeURIComponent(g.id)}" target="_blank" rel="noopener" data-tooltip="Page publique" aria-label="Page publique">🌐</a>
                  <button class="icon-btn" data-click="editGame" data-args="${admin.attrArgs([g.id])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      ` : '<p class="text-muted">Aucun nouveau jeu cette semaine.</p>';
      
    } catch (error) {
      console.error('Error loading dashboard:', error);
      this.showToast('Erreur lors du chargement', 'error');
    }
  },
  
  navigateToGamesWithFilter(missing) {
    document.getElementById('games-filter-missing').value = missing;
    document.getElementById('games-filter-enabled').value = 'true';
    this.gamesPage = 1;
    this.navigateTo('games');
  },
  
  // Navigate to resources with a specific filter
  navigateToResourcesWithFilter(filter) {
    this.currentResourcesFilter = filter;
    this.navigateTo('resources');
  },
  
  // ==================== GAMES ====================
  
  async loadGames(page) {
    if (page !== undefined) this.gamesPage = page;
    
    try {
      const search = document.getElementById('games-search').value;
      const enabled = document.getElementById('games-filter-enabled').value;
      const limit = this.gamesLimit === 'all' ? 5000 : this.gamesLimit;
      
      const params = new URLSearchParams({ page: this.gamesPage, limit });
      if (search) params.append('search', search);
      if (enabled) params.append('enabled', enabled);
      for (const [param, id] of [['missing', 'games-filter-missing'], ['source', 'games-filter-source'], ['sort', 'games-sort']]) {
        const value = document.getElementById(id).value;
        if (value) params.append(param, value);
      }
      
      const response = await fetch(`/api/admin/games?${params}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load games');
      
      const data = await response.json();
      this.games = data.games;
      
      this.renderGamesTable(data.games);
      this.renderPagination(data.pagination, 'games');
      
    } catch (error) {
      console.error('Error loading games:', error);
      this.showToast('Erreur lors du chargement des jeux', 'error');
    }
  },
  
  renderGamesTable(games) {
    const tbody = document.getElementById('games-table-body');
    
    if (games.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="text-center text-muted">Aucun jeu trouvé</td>
        </tr>
      `;
      return;
    }
    
    tbody.innerHTML = games.map(game => {
      const hasRacetime = game.integrations?.racetime?.enabled;
      const racetimeSlug = game.integrations?.racetime?.gameSlug || '-';
      const hasOfficialSite = game.resources?.officialSite?.url || game.resources?.sites?.length > 0;
      const sitesCount = game.resources?.sites?.length || 0;
      
      const label = game.randomizer?.displayName || game.randomizer?.shortName || game.name;
      const integrations = game.integrations || {};
      const badges = [
        game.hasHistory ? '<span class="badge badge-success" data-tooltip="Histoire">📜</span>' : '<span class="badge badge-muted" data-tooltip="Pas d\'histoire">📜</span>',
        hasOfficialSite ? `<span class="badge badge-success" data-tooltip="Sites">🌐 ${sitesCount}</span>` : '<span class="badge badge-warning" data-tooltip="Aucun site">🌐 0</span>',
        integrations.twitch?.categoryId ? '<span class="badge badge-success" data-tooltip="Catégorie Twitch">📺</span>' : '',
        integrations.archipelago?.enabled ? '<span class="badge badge-info" data-tooltip="Archipelago">AP</span>' : '',
        integrations.multiworld?.enabled ? '<span class="badge badge-info" data-tooltip="Multiworld">MW</span>' : '',
        integrations.apworld?.enabled ? '<span class="badge badge-info" data-tooltip="APWorld communautaire">APW</span>' : '',
        (game.categories || []).length ? `<span class="badge badge-muted" data-tooltip="Catégories">🏷️ ${game.categories.length}</span>` : ''
      ].filter(Boolean).join(' ');
      
      return `
        <tr>
          <td class="game-cover-cell">${game.hasCover
            ? `<img class="game-cover-thumb" src="/assets/covers/${encodeURIComponent(game.id)}.webp" alt="" loading="lazy">`
            : '<span class="game-cover-missing" data-tooltip="Pas de jaquette">?</span>'}</td>
          <td><code>${this.escapeHtml(game.id)}</code></td>
          <td>
            <strong>${this.escapeHtml(label)}</strong>
            ${label !== game.name ? `<div class="text-muted table-sub">${this.escapeHtml(game.name)}</div>` : ''}
          </td>
          <td>${this.escapeHtml(game.randomizer?.shortName || '-')}</td>
          <td>
            ${hasRacetime 
              ? `<span class="badge badge-success" data-tooltip="${this.escapeHtml(racetimeSlug)}">✓ ${this.escapeHtml(racetimeSlug)}</span>` 
              : '<span class="badge badge-muted">-</span>'}
          </td>
          <td><div class="game-badges">${badges}</div></td>
          <td>
            ${game.enabled !== false 
              ? '<span class="badge badge-success">Activé</span>' 
              : '<span class="badge badge-danger">Désactivé</span>'}
          </td>
          <td class="table-actions">
            <a class="icon-btn" href="/games/${encodeURIComponent(game.id)}" target="_blank" rel="noopener" data-tooltip="Page publique" aria-label="Page publique">🌐</a>
            <button class="icon-btn" data-click="editGame" data-args="${admin.attrArgs([String(game.id)])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
            <button class="icon-btn" data-click="viewGameResources" data-args="${admin.attrArgs([String(game.id)])}" data-tooltip="Ressources" aria-label="Ressources">📚</button>
            ${hasRacetime 
              ? `<button class="icon-btn" data-click="triggerFullResync" data-args="${admin.attrArgs([String(game.id), String(racetimeSlug)])}" data-tooltip="Resynchroniser toutes les courses racetime" aria-label="Resynchroniser toutes les courses racetime">🔄</button>` 
              : ''}
            <button class="icon-btn" data-click="showMergeGameModal" data-args="${admin.attrArgs([String(game.id)])}" data-tooltip="Fusionner un autre jeu dans celui-ci" aria-label="Fusionner un autre jeu dans celui-ci">🔀</button>
            <button class="icon-btn icon-btn-danger" data-click="deleteGame" data-args="${admin.attrArgs([String(game.id)])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
          </td>
        </tr>
      `;
    }).join('');
  },
  
  renderPagination(pagination, type) {
    const container = document.getElementById(`${type}-pagination`);
    
    if (pagination.pages <= 1 && this.gamesLimit !== 'all') {
      container.innerHTML = pagination.total > 0 ? `<div class="pagination-buttons"><span class="pagination-info">${pagination.total} résultat(s)</span></div>` : '';
      return;
    }
    
    let html = '<div class="pagination-buttons">';
    
    if (pagination.page > 1) {
      html += `<button class="btn btn-sm btn-outline" data-click="load${this.capitalize(type)}" data-args="${admin.attrArgs([pagination.page - 1])}">←</button>`;
    }
    
    html += `<span class="pagination-info">Page ${pagination.page} / ${pagination.pages} (${pagination.total} résultats)</span>`;
    
    if (pagination.page < pagination.pages) {
      html += `<button class="btn btn-sm btn-outline" data-click="load${this.capitalize(type)}" data-args="${admin.attrArgs([pagination.page + 1])}">→</button>`;
    }
    
    html += '</div>';
    container.innerHTML = html;
  },
  
  showNewGameModal() {
    this.currentGame = null;
    document.getElementById('game-modal-title').textContent = 'Nouveau jeu';
    document.getElementById('game-form').reset();
    document.getElementById('game-id').disabled = false;
    this.loadGameExtras({});
    this.setHistory(null);
    this.renderCover();
    document.getElementById('game-modal').style.display = 'flex';
    this.switchFormTab('basic');
  },
  
  async editGame(gameId) {
    try {
      const response = await fetch(`/api/admin/games/${gameId}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load game');
      
      const game = await response.json();
      this.currentGame = game;
      
      document.getElementById('game-modal-title').textContent = `Modifier: ${game.name}`;
      document.getElementById('game-id').value = game.id;
      document.getElementById('game-id').disabled = false;
      document.getElementById('game-name').value = game.name || '';
      document.getElementById('game-series').value = game.series || '';
      document.getElementById('game-enabled').value = game.enabled !== false ? 'true' : 'false';
      
      // Official
      document.getElementById('game-official-name').value = game.official?.name || '';
      document.getElementById('game-official-releaseYear').value = game.official?.releaseYear || '';
      document.getElementById('game-platforms').value = (game.platforms || []).join(', ');
      
      // Randomizer
      document.getElementById('game-randomizer-displayName').value = game.randomizer?.displayName || '';
      document.getElementById('game-randomizer-shortName').value = game.randomizer?.shortName || '';
      document.getElementById('game-randomizer-tinyName').value = game.randomizer?.tinyName || '';
      document.getElementById('game-randomizer-name').value = game.randomizer?.name || '';
      document.getElementById('game-randomizer-opensource').checked = game.randomizer?.opensource || false;
      
      // Integrations
      document.getElementById('game-racetime-enabled').checked = game.integrations?.racetime?.enabled || false;
      document.getElementById('game-racetime-slug').value = game.integrations?.racetime?.gameSlug || '';
      document.getElementById('game-randolist-enabled').checked = game.integrations?.randoList?.enabled || false;
      document.getElementById('game-randolist-identifier').value = game.integrations?.randoList?.randomizerIdentifier || '';
      this.loadGameExtras(game);
      this.renderCover();
      
      const historyResponse = await fetch(`/api/admin/games/${encodeURIComponent(game.id)}/history`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      this.setHistory(historyResponse.ok ? (await historyResponse.json()).history : null);
      
      document.getElementById('game-modal').style.display = 'flex';
      this.switchFormTab('basic');
      
    } catch (error) {
      console.error('Error loading game:', error);
      this.showToast('Erreur lors du chargement du jeu', 'error');
    }
  },
  
  closeGameModal() {
    document.getElementById('game-modal').style.display = 'none';
    this.currentGame = null;
    // The cover and the history are saved apart from the form
    if (this.currentSection === 'games') this.loadGames();
  },
  
  switchFormTab(tabName) {
    document.querySelectorAll('.form-tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.tab === tabName);
    });
    document.querySelectorAll('.form-tab-content').forEach(content => {
      content.classList.toggle('active', content.id === `form-tab-${tabName}`);
    });
  },
  
  async saveGame() {
    const form = document.getElementById('game-form');
    const formData = new FormData(form);
    
    // Build nested object
    const data = {
      id: formData.get('id'),
      name: formData.get('name'),
      series: formData.get('series').trim() || null,
      enabled: formData.get('enabled') === 'true',
      official: {
        name: formData.get('official.name') || undefined,
        releaseYear: formData.get('official.releaseYear') ? parseInt(formData.get('official.releaseYear')) : undefined
      },
      platforms: formData.get('platforms') ? formData.get('platforms').split(',').map(p => p.trim()).filter(Boolean) : undefined,
      randomizer: {
        displayName: formData.get('randomizer.displayName') || null,
        shortName: formData.get('randomizer.shortName'),
        tinyName: formData.get('randomizer.tinyName') || null,
        name: formData.get('randomizer.name') || null,
        opensource: document.getElementById('game-randomizer-opensource').checked
      },
      integrations: this.collectIntegrations()
    };
    if (this.categoriesDirty) {
      data.categories = this.cleanCategoryItems(this.gameCategories, true);
      data.categorySettings = this.cleanCategoryItems(this.gameCategorySettings, false);
    }
    
    try {
      const isNew = !this.currentGame;
      
      // Handle ID change for existing games
      if (!isNew && data.id !== this.currentGame.id) {
        const changeIdResponse = await fetch(`/api/admin/games/${this.currentGame.id}/change-id`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.token}`
          },
          body: JSON.stringify({ newId: data.id })
        });
        
        if (!changeIdResponse.ok) {
          const error = await changeIdResponse.json();
          throw new Error(error.error || 'Échec du changement d\'ID');
        }
        
        // Update currentGame reference to new ID for the PUT
        this.currentGame.id = data.id;
      }
      
      const url = isNew ? '/api/admin/games' : `/api/admin/games/${this.currentGame.id}`;
      const method = isNew ? 'POST' : 'PUT';
      
      const response = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify(data)
      });
      
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save game');
      }
      
      if (this.historyDirty && this.historyExists && !this.historyHasContent()) {
        this.showToast('Histoire sans événement non enregistrée : utilisez « Supprimer l\'histoire » pour la retirer', 'info');
      }
      if (this.historyDirty && this.historyHasContent()) {
        const historyResponse = await fetch(`/api/admin/games/${encodeURIComponent(data.id)}/history`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.token}`
          },
          body: JSON.stringify(this.collectHistory())
        });
        if (!historyResponse.ok) {
          const error = await historyResponse.json().catch(() => ({}));
          // The game itself is saved: keep the modal open on the history
          this.currentGame = { ...(this.currentGame || {}), id: data.id };
          this.switchFormTab('history');
          throw new Error(`Jeu enregistré, mais pas l'histoire : ${error.error || 'erreur'}`);
        }
      }
      
      this.showToast(isNew ? 'Jeu créé avec succès' : 'Jeu mis à jour', 'success');
      this.closeGameModal();
      // Stay on current page after save
      this.loadGames();
      
    } catch (error) {
      console.error('Error saving game:', error);
      this.showToast(error.message, 'error');
    }
  },
  
  // ==================== GAME FORM: INTEGRATIONS, CATEGORIES, HISTORY ====================

  languages: [
    { code: 'fr', label: 'Français' },
    { code: 'en', label: 'English' },
    { code: 'es', label: 'Español' },
    { code: 'de', label: 'Deutsch' },
    { code: 'it', label: 'Italiano' },
    { code: 'pt', label: 'Português' }
  ],

  fillLanguageSelects() {
    const options = this.languages.map(l => `<option value="${l.code}">${this.escapeHtml(l.label)}</option>`).join('');
    document.querySelectorAll('.lang-select').forEach(select => { select.innerHTML = options; });
  },

  splitList(value, separator = ',') {
    return String(value || '').split(separator).map(v => v.trim()).filter(Boolean);
  },

  // The form's values of the integrations it does not keep in named inputs
  loadGameExtras(game) {
    const i = game.integrations || {};
    const set = (id, value) => { document.getElementById(id).value = value ?? ''; };
    const check = (id, value) => { document.getElementById(id).checked = !!value; };
    set('game-racetime-slugs', (i.racetime?.gameSlugs || []).join(', '));
    check('game-archipelago-enabled', i.archipelago?.enabled);
    set('game-archipelago-name', i.archipelago?.gameName);
    check('game-multiworld-enabled', i.multiworld?.enabled);
    set('game-multiworld-name', i.multiworld?.gameName);
    check('game-apworld-enabled', i.apworld?.enabled);
    check('game-apworld-mature', i.apworld?.mature);
    set('game-apworld-names', (i.apworld?.gameNames || []).join('\n'));
    check('game-twitch-enabled', i.twitch?.enabled);
    set('game-twitch-id', i.twitch?.categoryId);
    set('game-twitch-name', i.twitch?.categoryName);
    check('game-startgg-enabled', i.startgg?.enabled);
    set('game-startgg-videogame', i.startgg?.videogameId);
    set('game-startgg-keywords', (i.startgg?.searchKeywords || []).join(', '));
    check('game-challonge-enabled', i.challonge?.enabled);
    set('game-challonge-game', i.challonge?.gameId);
    set('game-challonge-subdomain', i.challonge?.subdomain);
    set('game-challonge-keywords', (i.challonge?.searchKeywords || []).join(', '));

    this.gameCategories = JSON.parse(JSON.stringify(game.categories || []));
    this.gameCategorySettings = JSON.parse(JSON.stringify(game.categorySettings || []));
    this.categoriesDirty = false;
    this.renderCategoriesEditor();
  },

  collectIntegrations() {
    const value = id => document.getElementById(id).value.trim();
    const checked = id => document.getElementById(id).checked;
    const number = id => (value(id) ? parseInt(value(id), 10) : null);
    const next = {
      racetime: {
        enabled: checked('game-racetime-enabled'),
        gameSlug: value('game-racetime-slug') || null,
        gameSlugs: this.splitList(value('game-racetime-slugs'))
      },
      randoList: {
        enabled: checked('game-randolist-enabled'),
        randomizerIdentifier: value('game-randolist-identifier') || null
      },
      archipelago: { enabled: checked('game-archipelago-enabled'), gameName: value('game-archipelago-name') || null },
      multiworld: { enabled: checked('game-multiworld-enabled'), gameName: value('game-multiworld-name') || null },
      apworld: {
        enabled: checked('game-apworld-enabled'),
        gameNames: this.splitList(value('game-apworld-names'), '\n'),
        mature: checked('game-apworld-mature')
      },
      twitch: {
        enabled: checked('game-twitch-enabled'),
        categoryId: value('game-twitch-id') || null,
        categoryName: value('game-twitch-name') || null
      },
      startgg: {
        enabled: checked('game-startgg-enabled'),
        videogameId: number('game-startgg-videogame'),
        searchKeywords: this.splitList(value('game-startgg-keywords'))
      },
      challonge: {
        enabled: checked('game-challonge-enabled'),
        gameId: number('game-challonge-game'),
        subdomain: value('game-challonge-subdomain') || null,
        searchKeywords: this.splitList(value('game-challonge-keywords'))
      }
    };
    // An integration changed by hand is no longer the syncs' to replace
    const old = this.currentGame?.integrations || {};
    for (const [key, fields] of Object.entries(next)) {
      const before = old[key] || {};
      const changed = Object.entries(fields).some(([field, v]) => {
        const was = before[field];
        if (Array.isArray(v)) return JSON.stringify(v) !== JSON.stringify(was || []);
        if (typeof v === 'boolean') return v !== !!was;
        return (v ?? null) !== (was ?? null);
      });
      if (changed) {
        fields.confidence = 'manual';
        if (key === 'twitch' && fields.categoryId) fields.notFound = false;
      }
    }
    return next;
  },

  // ----- Cover -----

  renderCover() {
    const game = this.currentGame;
    const preview = document.getElementById('game-cover-preview');
    preview.innerHTML = game?.hasCover
      ? `<img src="/assets/covers/${encodeURIComponent(game.id)}.webp?v=${Date.now()}" alt="">`
      : '<span>Pas de jaquette</span>';
    document.getElementById('game-cover-pick').classList.toggle('disabled', !game);
    document.getElementById('game-cover-file').disabled = !game;
    document.getElementById('game-cover-delete').style.display = game?.hasCover ? '' : 'none';
    document.getElementById('game-cover-note').textContent = game ? '' : 'Enregistrez d\'abord le jeu pour lui ajouter une jaquette.';
  },

  // Centred 3:4 crop of the image, as a PNG of the size of the IGDB covers
  coverDataUrl(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const width = 264;
        const height = 352;
        const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (width - w) / 2, (height - h) / 2, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Image illisible'));
      };
      img.src = url;
    });
  },

  async uploadCover() {
    const input = document.getElementById('game-cover-file');
    const file = input.files?.[0];
    const game = this.currentGame;
    input.value = '';
    if (!file || !game) return;
    if (game.hasCover && !confirm('Remplacer la jaquette actuelle ?')) return;
    try {
      const response = await fetch(`/api/admin/games/${encodeURIComponent(game.id)}/cover`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
        body: JSON.stringify({ dataUrl: await this.coverDataUrl(file) })
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Échec de l\'envoi');
      game.hasCover = true;
      this.renderCover();
      this.showToast('Jaquette enregistrée', 'success');
    } catch (error) {
      this.showToast(error.message, 'error');
    }
  },

  async deleteCover() {
    const game = this.currentGame;
    if (!game?.hasCover || !confirm('Supprimer la jaquette de ce jeu ?')) return;
    try {
      const response = await fetch(`/api/admin/games/${encodeURIComponent(game.id)}/cover`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      game.hasCover = false;
      this.renderCover();
      this.showToast('Jaquette supprimée', 'success');
    } catch {
      this.showToast('Erreur lors de la suppression de la jaquette', 'error');
    }
  },

  // ----- Categories -----

  addCategory() {
    this.gameCategories.push({ id: '', name: '', description: '', translations: {}, racetimeGoals: [] });
    this.categoriesDirty = true;
    this.renderCategoriesEditor();
  },

  addCategorySetting() {
    this.gameCategorySettings.push({ name: '', description: '', values: [], translations: {} });
    this.categoriesDirty = true;
    this.renderCategoriesEditor();
  },

  categoryList(kind) {
    return kind === 'setting' ? this.gameCategorySettings : this.gameCategories;
  },

  removeCategoryItem(kind, index) {
    this.categoryList(kind).splice(index, 1);
    this.categoriesDirty = true;
    this.renderCategoriesEditor();
  },

  moveCategoryItem(kind, index, delta) {
    const list = this.categoryList(kind);
    const to = index + delta;
    if (to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    this.categoriesDirty = true;
    this.renderCategoriesEditor();
  },

  updateCategoryField(kind, index, field, value) {
    const item = this.categoryList(kind)[index];
    if (!item) return;
    if (field === 'trName' || field === 'trDescription') {
      const lang = this.categoriesLang;
      item.translations = item.translations || {};
      item.translations[lang] = { ...(item.translations[lang] || {}), [field === 'trName' ? 'name' : 'description']: value };
    } else if (field === 'values') {
      item.values = this.splitList(value);
    } else if (field === 'racetimeGoals') {
      // One "slug | goal" per line
      item.racetimeGoals = String(value).split('\n').map(line => {
        const [slug, ...goal] = line.split('|');
        return { slug: slug.trim(), goal: goal.join('|').trim() };
      }).filter(g => g.slug && g.goal);
    } else {
      item[field] = value;
    }
    this.categoriesDirty = true;
  },

  onCategoriesLanguageChange(lang) {
    this.categoriesLang = lang;
    this.renderCategoriesEditor();
  },

  renderCategoryItem(kind, item, index, count) {
    const lang = this.categoriesLang;
    const tr = item.translations?.[lang] || {};
    const input = (field, val, placeholder = '', tag = 'input') => {
      const attrs = `class="form-input" data-input="updateCategoryField" data-args="${this.attrArgs([kind, index, field, '$value'])}" placeholder="${this.escapeHtml(placeholder)}"`;
      return tag === 'textarea'
        ? `<textarea ${attrs} rows="2">${this.escapeHtml(val)}</textarea>`
        : `<input type="text" ${attrs} value="${this.escapeHtml(val)}">`;
    };
    const translation = lang === 'en' ? '' : `
      <div class="form-pair translation-pair">
        <div><label>Nom (${lang})</label>${input('trName', tr.name || '', item.name)}</div>
        <div><label>Description (${lang})</label>${input('trDescription', tr.description || '', item.description, 'textarea')}</div>
      </div>`;
    const specific = kind === 'setting'
      ? `<div><label>Valeurs</label>${input('values', (item.values || []).join(', '), 'Séparées par des virgules')}</div>`
      : `<div class="form-pair">
          <div><label>Identifiant</label>${input('id', item.id || '')}</div>
          <div><label>Objectifs racetime</label>${input('racetimeGoals', (item.racetimeGoals || []).map(g => `${g.slug} | ${g.goal}`).join('\n'), 'slug | objectif, un par ligne', 'textarea')}</div>
        </div>`;
    return `
      <div class="repeat-item">
        <div class="repeat-item-tools">
          <span class="repeat-item-index">#${index + 1}</span>
          ${this.renderRepeatTools('moveCategoryItem', 'removeCategoryItem', [kind, index], index, count)}
        </div>
        <div class="form-pair">
          <div><label>Nom (anglais)</label>${input('name', item.name || '')}</div>
          <div><label>Description (anglais)</label>${input('description', item.description || '', '', 'textarea')}</div>
        </div>
        ${translation}
        ${specific}
      </div>`;
  },

  renderRepeatTools(moveMethod, removeMethod, args, index, count) {
    return `
      <button class="icon-btn" type="button" data-click="${moveMethod}" data-args="${this.attrArgs([...args, -1])}" ${index === 0 ? 'disabled' : ''} data-tooltip="Monter" aria-label="Monter">⬆️</button>
      <button class="icon-btn" type="button" data-click="${moveMethod}" data-args="${this.attrArgs([...args, 1])}" ${index === count - 1 ? 'disabled' : ''} data-tooltip="Descendre" aria-label="Descendre">⬇️</button>
      <button class="icon-btn icon-btn-danger" type="button" data-click="${removeMethod}" data-args="${this.attrArgs(args)}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>`;
  },

  renderCategoriesEditor() {
    const lang = document.getElementById('categories-lang');
    if (lang) lang.value = this.categoriesLang;
    const render = (kind, list) => list.length
      ? list.map((item, i) => this.renderCategoryItem(kind, item, i, list.length)).join('')
      : '<p class="text-muted">Aucune pour l\'instant.</p>';
    document.getElementById('categories-editor').innerHTML = render('category', this.gameCategories);
    document.getElementById('category-settings-editor').innerHTML = render('setting', this.gameCategorySettings);
  },

  // Empty translations dropped, items without a name left out
  cleanCategoryItems(list, isCategory) {
    return list
      .filter(item => String(item.name || '').trim())
      .map(item => {
        const translations = {};
        for (const [lang, tr] of Object.entries(item.translations || {})) {
          const name = String(tr?.name || '').trim();
          const description = String(tr?.description || '').trim();
          if (name || description) translations[lang] = { ...(name && { name }), ...(description && { description }) };
        }
        const out = { ...item, name: item.name.trim(), description: String(item.description || '').trim(), translations };
        if (isCategory) out.id = String(item.id || '').trim() || out.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        return out;
      });
  },

  // ----- History -----

  // Dates are kept as a text common to all languages, or one per language
  setHistory(history) {
    this.historyExists = !!history;
    this.historyDirty = false;
    const localized = v => (v && typeof v === 'object' ? { ...v } : (typeof v === 'string' && v ? { fr: v, en: v } : {}));
    this.history = {
      intro: localized(history?.intro),
      events: (history?.events || []).map(ev => ({
        dateCommon: typeof ev.date === 'string' ? ev.date : '',
        date: typeof ev.date === 'object' && ev.date ? { ...ev.date } : {},
        title: localized(ev.title),
        text: localized(ev.text)
      })),
      sources: (history?.sources || []).map(src => ({ label: src.label || '', url: src.url || '' }))
    };
    this.renderHistoryEditor();
  },

  historyHasContent() {
    return this.history.events.length > 0;
  },

  collectHistory() {
    return {
      intro: this.history.intro,
      events: this.history.events.map(ev => ({
        date: ev.dateCommon.trim() || ev.date,
        title: ev.title,
        text: ev.text
      })),
      sources: this.history.sources
    };
  },

  onHistoryLanguageChange(lang) {
    this.historyLang = lang;
    this.renderHistoryEditor();
  },

  // Reference text shown while translating: French, or English when editing French
  historyReference(value) {
    const ref = this.historyLang === 'fr' ? 'en' : 'fr';
    return value?.[ref] || '';
  },

  updateHistoryField(path, value) {
    const lang = this.historyLang;
    const [section, index, field] = path;
    if (section === 'intro') {
      this.history.intro[lang] = value;
    } else if (section === 'event') {
      const ev = this.history.events[index];
      if (field === 'dateCommon') ev.dateCommon = value;
      else ev[field][lang] = value;
    } else if (section === 'source') {
      this.history.sources[index][field] = value;
    }
    this.historyDirty = true;
    this.renderHistoryStatus();
  },

  addHistoryEvent() {
    this.history.events.push({ dateCommon: '', date: {}, title: {}, text: {} });
    this.historyDirty = true;
    this.renderHistoryEditor();
  },

  addHistorySource() {
    this.history.sources.push({ label: '', url: '' });
    this.historyDirty = true;
    this.renderHistoryEditor();
  },

  historyList(section) {
    return section === 'source' ? this.history.sources : this.history.events;
  },

  moveHistoryItem(section, index, delta) {
    const list = this.historyList(section);
    const to = index + delta;
    if (to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    this.historyDirty = true;
    this.renderHistoryEditor();
  },

  removeHistoryItem(section, index) {
    this.historyList(section).splice(index, 1);
    this.historyDirty = true;
    this.renderHistoryEditor();
  },

  async deleteHistory() {
    const gameId = this.currentGame?.id;
    if (!gameId || !this.historyExists) return;
    if (!confirm('Supprimer l\'histoire de ce jeu ? Son onglet Histoire disparaîtra.')) return;
    try {
      const response = await fetch(`/api/admin/games/${encodeURIComponent(gameId)}/history`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      this.setHistory(null);
      this.showToast('Histoire supprimée', 'success');
    } catch {
      this.showToast('Erreur lors de la suppression de l\'histoire', 'error');
    }
  },

  renderHistoryStatus() {
    const el = document.getElementById('history-status');
    if (!el) return;
    const lang = this.historyLang;
    const events = this.history.events;
    const missing = events.filter(ev => !ev.title[lang] || !ev.text[lang] || (!ev.dateCommon && !ev.date[lang])).length
      + (this.history.intro[lang] ? 0 : 1);
    const state = !this.historyExists && !events.length
      ? 'Pas encore d\'histoire : ajoutez un événement pour en créer une.'
      : `${events.length} événement(s)${missing ? ` · ${missing} élément(s) incomplet(s) dans cette langue (repli sur l'anglais)` : ' · complet dans cette langue'}`;
    el.textContent = state + (this.historyDirty ? ' · modifications à enregistrer' : '');
  },

  renderHistoryEditor() {
    if (!this.history) return;
    const lang = this.historyLang;
    document.getElementById('history-lang').value = lang;
    const intro = document.getElementById('history-intro');
    intro.value = this.history.intro[lang] || '';
    intro.placeholder = this.historyReference(this.history.intro);
    intro.setAttribute('data-input', 'updateHistoryField');
    intro.setAttribute('data-args', JSON.stringify([['intro'], '$value']));

    const field = (path, val, placeholder, tag = 'input') => {
      const attrs = `class="form-input" data-input="updateHistoryField" data-args="${this.attrArgs([path, '$value'])}" placeholder="${this.escapeHtml(placeholder)}"`;
      return tag === 'textarea'
        ? `<textarea ${attrs} rows="3">${this.escapeHtml(val)}</textarea>`
        : `<input type="text" ${attrs} value="${this.escapeHtml(val)}">`;
    };
    const events = this.history.events;
    document.getElementById('history-events').innerHTML = events.length ? events.map((ev, i) => `
      <div class="repeat-item">
        <div class="repeat-item-tools">
          <span class="repeat-item-index">#${i + 1}</span>
          ${this.renderRepeatTools('moveHistoryItem', 'removeHistoryItem', ['event', i], i, events.length)}
        </div>
        <div class="form-pair">
          <div><label>Date commune</label>${field(['event', i, 'dateCommon'], ev.dateCommon, 'ex. 2005')}</div>
          <div><label>Date (${lang})</label>${field(['event', i, 'date'], ev.date[lang] || '', ev.dateCommon ? 'Date commune utilisée' : this.historyReference(ev.date))}</div>
        </div>
        <div><label>Titre (${lang})</label>${field(['event', i, 'title'], ev.title[lang] || '', this.historyReference(ev.title))}</div>
        <div><label>Texte (${lang})</label>${field(['event', i, 'text'], ev.text[lang] || '', this.historyReference(ev.text), 'textarea')}</div>
      </div>`).join('') : '<p class="text-muted">Aucun événement.</p>';

    const sources = this.history.sources;
    document.getElementById('history-sources').innerHTML = sources.length ? sources.map((src, i) => `
      <div class="repeat-item repeat-item-inline">
        <div class="form-pair">
          <div><label>Libellé</label>${field(['source', i, 'label'], src.label, 'Site — page')}</div>
          <div><label>URL</label>${field(['source', i, 'url'], src.url, 'https://...')}</div>
        </div>
        <div class="repeat-item-tools">
          ${this.renderRepeatTools('moveHistoryItem', 'removeHistoryItem', ['source', i], i, sources.length)}
        </div>
      </div>`).join('') : '<p class="text-muted">Aucune source.</p>';

    document.getElementById('history-delete-btn').style.display = this.historyExists ? '' : 'none';
    this.renderHistoryStatus();
  },

  viewGameResources(gameId) {
    this.currentResourcesFilter = '';
    document.getElementById('resources-game-search').value = '';
    this.navigateTo('resources');
    const select = document.getElementById('resources-game-select');
    if (![...select.options].some(o => o.value === gameId)) {
      select.add(new Option(gameId, gameId));
    }
    select.value = gameId;
    this.loadGameResources(gameId);
  },
  
  // ==================== RESOURCES ====================
  
  async loadGamesForSelect() {
    try {
      const response = await fetch('/api/admin/games?limit=5000&fields=light&enabled=true', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load games');
      
      const data = await response.json();
      this.allGamesForResources = data.games;
      
      const filterSelect = document.getElementById('resources-filter');
      // Coming from the dashboard
      if (this.currentResourcesFilter !== null && filterSelect) filterSelect.value = this.currentResourcesFilter || '';
      this.currentResourcesFilter = null;
      this.renderResourcesGameOptions();
    } catch (error) {
      console.error('Error loading games for select:', error);
    }
  },

  // Options of the game picker, by the filter and the search box
  renderResourcesGameOptions() {
    const select = document.getElementById('resources-game-select');
    const filter = document.getElementById('resources-filter')?.value || '';
    const search = (document.getElementById('resources-game-search')?.value || '').trim().toLowerCase();
    const currentValue = select.value;
    
    let filteredGames = this.allGamesForResources || [];
    if (filter === 'no-official-site') {
      filteredGames = filteredGames.filter(g => !g.resources?.officialSite?.url);
    } else if (filter === 'multiple-sites') {
      filteredGames = filteredGames.filter(g => (g.resources?.sites?.length > 1) && !g.resources?.officialSite?.url);
    }
    if (search) {
      filteredGames = filteredGames.filter(g => [g.id, g.name, g.randomizer?.shortName, g.randomizer?.displayName]
        .some(v => String(v || '').toLowerCase().includes(search)));
    }
    
    select.innerHTML = `<option value="">Sélectionner un jeu... (${filteredGames.length})</option>` +
      filteredGames
        .map(g => {
          const hasSite = g.resources?.officialSite?.url;
          const sitesCount = g.resources?.sites?.length || 0;
          const status = hasSite ? '✓' : (sitesCount > 1 ? `⚠️ ${sitesCount} sites` : '✗');
          const label = g.randomizer?.displayName || g.randomizer?.shortName || g.name;
          return `<option value="${this.escapeHtml(g.id)}">${this.escapeHtml(label)} (${this.escapeHtml(g.id)}) [${status}]</option>`;
        })
        .join('');
    
    const gamesCountEl = document.getElementById('resources-games-count');
    if (gamesCountEl) gamesCountEl.textContent = `${filteredGames.length} jeux`;
    
    if (currentValue && filteredGames.some(g => g.id === currentValue)) {
      select.value = currentValue;
    } else if (filteredGames.length === 1 && search) {
      // A search down to one game opens it
      select.value = filteredGames[0].id;
      this.loadGameResources(filteredGames[0].id);
    }
  },
  
  applyResourcesFilter() {
    this.renderResourcesGameOptions();
  },
  
  async loadGameResources(gameId) {
    try {
      const response = await fetch(`/api/admin/games/${gameId}/resources`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load resources');
      
      const data = await response.json();
      this.currentGame = { id: gameId, resources: data.resources };
      const publicLink = document.getElementById('resources-public-link');
      publicLink.href = `/games/${encodeURIComponent(gameId)}`;
      publicLink.style.display = '';
      
      document.getElementById('resources-placeholder').style.display = 'none';
      document.getElementById('resources-editor').style.display = 'block';
      
      this.renderResources(data);
      
    } catch (error) {
      console.error('Error loading resources:', error);
      this.showToast('Erreur lors du chargement des ressources', 'error');
    }
  },

  async replaceResources(resourcesPayload, successMsg = 'Ressources mises à jour') {
    const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.token}`
      },
      body: JSON.stringify(resourcesPayload)
    });

    if (!response.ok) {
      throw new Error('Failed to replace resources');
    }

    this.showToast(successMsg, 'success');
    this.loadGameResources(this.currentGame.id);
  },

  attachResourceDnD(listId, resourceType) {
    const container = document.getElementById(listId);
    if (!container) return;

    const items = container.querySelectorAll('.resource-item[data-resource-index]');
    items.forEach(item => {
      item.setAttribute('draggable', 'true');
      item.addEventListener('dragstart', (e) => {
        const idx = Number(item.dataset.resourceIndex);
        this.dragState = { resourceType, fromIndex: idx };
        item.classList.add('resource-item-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', `${resourceType}:${idx}`);
        }
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('resource-item-dragging');
      });
    });

    if (container.dataset.dndBound !== 'true') {
      container.dataset.dndBound = 'true';

      container.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      });

      container.addEventListener('drop', async (e) => {
        e.preventDefault();
        if (!this.dragState || this.dragState.resourceType !== resourceType) return;

        const targetItem = e.target.closest('.resource-item[data-resource-index]');
        const toIndex = targetItem ? Number(targetItem.dataset.resourceIndex) : null;
        const fromIndex = this.dragState.fromIndex;
        this.dragState = null;

        if (toIndex === null || Number.isNaN(fromIndex) || Number.isNaN(toIndex) || fromIndex === toIndex) return;

        try {
          await this.reorderResourceList(resourceType, fromIndex, toIndex);
        } catch (error) {
          this.showToast('Erreur lors du réordonnancement', 'error');
        }
      });
    }
  },

  async reorderResourceList(resourceType, fromIndex, toIndex) {
    const keyMap = {
      sites: 'sites',
      trackers: 'trackers',
      guides: 'guides',
      other: 'other'
    };
    const key = keyMap[resourceType];
    if (!key) return;

    const list = [...(this.currentGame.resources[key] || [])];
    if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length) return;

    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);

    const payload = {
      ...this.currentGame.resources,
      [key]: list
    };

    await this.replaceResources(payload, 'Ordre mis à jour');
  },

  renderAdminAssetIcon(src, alt) {
    return `<img src="${src}" alt="${this.escapeHtml(alt || '')}">`;
  },

  getAdminSiteIcon(site = {}) {
    const url = String(site.url || '').toLowerCase();
    const name = String(site.name || '').toLowerCase();
    // Community APWorld: Archipelago link hosted elsewhere (GitHub…)
    if ((site.isArchipelago || site.isMultiworld) && !/(archipelago|multiworld)\.gg/.test(url)) return '🧩';
    if (site.isArchipelago || url.includes('archipelago.gg') || name.includes('archipelago')) {
      return this.renderAdminAssetIcon('/assets/archipelago.png', 'Archipelago');
    }
    if (site.isMultiworld || url.includes('multiworld.gg') || name.includes('multiworld')) {
      return this.renderAdminAssetIcon('/assets/multiworld.png', 'Multiworld');
    }
    return '🔗';
  },

  getAdminOtherIcon(link = {}) {
    const type = String(link.type || '').toLowerCase();
    if (type === 'discord') {
      return this.renderAdminAssetIcon('/assets/discord.svg', 'Discord');
    }
    return type === 'community' ? '👥' : (type === 'seed' ? '🎲' : '🔗');
  },
  
  renderResources(data) {
    const resources = data.resources || {};
    
    // Official site
    const officialDisplay = document.getElementById('official-site-display');
    if (resources.officialSite?.url) {
      officialDisplay.innerHTML = `
        <div class="resource-item resource-item-primary">
          <span class="resource-icon">${this.getAdminSiteIcon(resources.officialSite)}</span>
          ${this.renderExternalLink(resources.officialSite.url, resources.officialSite.name || 'Site officiel')}
          <button class="icon-btn" data-click="editOfficialSiteTitle" data-tooltip="Modifier le titre du site officiel" aria-label="Modifier le titre du site officiel">✏️</button>
          <button class="icon-btn icon-btn-danger" data-click="removeOfficialSite" data-tooltip="Retirer le site officiel" aria-label="Retirer le site officiel">✖️</button>
        </div>
      `;
    } else {
      officialDisplay.innerHTML = '<p class="text-muted">Aucun site officiel défini</p>';
    }
    
    // Sites from rando-list
    const sitesList = document.getElementById('sites-list');
    if (resources.sites?.length > 0) {
      sitesList.innerHTML = resources.sites.map((site, i) => `
        <div class="resource-item ${site.isObsolete ? 'resource-item-obsolete' : ''}" data-resource-type="sites" data-resource-index="${i}">
          <span class="resource-icon">${this.getAdminSiteIcon(site)}</span>
          <div class="resource-details">
            ${this.renderExternalLink(site.url, site.name || site.url)}
            ${site.description ? `<span class="resource-desc">${this.escapeHtml(site.description)}</span>` : ''}
          </div>
          ${resources.officialSite?.url === site.url ? '<span class="resource-type">officiel</span>' : ''}
          <span class="resource-source">${this.escapeHtml(site.source || 'manual')}</span>
          ${site.apworldStatus ? `<span class="badge badge-${{ stable: 'success', unstable: 'warning', broken: 'danger' }[site.apworldStatus] || 'muted'}" data-tooltip="Statut de l'APWorld">${{ stable: 'stable', unstable: 'instable', broken: 'cassé' }[site.apworldStatus] || this.escapeHtml(site.apworldStatus)}</span>` : ''}
          <button class="icon-btn" data-click="openResourceModal" data-args="${admin.attrArgs(["site", i])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
          <button class="icon-btn icon-btn-danger" data-click="removeSite" data-args="${admin.attrArgs([i])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
        </div>
      `).join('');
      this.attachResourceDnD('sites-list', 'sites');
    } else {
      sitesList.innerHTML = '<p class="text-muted">Aucun site</p>';
    }
    
    // Trackers
    const trackersList = document.getElementById('trackers-list');
    if (resources.trackers?.length > 0) {
      trackersList.innerHTML = resources.trackers.map((tracker, i) => `
        <div class="resource-item" data-resource-type="trackers" data-resource-index="${i}">
          <span class="resource-icon">📍</span>
          <div class="resource-details">
            ${this.renderExternalLink(tracker.url, tracker.name)}
            ${tracker.description ? `<span class="resource-desc">${this.escapeHtml(tracker.description)}</span>` : ''}
          </div>
          <span class="resource-source">${this.escapeHtml(tracker.source || 'manual')}</span>
          <button class="icon-btn" data-click="openResourceModal" data-args="${admin.attrArgs(["tracker", i])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
          <button class="icon-btn icon-btn-danger" data-click="removeTracker" data-args="${admin.attrArgs([i])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
        </div>
      `).join('');
      this.attachResourceDnD('trackers-list', 'trackers');
    } else {
      trackersList.innerHTML = '<p class="text-muted">Aucun tracker</p>';
    }
    
    // Guides
    const guidesList = document.getElementById('guides-list');
    if (resources.guides?.length > 0) {
      const typeIcons = { guide: '📖', tutorial: '🎓', wiki: '📝', video: '🎬' };
      guidesList.innerHTML = resources.guides.map((guide, i) => `
        <div class="resource-item" data-resource-type="guides" data-resource-index="${i}">
          <span class="resource-icon">${typeIcons[guide.type] || '📖'}</span>
          <div class="resource-details">
            ${this.renderExternalLink(guide.url, guide.name)}
            ${guide.description ? `<span class="resource-desc">${this.escapeHtml(guide.description)}</span>` : ''}
          </div>
          <span class="resource-source">${this.escapeHtml(guide.source || 'manual')}</span>
          <span class="resource-type">${guide.type}</span>
          <button class="icon-btn" data-click="openResourceModal" data-args="${admin.attrArgs(["guide", i])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
          <button class="icon-btn icon-btn-danger" data-click="removeGuide" data-args="${admin.attrArgs([i])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
        </div>
      `).join('');
      this.attachResourceDnD('guides-list', 'guides');
    } else {
      guidesList.innerHTML = '<p class="text-muted">Aucun guide</p>';
    }

    // Community / other links
    const otherLinksList = document.getElementById('other-links-list');
    if (otherLinksList) {
      if (resources.other?.length > 0) {
        otherLinksList.innerHTML = resources.other.map((link, i) => `
          <div class="resource-item" data-resource-type="other" data-resource-index="${i}">
            <span class="resource-icon">${this.getAdminOtherIcon(link)}</span>
            <div class="resource-details">
              ${this.renderExternalLink(link.url, link.name || link.url)}
              ${link.description ? `<span class="resource-desc">${this.escapeHtml(link.description)}</span>` : ''}
            </div>
            <span class="resource-source">${this.escapeHtml(link.source || 'manual')}</span>
            <span class="resource-type">${this.escapeHtml(link.type || 'resource')}</span>
            <button class="icon-btn" data-click="openResourceModal" data-args="${admin.attrArgs(["other", i])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
            <button class="icon-btn icon-btn-danger" data-click="removeOtherLink" data-args="${admin.attrArgs([i])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
          </div>
        `).join('');
        this.attachResourceDnD('other-links-list', 'other');
      } else {
        otherLinksList.innerHTML = '<p class="text-muted">Aucun lien communautaire / divers</p>';
      }
    }
  },

  openResourceModal(kind, index = null) {
    if (!this.currentGame) return;

    const isEdit = index !== null && index !== undefined;
    const resources = this.currentGame.resources || {};

    const modal = document.getElementById('resource-modal');
    const titleEl = document.getElementById('resource-modal-title');
    const deleteBtn = document.getElementById('resource-modal-delete');
    const typeGroup = document.getElementById('resource-modal-type-group');
    const sourceGroup = document.getElementById('resource-modal-source-group');
    const siteFlags = document.getElementById('resource-modal-site-flags');
    const siteOfficialGroup = document.getElementById('resource-modal-is-official-group');
    const i18nBlock = document.getElementById('resource-modal-i18n');
    const i18nNameGroup = document.getElementById('resource-modal-i18n-name-group');

    let item = null;
    if (kind === 'official') item = resources.officialSite || {};
    if (kind === 'site') item = (resources.sites || [])[index] || {};
    if (kind === 'tracker') item = (resources.trackers || [])[index] || {};
    if (kind === 'guide') item = (resources.guides || [])[index] || {};
    if (kind === 'other') item = (resources.other || [])[index] || {};

    this.resourceModalState = { kind, index, isEdit, lang: null };
    this.resourceModalTranslations = { ...(item.translations || {}) };

    titleEl.textContent = `${isEdit ? 'Modifier' : 'Ajouter'} ${kind === 'official' ? 'le site officiel' : kind}`;
    deleteBtn.style.display = isEdit ? 'inline-flex' : 'none';

    document.getElementById('resource-modal-url').value = item.url || '';
    document.getElementById('resource-modal-name').value = item.name || '';
    document.getElementById('resource-modal-description').value = item.description || '';
    document.getElementById('resource-modal-source').value = item.source || 'manual';
    document.getElementById('resource-modal-apworld-status').value = item.apworldStatus || '';
    document.getElementById('resource-modal-apworld-group').style.display = kind === 'site' ? 'block' : 'none';

    const typeSelect = document.getElementById('resource-modal-type');
    if (kind === 'guide') {
      typeSelect.innerHTML = `
        <option value="guide">📖 Guide</option>
        <option value="tutorial">🎓 Tutoriel</option>
        <option value="wiki">📝 Wiki</option>
        <option value="video">🎬 Vidéo</option>
      `;
    } else if (kind === 'other') {
      typeSelect.innerHTML = `
        <option value="discord">💬 Discord</option>
        <option value="community">👥 Communauté</option>
        <option value="seed">🎲 Seed</option>
        <option value="resource">🔗 Ressource</option>
      `;
    }
    typeSelect.value = item.type || (kind === 'guide' ? 'guide' : 'resource');

    document.getElementById('resource-modal-is-archipelago').checked = !!item.isArchipelago;
    document.getElementById('resource-modal-is-multiworld').checked = !!item.isMultiworld;
    document.getElementById('resource-modal-is-obsolete').checked = !!item.isObsolete;
    document.getElementById('resource-modal-is-official').checked = kind === 'site' && (resources.officialSite?.url === item.url);

    if (document.getElementById('resource-modal-is-archipelago').checked && document.getElementById('resource-modal-is-multiworld').checked) {
      document.getElementById('resource-modal-is-multiworld').checked = false;
    }

    const archipelagoCheckbox = document.getElementById('resource-modal-is-archipelago');
    const multiworldCheckbox = document.getElementById('resource-modal-is-multiworld');
    archipelagoCheckbox.onchange = () => {
      if (archipelagoCheckbox.checked) multiworldCheckbox.checked = false;
    };
    multiworldCheckbox.onchange = () => {
      if (multiworldCheckbox.checked) archipelagoCheckbox.checked = false;
    };

    sourceGroup.style.display = (kind === 'official') ? 'none' : 'block';
    siteFlags.style.display = (kind === 'site') ? 'grid' : 'none';
    siteOfficialGroup.style.display = (kind === 'site') ? 'inline-flex' : 'none';
    typeGroup.style.display = (kind === 'guide' || kind === 'other') ? 'block' : 'none';
    i18nBlock.style.display = (kind === 'guide' || kind === 'other' || kind === 'tracker') ? 'block' : 'none';
    i18nNameGroup.style.display = (kind === 'tracker') ? 'none' : 'block';

    document.getElementById('resource-modal-lang').value = 'en';
    this.onResourceModalLanguageChange();

    modal.style.display = 'flex';
  },

  closeResourceModal() {
    document.getElementById('resource-modal').style.display = 'none';
    this.resourceModalState = null;
    this.resourceModalTranslations = {};
  },

  onResourceModalLanguageChange() {
    const previousLang = this.resourceModalState?.lang;
    if (previousLang) {
      this.persistCurrentResourceModalTranslation(previousLang);
    }
    const lang = document.getElementById('resource-modal-lang').value;
    if (this.resourceModalState) this.resourceModalState.lang = lang;
    const data = this.resourceModalTranslations?.[lang] || {};
    document.getElementById('resource-modal-i18n-name').value = data.name || '';
    document.getElementById('resource-modal-i18n-description').value = data.description || '';
  },

  persistCurrentResourceModalTranslation(forceLang = null) {
    if (!this.resourceModalState) return;
    const kind = this.resourceModalState.kind;
    if (!['guide', 'other', 'tracker'].includes(kind)) return;

    const lang = forceLang || this.resourceModalState.lang || document.getElementById('resource-modal-lang')?.value || 'en';
    const trName = document.getElementById('resource-modal-i18n-name')?.value.trim() || '';
    const trDesc = document.getElementById('resource-modal-i18n-description')?.value.trim() || '';

    const next = { ...(this.resourceModalTranslations || {}) };
    if (kind === 'tracker') {
      if (trDesc) {
        next[lang] = { ...(next[lang] || {}), description: trDesc };
      } else {
        const existing = { ...(next[lang] || {}) };
        delete existing.description;
        if (Object.keys(existing).length === 0) delete next[lang];
        else next[lang] = existing;
      }
    } else if (trName || trDesc) {
      next[lang] = { name: trName, description: trDesc };
    } else {
      delete next[lang];
    }

    this.resourceModalTranslations = next;
  },

  collectResourceModalTranslations() {
    this.persistCurrentResourceModalTranslation();

    const kind = this.resourceModalState?.kind;
    const translations = { ...(this.resourceModalTranslations || {}) };
    if (kind === 'tracker') {
      Object.keys(translations).forEach((lang) => {
        const data = translations[lang] || {};
        const desc = (data.description || '').trim();
        if (!desc) {
          delete translations[lang];
        } else {
          translations[lang] = { description: desc };
        }
      });
    }
    return translations;
  },

  async saveResourceModal() {
    if (!this.resourceModalState || !this.currentGame) return;

    const { kind, index, isEdit } = this.resourceModalState;
    const url = document.getElementById('resource-modal-url').value.trim();
    const name = document.getElementById('resource-modal-name').value.trim();
    const description = document.getElementById('resource-modal-description').value.trim();
    const source = document.getElementById('resource-modal-source').value;
    const type = document.getElementById('resource-modal-type').value;
    const isArchipelago = document.getElementById('resource-modal-is-archipelago').checked;
    const isMultiworld = document.getElementById('resource-modal-is-multiworld').checked;
    const isObsolete = document.getElementById('resource-modal-is-obsolete').checked;
    const isOfficial = document.getElementById('resource-modal-is-official').checked;

    if (!url || !name) {
      this.showToast('URL et titre requis', 'error');
      return;
    }
    // Same rule as helpers/official-site.js: the site would ignore it
    if ((kind === 'official' || (kind === 'site' && isOfficial)) && /^https?:\/\/([a-z0-9-]+\.)?(discord\.(com|gg)|discordapp\.com)\//i.test(url)) {
      this.showToast('Un lien Discord ne peut pas être le site officiel (le site ne l’afficherait pas)', 'error');
      return;
    }

    try {
      const resources = this.currentGame.resources || {};

      if (kind === 'official') {
        await this.replaceResources({
          ...resources,
          officialSite: { url, name, isArchipelago }
        }, 'Site officiel mis à jour');
        this.closeResourceModal();
        return;
      }

      const keyMap = { site: 'sites', tracker: 'trackers', guide: 'guides', other: 'other' };
      const key = keyMap[kind];
      if (!key) return;

      const list = [...(resources[key] || [])];
      const previousItem = isEdit ? { ...(list[index] || {}) } : null;
      const payload = { url, name, description, source };
      if (kind === 'site') {
        if (isArchipelago && isMultiworld) {
          this.showToast('Archipelago et Multiworld ne peuvent pas être cochés ensemble', 'error');
          return;
        }
        payload.isArchipelago = isArchipelago;
        payload.isMultiworld = isMultiworld;
        payload.isObsolete = isObsolete;
        payload.apworldStatus = document.getElementById('resource-modal-apworld-status').value || undefined;
      }
      if (kind === 'guide' || kind === 'other' || kind === 'tracker') {
        payload.type = type;
        payload.translations = this.collectResourceModalTranslations();
        if (kind === 'guide' && !['guide', 'tutorial', 'wiki', 'video'].includes(payload.type)) {
          this.showToast('Type de guide invalide', 'error');
          return;
        }
        if (kind === 'other' && !['discord', 'community', 'seed', 'resource'].includes(payload.type)) {
          this.showToast('Type de lien invalide', 'error');
          return;
        }
        if (kind === 'tracker') {
          delete payload.type;
        }
      }

      if (isEdit) {
        list[index] = { ...list[index], ...payload };
      } else {
        list.push(payload);
      }

      const nextResources = {
        ...resources,
        [key]: list
      };

      if (kind === 'site') {
        const previousUrl = previousItem?.url || '';
        const wasOfficial = isEdit && !!previousUrl && resources.officialSite?.url === previousUrl;
        if (isOfficial) {
          const isSameOfficialUrl = resources.officialSite?.url === payload.url;
          const officialName = (isSameOfficialUrl && resources.officialSite?.name)
            ? resources.officialSite.name
            : (payload.name || 'Site officiel');
          nextResources.officialSite = {
            url: payload.url,
            name: officialName,
            isArchipelago: !!payload.isArchipelago,
            isMultiworld: !!payload.isMultiworld
          };
        } else if (wasOfficial) {
          nextResources.officialSite = null;
        }
      }

      await this.replaceResources(nextResources, 'Ressource mise à jour');

      this.closeResourceModal();
    } catch (error) {
      this.showToast('Erreur lors de la sauvegarde', 'error');
    }
  },

  async deleteResourceModal() {
    if (!this.resourceModalState || !this.resourceModalState.isEdit || !this.currentGame) return;
    if (!confirm('Supprimer cette ressource ?')) return;

    const { kind, index } = this.resourceModalState;
    const resources = this.currentGame.resources || {};

    try {
      if (kind === 'official') {
        await this.replaceResources({
          ...resources,
          officialSite: null
        }, 'Site officiel supprimé');
        this.closeResourceModal();
        return;
      }

      const keyMap = { site: 'sites', tracker: 'trackers', guide: 'guides', other: 'other' };
      const key = keyMap[kind];
      if (!key) return;

      const list = [...(resources[key] || [])].filter((_, i) => i !== index);
      const nextResources = {
        ...resources,
        [key]: list
      };

      if (kind === 'site') {
        const removed = (resources.sites || [])[index];
        if (removed?.url && resources.officialSite?.url === removed.url) {
          nextResources.officialSite = null;
        }
      }

      await this.replaceResources(nextResources, 'Ressource supprimée');

      this.closeResourceModal();
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },

  async editSite(index) {
    this.openResourceModal('site', index);
  },

  async editOfficialSiteTitle() {
    const officialSite = this.currentGame?.resources?.officialSite;
    if (!officialSite?.url) {
      this.showToast('Aucun site officiel à modifier', 'error');
      return;
    }

    const currentTitle = String(officialSite.name || '').trim() || 'Site officiel';
    const nextTitle = prompt('Titre affiché pour le site officiel :', currentTitle);
    if (nextTitle === null) return;

    const trimmedTitle = nextTitle.trim();
    if (!trimmedTitle) {
      this.showToast('Le titre ne peut pas être vide', 'error');
      return;
    }

    try {
      await this.replaceResources({
        ...this.currentGame.resources,
        officialSite: {
          ...officialSite,
          name: trimmedTitle
        }
      }, 'Titre du site officiel mis à jour');
    } catch (error) {
      this.showToast('Erreur lors de la mise à jour du titre officiel', 'error');
    }
  },
  
  async saveOfficialSite() {
    const url = document.getElementById('official-site-url').value.trim();
    const name = document.getElementById('official-site-name').value.trim();
    const isArchipelago = document.getElementById('official-site-archipelago').checked;
    
    if (!url) {
      this.showToast('URL requise', 'error');
      return;
    }
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/official-site`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ url, name: name || 'Site officiel', isArchipelago })
      });
      
      if (!response.ok) throw new Error('Failed to save');
      
      this.showToast('Site officiel enregistré', 'success');
      this.loadGameResources(this.currentGame.id);
      
      // Clear form
      document.getElementById('official-site-url').value = '';
      document.getElementById('official-site-name').value = '';
      document.getElementById('official-site-archipelago').checked = false;
      
    } catch (error) {
      this.showToast('Erreur lors de l\'enregistrement', 'error');
    }
  },
  
  async removeOfficialSite() {
    if (!confirm('Supprimer le site officiel ?')) return;
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ 
          ...this.currentGame.resources,
          officialSite: null 
        })
      });
      
      if (!response.ok) throw new Error('Failed to remove');
      
      this.showToast('Site officiel supprimé', 'success');
      this.loadGameResources(this.currentGame.id);
      
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },
  
  async setAsOfficialSite(siteIndex) {
    const site = this.currentGame.resources.sites[siteIndex];
    if (!site) return;
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/official-site`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ 
          url: site.url, 
          name: site.name || 'Site officiel', 
          isArchipelago: site.isArchipelago || false 
        })
      });
      
      if (!response.ok) throw new Error('Failed to set');
      
      this.showToast('Site officiel défini', 'success');
      this.loadGameResources(this.currentGame.id);
      
    } catch (error) {
      this.showToast('Erreur', 'error');
    }
  },

  async removeSite(index) {
    if (!confirm('Supprimer ce site ?')) return;

    try {
      const currentSites = this.currentGame?.resources?.sites || [];
      const nextSites = currentSites.filter((_, i) => i !== index);

      const removed = currentSites[index];
      const nextResources = {
        ...this.currentGame.resources,
        sites: nextSites
      };

      if (removed?.url && this.currentGame?.resources?.officialSite?.url === removed.url) {
        nextResources.officialSite = null;
      }

      await this.replaceResources(nextResources, 'Site supprimé');
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },
  
  async addTracker() {
    const url = document.getElementById('tracker-url').value.trim();
    const name = document.getElementById('tracker-name').value.trim();
    const description = document.getElementById('tracker-desc').value.trim();
    
    if (!url || !name) {
      this.showToast('URL et nom requis', 'error');
      return;
    }
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/trackers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ url, name, description })
      });
      
      if (!response.ok) throw new Error('Failed to add');
      
      this.showToast('Tracker ajouté', 'success');
      this.loadGameResources(this.currentGame.id);
      
      // Clear form
      document.getElementById('tracker-url').value = '';
      document.getElementById('tracker-name').value = '';
      document.getElementById('tracker-desc').value = '';
      
    } catch (error) {
      this.showToast('Erreur lors de l\'ajout', 'error');
    }
  },
  
  async removeTracker(index) {
    if (!confirm('Supprimer ce tracker ?')) return;
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/trackers/${index}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to remove');
      
      this.showToast('Tracker supprimé', 'success');
      this.loadGameResources(this.currentGame.id);
      
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },

  async editTracker(index) {
    this.openResourceModal('tracker', index);
  },
  
  async addGuide() {
    const url = document.getElementById('guide-url').value.trim();
    const name = document.getElementById('guide-name').value.trim();
    const type = document.getElementById('guide-type').value;
    const description = document.getElementById('guide-desc').value.trim();
    
    if (!url || !name) {
      this.showToast('URL et nom requis', 'error');
      return;
    }
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/guides`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ url, name, type, description })
      });
      
      if (!response.ok) throw new Error('Failed to add');
      
      this.showToast('Guide ajouté', 'success');
      this.loadGameResources(this.currentGame.id);
      
      // Clear form
      document.getElementById('guide-url').value = '';
      document.getElementById('guide-name').value = '';
      document.getElementById('guide-desc').value = '';
      
    } catch (error) {
      this.showToast('Erreur lors de l\'ajout', 'error');
    }
  },
  
  async removeGuide(index) {
    if (!confirm('Supprimer ce guide ?')) return;
    
    try {
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources/guides/${index}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to remove');
      
      this.showToast('Guide supprimé', 'success');
      this.loadGameResources(this.currentGame.id);
      
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },

  async editGuide(index) {
    this.openResourceModal('guide', index);
  },

  async addOtherLink() {
    const url = document.getElementById('other-link-url')?.value.trim();
    const name = document.getElementById('other-link-name')?.value.trim();
    const type = document.getElementById('other-link-type')?.value || 'resource';
    const description = document.getElementById('other-link-desc')?.value.trim();

    if (!url || !name) {
      this.showToast('URL et nom requis', 'error');
      return;
    }

    try {
      const currentOther = this.currentGame.resources.other || [];
      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({
          ...this.currentGame.resources,
          other: [...currentOther, { url, name, type, description, source: 'manual' }]
        })
      });

      if (!response.ok) throw new Error('Failed to add other link');

      this.showToast('Lien ajouté', 'success');
      this.loadGameResources(this.currentGame.id);

      document.getElementById('other-link-url').value = '';
      document.getElementById('other-link-name').value = '';
      document.getElementById('other-link-desc').value = '';
      document.getElementById('other-link-type').value = 'discord';
    } catch (error) {
      this.showToast('Erreur lors de l\'ajout', 'error');
    }
  },

  async removeOtherLink(index) {
    if (!confirm('Supprimer ce lien ?')) return;

    try {
      const currentOther = this.currentGame.resources.other || [];
      const nextOther = currentOther.filter((_, i) => i !== index);

      const response = await fetch(`/api/admin/games/${this.currentGame.id}/resources`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({
          ...this.currentGame.resources,
          other: nextOther
        })
      });

      if (!response.ok) throw new Error('Failed to remove other link');

      this.showToast('Lien supprimé', 'success');
      this.loadGameResources(this.currentGame.id);
    } catch (error) {
      this.showToast('Erreur lors de la suppression', 'error');
    }
  },

  async editOtherLink(index) {
    this.openResourceModal('other', index);
  },
  
  // ==================== MERGE GAMES ====================
  
  showMergeGameModal(gameId) {
    const game = this.games.find(g => g.id === gameId);
    if (!game) {
      this.showToast('Jeu non trouvé', 'error');
      return;
    }
    
    document.getElementById('merge-target-name').textContent = `${game.name} (${gameId})`;
    document.getElementById('merge-target-id').value = gameId;
    document.getElementById('merge-source-id').value = '';
    document.getElementById('merge-preview').style.display = 'none';
    document.getElementById('merge-confirm-btn').disabled = true;
    document.getElementById('merge-modal').style.display = 'flex';
  },
  
  closeMergeModal() {
    document.getElementById('merge-modal').style.display = 'none';
  },
  
  async previewMerge() {
    const targetId = document.getElementById('merge-target-id').value;
    const sourceId = document.getElementById('merge-source-id').value.trim();
    
    if (!sourceId) {
      this.showToast('Veuillez entrer l\'ID du jeu source', 'error');
      return;
    }
    
    if (sourceId === targetId) {
      this.showToast('Impossible de fusionner un jeu avec lui-même', 'error');
      return;
    }
    
    try {
      // Fetch both games
      const [targetResp, sourceResp] = await Promise.all([
        fetch(`/api/admin/games/${targetId}`, { headers: { 'Authorization': `Bearer ${this.token}` } }),
        fetch(`/api/admin/games/${sourceId}`, { headers: { 'Authorization': `Bearer ${this.token}` } })
      ]);
      
      if (!targetResp.ok) throw new Error('Jeu cible non trouvé');
      if (!sourceResp.ok) throw new Error(`Jeu source "${sourceId}" non trouvé`);
      
      const target = await targetResp.json();
      const source = await sourceResp.json();
      
      // Show preview
      const preview = document.getElementById('merge-preview');
      const sourceSites = source.resources?.sites?.length || 0;
      const sourceTrackers = source.resources?.trackers?.length || 0;
      const sourceGuides = source.resources?.guides?.length || 0;
      const sourceOfficialSite = source.resources?.officialSite?.url ? 1 : 0;
      
      const targetSites = target.resources?.sites?.length || 0;
      const targetTrackers = target.resources?.trackers?.length || 0;
      const targetGuides = target.resources?.guides?.length || 0;
      
      preview.innerHTML = `
        <div class="card mt-3">
          <h4 class="card-title">📋 Aperçu de la fusion</h4>
          <p><strong>Source :</strong> ${this.escapeHtml(source.name)} (<code>${this.escapeHtml(sourceId)}</code>)</p>
          <p><strong>Cible :</strong> ${this.escapeHtml(target.name)} (<code>${this.escapeHtml(targetId)}</code>)</p>
          <hr style="border-color: var(--admin-border); margin: 0.75rem 0;">
          <p class="text-muted" style="font-size: 0.875rem;">Ressources qui seront fusionnées :</p>
          <ul style="margin: 0.5rem 0; padding-left: 1.5rem; font-size: 0.875rem;">
            ${sourceOfficialSite ? `<li>Site officiel (sera ajouté si absent dans la cible)</li>` : ''}
            <li>${sourceSites} site(s) → ajoutés aux ${targetSites} existant(s)</li>
            <li>${sourceTrackers} tracker(s) → ajoutés aux ${targetTrackers} existant(s)</li>
            <li>${sourceGuides} guide(s) → ajoutés aux ${targetGuides} existant(s)</li>
          </ul>
          <p class="text-muted" style="font-size: 0.875rem;">
            ⚠️ Le jeu source <strong>${this.escapeHtml(source.name)}</strong> sera <strong>supprimé</strong> après la fusion.
            Les références (tournois, courses) seront mises à jour vers le jeu cible.
          </p>
        </div>
      `;
      preview.style.display = 'block';
      document.getElementById('merge-confirm-btn').disabled = false;
      
    } catch (error) {
      this.showToast(error.message, 'error');
    }
  },
  
  async confirmMerge() {
    const targetId = document.getElementById('merge-target-id').value;
    const sourceId = document.getElementById('merge-source-id').value.trim();
    
    if (!confirm(`⚠️ Êtes-vous sûr de vouloir fusionner "${sourceId}" dans "${targetId}" ?\n\nLe jeu source sera supprimé. Cette action est irréversible.`)) {
      return;
    }
    
    try {
      const response = await fetch(`/api/admin/games/${targetId}/merge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ sourceId })
      });
      
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Échec de la fusion');
      }
      
      const result = await response.json();
      this.showToast(`Fusion réussie ! ${result.mergedResources || ''} ressource(s) fusionnée(s)`, 'success');
      this.closeMergeModal();
      this.loadGames();
      
    } catch (error) {
      console.error('Error merging games:', error);
      this.showToast(error.message, 'error');
    }
  },
  
  async deleteGame(gameId) {
    const game = this.games.find(g => g.id === gameId);
    const gameName = game ? game.name : gameId;
    
    if (!confirm(`⚠️ Êtes-vous sûr de vouloir supprimer le jeu "${gameName}" ?\n\nCette action est irréversible et supprimera toutes les données associées.`)) {
      return;
    }
    
    try {
      const response = await fetch(`/api/admin/games/${gameId}?hard=true`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${this.token}`
        }
      });
      
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Erreur lors de la suppression');
      }
      
      this.showToast(`Jeu "${gameName}" supprimé avec succès`, 'success');
      this.loadGames();
    } catch (error) {
      console.error('Error deleting game:', error);
      this.showToast(error.message, 'error');
    }
  },
  
  // ==================== SYNC ====================
  
  async loadSyncGames() {
    try {
      const response = await fetch('/api/admin/games?limit=5000&fields=light&source=racetime&enabled=true', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load games');
      
      const data = await response.json();
      const select = document.getElementById('sync-racetime-game');
      const current = select.value;
      select.innerHTML = '<option value="">Sélectionner un jeu...</option>' +
        data.games
          .filter(g => g.integrations?.racetime?.gameSlug)
          .map(g => `<option value="${this.escapeHtml(g.id)}" data-slug="${this.escapeHtml(g.integrations.racetime.gameSlug)}">${this.escapeHtml(g.randomizer?.shortName || g.name)} (${this.escapeHtml(g.integrations.racetime.gameSlug)})</option>`)
          .join('');
      select.value = current;
    } catch (error) {
      console.error('Error loading games for sync:', error);
    }
  },

  // Scheduled tasks, refreshed every 30 s while the tab is on screen
  async loadSyncJobs() {
    clearTimeout(this.syncJobsTimer);
    this.syncJobsTimer = setTimeout(() => {
      if (this.currentSection === 'sync' && !document.hidden) this.loadSyncJobs();
    }, 30 * 1000);
    try {
      const response = await fetch('/api/admin/jobs', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      const { jobs } = await response.json();
      this.renderSyncJobs(jobs);
      if (this.syncLogJob) this.refreshSyncLog();
    } catch {
      document.getElementById('sync-jobs-body').innerHTML = '<tr><td colspan="6" class="text-center text-muted">Impossible de lire l\'état des tâches</td></tr>';
    }
  },

  renderSyncJobs(jobs) {
    document.getElementById('sync-jobs-updated').textContent = `Mis à jour à ${new Date().toLocaleTimeString('fr-FR')}`;
    const states = {
      ok: ['success', '✓ ok'],
      running: ['warning', '⏳ en cours'],
      late: ['warning', '⚠️ en retard'],
      error: ['danger', '✗ en échec'],
      unknown: ['muted', '— jamais lancée']
    };
    document.getElementById('sync-jobs-body').innerHTML = jobs.map(job => {
      const [badge, text] = job.state === 'warning' ? ['warning', `⚠️ ${job.warning}`] : states[job.state] || states.unknown;
      const frequency = job.everyMinutes >= 1440 ? 'tous les jours' : `toutes les ${job.everyMinutes} min`;
      const last = job.startedAt
        ? `<span data-tooltip="${this.escapeHtml(this.formatDateTime(job.startedAt))}">${this.formatRelativeTime(job.startedAt)}</span>${job.durationMs ? ` <span class="text-muted">· ${this.formatDuration(job.durationMs)}</span>` : ''}`
        : '<span class="text-muted">-</span>';
      const detail = job.exitCode && job.state !== 'running' && job.state !== 'warning'
        ? `<div class="text-muted table-sub">code ${job.exitCode}${job.consecutiveFailures > 1 ? `, ${job.consecutiveFailures} échecs de suite` : ''}</div>`
        : '';
      return `
        <tr>
          <td><strong>${this.escapeHtml(job.label)}</strong><div class="text-muted table-sub"><code>${this.escapeHtml(job.name)}</code></div></td>
          <td>${frequency}</td>
          <td><span class="badge badge-${badge}">${text}</span>${detail}</td>
          <td>${last}</td>
          <td>${job.nextRunAt ? `${this.formatClock(job.nextRunAt)} <span class="text-muted">(${this.formatUntil(job.nextRunAt)})</span>` : '-'}</td>
          <td class="table-actions">
            <button class="icon-btn" data-click="runJob" data-args="${admin.attrArgs([job.name, job.label])}" ${job.state === 'running' ? 'disabled' : ''} data-tooltip="${job.state === 'running' ? 'Déjà en cours' : 'Lancer maintenant'}" aria-label="Lancer maintenant">▶️</button>
            <button class="icon-btn" data-click="showSyncLog" data-args="${admin.attrArgs([job.name, job.label])}" data-tooltip="Voir le journal" aria-label="Voir le journal">📜</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  async runJob(name, label) {
    if (!confirm(`Lancer « ${label} » maintenant ?`)) return;
    try {
      const response = await fetch(`/api/admin/jobs/${encodeURIComponent(name)}/run`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      this.showToast(`« ${label} » lancée`, 'success');
      this.syncLogJob = { name, label };
      // The status file says "running" once the script has started
      setTimeout(() => this.loadSyncJobs(), 1500);
      this.showSyncLog(name, label);
    } catch {
      this.showToast('Erreur lors du lancement de la tâche', 'error');
    }
  },

  showSyncLog(name, label) {
    this.syncLogJob = { name, label };
    document.getElementById('sync-log-title').textContent = `📜 Journal : ${label}`;
    document.getElementById('sync-log-panel').style.display = '';
    this.refreshSyncLog();
  },

  async refreshSyncLog() {
    if (!this.syncLogJob) return;
    const pre = document.getElementById('sync-log-content');
    try {
      const response = await fetch(`/api/admin/jobs/${encodeURIComponent(this.syncLogJob.name)}/log`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      const { lines } = await response.json();
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
      pre.textContent = lines.length ? lines.join('\n') : 'Journal vide (la tâche n\'a jamais tourné sur ce serveur).';
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    } catch {
      pre.textContent = 'Impossible de lire le journal.';
    }
  },

  closeSyncLog() {
    this.syncLogJob = null;
    document.getElementById('sync-log-panel').style.display = 'none';
  },
  
  async triggerRacetimeSync() {
    const select = document.getElementById('sync-racetime-game');
    const option = select.selectedOptions[0];
    if (!select.value || !option?.dataset.slug) {
      this.showToast('Sélectionnez un jeu', 'error');
      return;
    }
    this.triggerFullResync(select.value, option.dataset.slug);
  },
  
  async triggerFullResync(gameId, racetimeSlug) {
    if (!confirm(`Lancer une resynchronisation complète de toutes les races pour "${gameId}" (slug: ${racetimeSlug}) ?\n\nCela peut prendre plusieurs minutes.`)) {
      return;
    }
    
    try {
      this.showToast(`Resync lancée pour ${gameId}...`, 'info');
      
      const response = await fetch(`/api/admin/sync/racetime/${racetimeSlug}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ maxPages: 99999 })
      });
      
      if (!response.ok) throw new Error('Échec du lancement de la resync');
      
      this.showToast(`Resync complète lancée pour ${gameId} en arrière-plan`, 'success');
      
    } catch (error) {
      console.error('Error triggering full resync:', error);
      this.showToast(`Erreur: ${error.message}`, 'error');
    }
  },

  // ==================== UTILITIES ====================
  
  showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    
    container.appendChild(toast);
    
    setTimeout(() => {
      toast.classList.add('toast-fade-out');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  },
  
  formatNumber(num) {
    return Number(num || 0).toLocaleString('fr-FR');
  },
  
  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  sanitizeExternalUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';

    try {
      const parsed = new URL(raw, window.location.origin);
      if (!/^https?:$/i.test(parsed.protocol)) return '';
      return parsed.href;
    } catch {
      return '';
    }
  },

  sanitizeRacetimeUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';

    try {
      const normalized = raw.includes('://')
        ? new URL(raw)
        : new URL(raw.startsWith('/') ? raw : `/${raw}`, 'https://racetime.gg');

      if (normalized.protocol !== 'https:' || normalized.hostname.toLowerCase() !== 'racetime.gg') {
        return '';
      }

      return normalized.href;
    } catch {
      return '';
    }
  },

  sanitizeTwitchUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';

    if (raw.includes('://')) {
      try {
        const normalized = new URL(raw);
        const hostname = normalized.hostname.toLowerCase().replace(/^www\./, '');
        if (normalized.protocol !== 'https:' || hostname !== 'twitch.tv') {
          return '';
        }
        return normalized.href;
      } catch {
        return '';
      }
    }

    const handle = raw.replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,25}$/.test(handle)) {
      return '';
    }

    return `https://twitch.tv/${handle}`;
  },

  renderExternalLink(url, label, className = 'resource-link', extraAttrs = '') {
    const safeUrl = this.sanitizeExternalUrl(url);
    const safeLabel = this.escapeHtml(label || url || 'Link');
    const classAttr = className ? ` class="${className}"` : '';
    const attrsSuffix = extraAttrs ? ` ${extraAttrs}` : '';
    if (!safeUrl) {
      return `<span${classAttr}${attrsSuffix}>${safeLabel}</span>`;
    }

    return `<a href="${this.escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer"${classAttr}${attrsSuffix}>${safeLabel}</a>`;
  },
  
  capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  },
  
  debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
      const later = () => {
        clearTimeout(timeout);
        func(...args);
      };
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
    };
  },
  
  formatDuration(ms) {
    if (!ms) return '-';
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    if (hours >= 24) return `${Math.floor(hours / 24)}j ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  },
  
  formatDateTime(date) {
    if (!date) return '-';
    const d = new Date(date);
    return d.toLocaleDateString('fr-FR') + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  },
  
  formatRelativeTime(date) {
    if (!date) return '-';
    const now = new Date();
    const diff = now - new Date(date);
    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    
    if (days > 0) return `il y a ${days}j`;
    if (hours > 0) return `il y a ${hours}h`;
    if (minutes > 0) return `il y a ${minutes}m`;
    return 'à l\'instant';
  },
  
  // ==================== PLAYERS ====================
  
  async loadPlayers(page = 1) {
    this.playersPage = page;
    
    try {
      const params = new URLSearchParams({
        page,
        limit: 50,
        search: document.getElementById('players-search')?.value || '',
        filter: document.getElementById('players-filter')?.value || '',
        sort: document.getElementById('players-sort')?.value || ''
      });
      
      const response = await fetch(`/api/admin/players?${params}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Failed to load players');
      
      const data = await response.json();
      this.players = data.players;
      
      this.renderPlayersTable(data.players);
      this.renderPagination(data.pagination, 'players');
      
      // Update stats
      const statsEl = document.getElementById('players-stats');
      if (statsEl && data.stats) {
        statsEl.innerHTML = `
          <div class="stat-mini">
            <span class="stat-mini-value">${this.formatNumber(data.stats.total)}</span>
            <span class="stat-mini-label">Total</span>
          </div>
          <div class="stat-mini">
            <span class="stat-mini-value">${this.formatNumber(data.stats.withTwitch)}</span>
            <span class="stat-mini-label">Avec Twitch</span>
          </div>
          <div class="stat-mini">
            <span class="stat-mini-value">${this.formatNumber(data.stats.withAliases)}</span>
            <span class="stat-mini-label">Avec alias</span>
          </div>
          <div class="stat-mini">
            <span class="stat-mini-value">${this.formatNumber(data.stats.deleted)}</span>
            <span class="stat-mini-label">Comptes supprimés</span>
          </div>
        `;
      }
      
    } catch (error) {
      console.error('Error loading players:', error);
      this.showToast('Erreur lors du chargement des joueurs', 'error');
    }
  },
  
  renderPlayersTable(players) {
    const tbody = document.getElementById('players-table-body');
    if (!tbody) return;
    
    if (players.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="text-center text-muted">Aucun joueur trouvé</td>
        </tr>
      `;
      return;
    }
    
    tbody.innerHTML = players.map(player => `
      <tr>
        <td>
          <span class="player-cell">
            <a href="/players/${encodeURIComponent(player.userId)}" target="_blank" rel="noopener">${this.escapeHtml(player.name)}</a>
            ${player.racetimeDeletedAt ? '<span class="badge badge-danger" data-tooltip="Compte supprimé de racetime.gg">supprimé</span>' : ''}
          </span>
        </td>
        <td>
          ${this.renderExternalLink(this.sanitizeRacetimeUrl(player.racetimeUrl || `/user/${encodeURIComponent(player.userId)}`), '↗ Profil', 'badge badge-success')}
        </td>
        <td>
          ${player.twitch 
            ? this.renderExternalLink(this.sanitizeTwitchUrl(player.twitch), player.twitch, 'badge badge-success') 
            : '<span class="badge badge-muted">-</span>'}
        </td>
        <td>${(player.aliases || []).length
          ? (player.aliases || []).map(a => `<span class="badge badge-muted">${this.escapeHtml(a)}</span>`).join(' ')
          : '<span class="text-muted">-</span>'}</td>
        <td>${this.formatNumber(player.stats?.totalRaces || 0)}</td>
        <td>${this.formatNumber(player.stats?.totalWins || 0)}</td>
        <td class="table-actions">
          <a class="icon-btn" href="/players/${encodeURIComponent(player.userId)}" target="_blank" rel="noopener" data-tooltip="Page publique" aria-label="Page publique">🌐</a>
          <button class="icon-btn" data-click="editPlayer" data-args="${admin.attrArgs([String(player.userId)])}" data-tooltip="Modifier" aria-label="Modifier">✏️</button>
        </td>
      </tr>
    `).join('');
  },
  
  async editPlayer(playerId) {
    try {
      const response = await fetch(`/api/admin/players/${playerId}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) throw new Error('Player not found');
      
      const player = await response.json();
      
      document.getElementById('player-modal-title').textContent = `Modifier: ${player.name}`;
      document.getElementById('player-id').value = player.userId || player._id;
      document.getElementById('player-name').value = player.name || '';
      document.getElementById('player-racetime-url').value = player.racetimeUrl || '';
      document.getElementById('player-racetime-link').href = this.sanitizeRacetimeUrl(player.racetimeUrl || '') || '#';
      document.getElementById('player-twitch').value = player.twitch || '';
      document.getElementById('player-aliases').value = (player.aliases || []).join('\n');
      
      document.getElementById('player-modal').style.display = 'flex';
      
    } catch (error) {
      console.error('Error loading player:', error);
      this.showToast('Erreur lors du chargement du joueur', 'error');
    }
  },
  
  closePlayerModal() {
    document.getElementById('player-modal').style.display = 'none';
  },
  
  async savePlayer() {
    const playerId = document.getElementById('player-id').value;
    const data = {
      twitch: document.getElementById('player-twitch').value,
      aliases: document.getElementById('player-aliases').value.split('\n').map(a => a.trim()).filter(Boolean)
    };
    
    try {
      const response = await fetch(`/api/admin/players/${playerId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify(data)
      });
      
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        this.showToast(err.error || 'Erreur lors de la sauvegarde', 'error');
        return;
      }
      
      this.showToast('Joueur mis à jour', 'success');
      this.closePlayerModal();
      this.loadPlayers(this.playersPage);
      
    } catch (error) {
      console.error('Error saving player:', error);
      this.showToast('Erreur lors de la sauvegarde', 'error');
    }
  },

  // ==================== RACE-MATCH LINKING ====================

  async rlLoadTournaments(page = 1) {
    this.rlTournamentsPage = page;
    try {
      const search = document.getElementById('rl-tournament-search')?.value || '';
      const coverage = document.getElementById('rl-coverage-filter')?.value || '';
      const sort = document.getElementById('rl-sort')?.value || '';
      const params = new URLSearchParams({ page, limit: 15 });
      // Only the latest request renders: an earlier one may answer after it
      const requestId = this.rlTournamentsRequest = (this.rlTournamentsRequest || 0) + 1;
      if (search) params.append('search', search);
      if (coverage) params.append('coverage', coverage);
      if (sort) params.append('sort', sort);

      const response = await fetch(`/api/admin/tournaments?${params}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      if (requestId !== this.rlTournamentsRequest) return;
      this.rlRenderCoverageSummary(data.coverageSummary);
      this.rlRenderTournamentList(data.tournaments, data.pagination);
    } catch (error) {
      console.error('Error loading tournaments:', error);
      this.showToast('Erreur lors du chargement des tournois', 'error');
    }
  },

  // Totals over every tournament raced on racetime.gg, whatever the search
  rlRenderCoverageSummary(summary) {
    const el = document.getElementById('rl-coverage-summary');
    if (!el || !summary) return;
    el.style.display = '';
    el.innerHTML = `
      <div class="rl-stat"><span class="rl-stat-value">${summary.percent ?? '-'} %</span><span class="rl-stat-label">Matchs joués avec course</span></div>
      <div class="rl-stat"><span class="rl-stat-value">${summary.linkedMatches.toLocaleString('fr-FR')} / ${summary.playedMatches.toLocaleString('fr-FR')}</span><span class="rl-stat-label">Matchs</span></div>
      <div class="rl-stat rl-stat-success"><span class="rl-stat-value">${summary.complete}</span><span class="rl-stat-label">Tournois complets</span></div>
      <div class="rl-stat rl-stat-warning"><span class="rl-stat-value">${summary.partial}</span><span class="rl-stat-label">Incomplets</span></div>
      <div class="rl-stat ${summary.orphanRaces ? 'rl-stat-warning' : ''}"><span class="rl-stat-value">${summary.orphanRaces}</span><span class="rl-stat-label">Courses sans match</span></div>
      <div class="rl-stat"><span class="rl-stat-value">${summary.none}</span><span class="rl-stat-label">Sans course</span></div>
    `;
  },

  rlRenderCoverageCell(coverage) {
    if (!coverage || coverage.status === 'empty') return '<span class="text-muted">-</span>';
    if (coverage.status === 'none') return '<span class="badge badge-muted" data-tooltip="Aucune course racetime.gg rattachée">sans course</span>';
    const badge = coverage.status === 'complete' ? 'success' : coverage.percent >= 80 ? 'warning' : 'danger';
    const details = [
      `${coverage.linkedMatches} / ${coverage.playedMatches} matchs joués avec course`,
      coverage.tiebreakRaces ? `${coverage.tiebreakRaces} tie-break(s)` : '',
      coverage.qualifierRaces ? `${coverage.qualifierRaces} course(s) de qualif` : '',
      coverage.orphanRaces ? `${coverage.orphanRaces} course(s) rattachée(s) au tournoi sans match` : ''
    ].filter(Boolean).join('\n');
    return `
      <span class="badge badge-${badge}" data-tooltip="${this.escapeHtml(details)}">${coverage.percent} %</span>
      <span class="text-muted" style="font-size: 0.75rem;">${coverage.linkedMatches}/${coverage.playedMatches}</span>
      ${coverage.orphanRaces ? `<span class="badge badge-danger" data-tooltip="Courses rattachées au tournoi sans match">${coverage.orphanRaces} sans match</span>` : ''}
    `;
  },

  rlRenderTournamentList(tournaments, pagination) {
    const container = document.getElementById('rl-tournament-list');
    if (!tournaments.length) {
      container.innerHTML = '<p class="text-muted">Aucun tournoi trouvé</p>';
      document.getElementById('rl-tournament-pagination').innerHTML = '';
      return;
    }

    container.innerHTML = `
      <div class="table-container">
        <table class="table">
          <thead>
            <tr>
              <th>Tournoi</th>
              <th>Jeu</th>
              <th>Type</th>
              <th>Matchs</th>
              <th>Couverture</th>
              <th>Participants</th>
              <th>Date</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${tournaments.map(t => `
              <tr>
                <td>${this.escapeHtml(t.name)}</td>
                <td>${this.escapeHtml(t.gameName)}</td>
                <td>
                  ${t.isStartgg ? '<span class="badge badge-success">start.gg</span>' : ''}
                  ${t.isChallonge ? '<span class="badge badge-warning">challonge</span>' : ''}
                </td>
                <td>${t.matchesCount || 0}</td>
                <td style="white-space: nowrap;">${this.rlRenderCoverageCell(t.coverage)}</td>
                <td>${t.participantsCount || 0}</td>
                <td>${t.startDate ? new Date(t.startDate).toLocaleDateString('fr-FR') : '-'}</td>
                <td>
                  <button class="btn btn-sm btn-primary" data-click="rlSelectTournament" data-args="${admin.attrArgs([String(t._id)])}">
                    🔗 Gérer
                  </button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;

    // Pagination
    const pagEl = document.getElementById('rl-tournament-pagination');
    if (pagination.pages > 1) {
      let html = '<div class="pagination-buttons">';
      if (pagination.page > 1) html += `<button class="btn btn-sm btn-outline" data-click="rlLoadTournaments" data-args="${admin.attrArgs([pagination.page - 1])}">←</button>`;
      html += `<span class="pagination-info">Page ${pagination.page} / ${pagination.pages} (${pagination.total})</span>`;
      if (pagination.page < pagination.pages) html += `<button class="btn btn-sm btn-outline" data-click="rlLoadTournaments" data-args="${admin.attrArgs([pagination.page + 1])}">→</button>`;
      html += '</div>';
      pagEl.innerHTML = html;
    } else {
      pagEl.innerHTML = pagination.total > 0 ? `<div class="pagination-buttons"><span class="pagination-info">${pagination.total} tournoi(s)</span></div>` : '';
    }
  },

  async rlSelectTournament(tournamentId) {
    try {
      const response = await fetch(`/api/admin/tournaments/${tournamentId}/linking`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      this.rlCurrentTournament = data.tournament;
      this.rlMatches = data.matches;
      this.rlRaces = data.races;
      this.rlPhases = data.phases;
      this.rlStats = data.stats;
      this.rlPhaseFilter = '';
      this.rlLinkFilter = '';

      // Hide tournament list, show detail
      document.getElementById('rl-tournament-list').style.display = 'none';
      document.getElementById('rl-tournament-pagination').style.display = 'none';
      document.getElementById('rl-search-toolbar').style.display = 'none';
      document.getElementById('rl-detail').style.display = 'block';

      // Header
      document.getElementById('rl-tournament-name').textContent = data.tournament.name;
      document.getElementById('rl-tournament-meta').textContent =
        `${data.tournament.gameName || ''} · ${data.tournament.isStartgg ? 'start.gg' : 'Challonge'} · ${data.tournament.startDate ? new Date(data.tournament.startDate).toLocaleDateString('fr-FR') : ''}`;

      // Phase filter
      const filtersBar = document.getElementById('rl-filters');
      const phaseSelect = document.getElementById('rl-phase-select');
      if (data.tournament.isStartgg && data.phases.length > 0) {
        phaseSelect.innerHTML = '<option value="">Toutes les phases</option>' +
          data.phases.map(p => `<option value="${this.escapeHtml(p.name)}">${this.escapeHtml(p.name)}</option>`).join('');
        phaseSelect.style.display = '';
      } else {
        phaseSelect.style.display = 'none';
      }
      filtersBar.style.display = (data.matches.length > 0) ? 'flex' : 'none';

      this.rlRenderStats();
      this.rlRenderMatches();
      this.rlRenderQualifiers();
      this.rlRenderUnlinked();
    } catch (error) {
      console.error('Error loading tournament:', error);
      this.showToast('Erreur lors du chargement du tournoi', 'error');
    }
  },

  rlCloseDetail() {
    document.getElementById('rl-detail').style.display = 'none';
    document.getElementById('rl-tournament-list').style.display = '';
    document.getElementById('rl-tournament-pagination').style.display = '';
    document.getElementById('rl-search-toolbar').style.display = '';
    this.rlCurrentTournament = null;
    this.rlMatches = [];
    this.rlRaces = [];
  },

  rlRenderStats() {
    const s = this.rlStats;
    if (!s) return;
    document.getElementById('rl-stats-bar').innerHTML = `
      <div class="rl-stat"><span class="rl-stat-value">${s.totalMatches}</span><span class="rl-stat-label">Matchs</span></div>
      <div class="rl-stat rl-stat-success"><span class="rl-stat-value">${s.linkedMatches}</span><span class="rl-stat-label">Liés</span></div>
      <div class="rl-stat rl-stat-warning"><span class="rl-stat-value">${s.unlinkedMatches}</span><span class="rl-stat-label">Non liés</span></div>
      <div class="rl-stat"><span class="rl-stat-value">${s.totalRaces}</span><span class="rl-stat-label">Races</span></div>
      <div class="rl-stat rl-stat-success"><span class="rl-stat-value">${s.linkedRaces}</span><span class="rl-stat-label">Races liées</span></div>
      ${s.qualifierRaces > 0 ? `<div class="rl-stat rl-stat-info"><span class="rl-stat-value">${s.qualifierRaces}</span><span class="rl-stat-label">Qualifs</span></div>` : ''}
    `;
  },

  rlFilterByPhase() {
    this.rlPhaseFilter = document.getElementById('rl-phase-select')?.value || '';
    this.rlRenderMatches();
  },

  rlFilterByLinkStatus() {
    this.rlLinkFilter = document.getElementById('rl-link-filter')?.value || '';
    this.rlRenderMatches();
  },

  rlRenderMatches() {
    const container = document.getElementById('rl-matches-list');
    let matches = [...this.rlMatches];

    if (this.rlPhaseFilter) {
      matches = matches.filter(m => m.phase === this.rlPhaseFilter);
    }
    if (this.rlLinkFilter === 'linked') {
      matches = matches.filter(m => m.raceUrl || (m.raceUrls && m.raceUrls.length > 0));
    } else if (this.rlLinkFilter === 'unlinked') {
      matches = matches.filter(m => !m.raceUrl && (!m.raceUrls || m.raceUrls.length === 0));
    }

    document.getElementById('rl-matches-count').textContent = `${matches.length}`;

    if (!matches.length) {
      container.innerHTML = '<p class="text-muted">Aucun match</p>';
      return;
    }

    // Group by phase if available
    const grouped = new Map();
    for (const m of matches) {
      const key = m.phase || 'Matchs';
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(m);
    }

    let html = '';
    for (const [phase, phaseMatches] of grouped) {
      if (grouped.size > 1) {
        html += `<div class="rl-phase-group-title">${this.escapeHtml(phase)}</div>`;
      }
      html += phaseMatches.map(m => {
        const raceUrls = m.raceUrls?.length ? m.raceUrls : (m.raceUrl ? [m.raceUrl] : []);
        const hasRace = raceUrls.length > 0;
        const raceCount = raceUrls.length;
        const scoreInfo = m.linkScore ? `(score: ${m.linkScore})` : '';
        const roundLabel = m.round ? (m.round > 0 ? `R${m.round}` : `L${Math.abs(m.round)}`) : '';
        const groupLabel = m.phaseGroup ? `G${m.phaseGroup}` : '';
        const matchLabel = [groupLabel, roundLabel].filter(Boolean).join(' ');
        const matchId = String(m._id);
        // BO info: if multiple races linked, show BO badge
        const boLabel = raceCount > 1 ? `<span class="badge badge-muted">BO${raceCount}</span>` : '';

        return `
          <div class="rl-match-item ${hasRace ? 'rl-match-linked' : 'rl-match-unlinked'}" data-match-id="${this.escapeHtml(matchId)}">
            <div class="rl-match-main" data-click="rlShowSuggestions" data-args="${admin.attrArgs([String(matchId)])}">
              <div class="rl-match-players">
                <span class="rl-match-label">${matchLabel ? `<code>${this.escapeHtml(matchLabel)}</code>` : ''}</span>
                <strong>${this.escapeHtml(m.player1Name)}</strong> vs <strong>${this.escapeHtml(m.player2Name)}</strong>
                ${m.displayScore ? `<span class="text-muted">${this.escapeHtml(m.displayScore)}</span>` : ''}
                ${boLabel}
              </div>
              <div class="rl-match-status">
                ${hasRace
                  ? `<span class="badge badge-success">✓ ${raceCount} race${raceCount > 1 ? 's' : ''} ${scoreInfo}</span>`
                  : '<span class="badge badge-warning">Non lié</span>'}
              </div>
            </div>
            ${hasRace ? `
              <div class="rl-match-races" id="rl-match-races-${this.escapeHtml(matchId)}" ${raceCount > 1 ? 'data-sortable="true"' : ''}>
                ${raceUrls.map((url, idx) => `
                  <div class="rl-linked-race" draggable="${raceCount > 1 ? 'true' : 'false'}" data-race-url="${this.escapeHtml(url)}" data-match-id="${this.escapeHtml(matchId)}" data-index="${idx}">
                    ${raceCount > 1 ? `<span class="rl-race-order" data-tooltip="Manche">⠿ ${idx + 1}</span>` : ''}
                    ${this.renderExternalLink(this.sanitizeRacetimeUrl(url), url, 'rl-race-link')}
                    <button class="icon-btn icon-btn-danger" data-click="rlUnlinkRace" data-args="${admin.attrArgs([String(url)])}" data-stop data-tooltip="Délier la course" aria-label="Délier la course">✖️</button>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    container.innerHTML = html;

    // Attach drag-and-drop for BO match races
    this.rlInitDragAndDrop();
  },

  /** Initialize drag-and-drop for BO race reordering
   * @param {Element|Document} [scope=document] - root to search for sortable containers
   */
  rlInitDragAndDrop(scope = document) {
    const sortableContainers = scope.querySelectorAll('[data-sortable="true"]');
    sortableContainers.forEach(container => {
      const items = container.querySelectorAll('.rl-linked-race[draggable="true"]');
      let dragItem = null;

      items.forEach(item => {
        item.addEventListener('dragstart', (e) => {
          dragItem = item;
          item.classList.add('rl-dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', item.dataset.raceUrl);
        });

        item.addEventListener('dragend', () => {
          item.classList.remove('rl-dragging');
          dragItem = null;
          // Remove all drag-over styles
          container.querySelectorAll('.rl-linked-race').forEach(el => el.classList.remove('rl-drag-over'));
        });

        item.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dragItem && item !== dragItem) {
            item.classList.add('rl-drag-over');
          }
        });

        item.addEventListener('dragleave', () => {
          item.classList.remove('rl-drag-over');
        });

        item.addEventListener('drop', (e) => {
          e.preventDefault();
          item.classList.remove('rl-drag-over');
          if (!dragItem || item === dragItem) return;

          // Reorder: insert dragged before or after target
          const allItems = [...container.querySelectorAll('.rl-linked-race')];
          const fromIdx = allItems.indexOf(dragItem);
          const toIdx = allItems.indexOf(item);

          if (fromIdx < toIdx) {
            container.insertBefore(dragItem, item.nextSibling);
          } else {
            container.insertBefore(dragItem, item);
          }

          // Update order numbers
          container.querySelectorAll('.rl-linked-race').forEach((el, i) => {
            const orderSpan = el.querySelector('.rl-race-order');
            if (orderSpan) orderSpan.textContent = `⠿ ${i + 1}`;
            el.dataset.index = i;
          });

          // Save new order
          const matchId = dragItem.dataset.matchId || container.id.replace('rl-match-races-', '');
          const newOrder = [...container.querySelectorAll('.rl-linked-race')].map(el => el.dataset.raceUrl);
          admin.rlSaveRaceOrder(matchId, newOrder);
        });
      });
    });
  },

  /** Save new race order for a BO match */
  async rlSaveRaceOrder(matchId, raceUrls) {
    if (!this.rlCurrentTournament) return;
    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/reorder-races`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ matchId, raceUrls })
      });
      if (!response.ok) throw new Error('Failed');
      // Update local state so re-renders keep the new order
      const matchIdx = this.rlMatches.findIndex(m => String(m._id) === String(matchId));
      if (matchIdx >= 0) {
        this.rlMatches[matchIdx].raceUrls = [...raceUrls];
        this.rlMatches[matchIdx].raceUrl = raceUrls[0] || null;
      }
      this.showToast('Ordre des manches mis à jour', 'success');
    } catch (error) {
      console.error('Error saving race order:', error);
      this.showToast('Erreur lors de la mise à jour de l\'ordre', 'error');
    }
  },

  /** Render qualifier races section */
  rlRenderQualifiers() {
    const qualifiers = this.rlRaces.filter(r => r.isQualifier);
    const section = document.getElementById('rl-qualifiers-section');
    const list = document.getElementById('rl-qualifiers-list');
    const count = document.getElementById('rl-qualifiers-count');

    // Always show the section so users know it exists
    section.style.display = 'block';
    count.textContent = `${qualifiers.length}`;

    // Default to collapsed
    if (!section.dataset.initialized) {
      section.dataset.initialized = 'true';
      list.style.display = 'none';
      section.classList.add('rl-collapsed');
    }

    if (!qualifiers.length) {
      list.innerHTML = '<p class="text-muted" style="padding: 0.5rem 1rem;">Aucune race de qualification pour ce tournoi.</p>';
      return;
    }

    list.innerHTML = qualifiers.map(r => `
      <div class="rl-race-item rl-race-qualifier">
        <div class="rl-race-main">
          <div class="rl-race-info">
            ${this.renderExternalLink(this.sanitizeRacetimeUrl(r.url), r.label || r.url, 'rl-race-link')}
            <span class="text-muted">${r.entrantCount} entrant${r.entrantCount > 1 ? 's' : ''}</span>
            ${r.entrantNames.length ? `<span class="text-muted">· ${r.entrantNames.slice(0, 3).map(n => this.escapeHtml(n)).join(', ')}</span>` : ''}
          </div>
          <div class="rl-race-meta">
            <span class="badge badge-muted">🏅 Qualification</span>
            ${r.startedAt ? `<span class="text-muted">${new Date(r.startedAt).toLocaleDateString('fr-FR')}</span>` : ''}
          </div>
        </div>
        <div class="rl-race-actions">
          <button class="icon-btn icon-btn-danger" data-click="rlUnlinkRace" data-args="${admin.attrArgs([String(r.url)])}" data-tooltip="Retirer des qualifications" aria-label="Retirer des qualifications">✖️</button>
        </div>
      </div>
    `).join('');
  },

  /** Render unlinked races section */
  rlRenderUnlinked() {
    // Only show races attached to this tournament (not nearby candidates) as unlinked
    const unlinked = this.rlRaces.filter(r => !r.isLinked && !r.isQualifier && r.isAttached);
    const section = document.getElementById('rl-unlinked-section');
    const list = document.getElementById('rl-unlinked-list');
    const count = document.getElementById('rl-unlinked-count');

    if (!unlinked.length) {
      section.style.display = 'none';
      return;
    }

    section.style.display = 'block';
    count.textContent = `${unlinked.length}`;

    // Default to collapsed
    if (!section.dataset.initialized) {
      section.dataset.initialized = 'true';
      list.style.display = 'none';
      section.classList.add('rl-collapsed');
    }

    list.innerHTML = unlinked.map(r => {
      const statusBadge = r.status && r.status !== 'finished'
        ? `<span class="badge ${r.status === 'in_progress' ? 'badge-success' : 'badge-muted'}">${this.escapeHtml(r.status)}</span>`
        : '';
      return `
      <div class="rl-race-item rl-race-unlinked">
        <div class="rl-race-main">
          <div class="rl-race-info">
            ${this.renderExternalLink(this.sanitizeRacetimeUrl(r.url), r.label || r.url, 'rl-race-link')}
            <span class="text-muted">${r.entrantCount} entrant${r.entrantCount > 1 ? 's' : ''}</span>
            ${r.entrantNames.length ? `<span class="text-muted">· ${r.entrantNames.slice(0, 2).map(n => this.escapeHtml(n)).join(' vs ')}</span>` : ''}
          </div>
          <div class="rl-race-meta">
            ${statusBadge}
            <span class="badge badge-warning">Non liée</span>
            ${r.startedAt ? `<span class="text-muted">${new Date(r.startedAt).toLocaleDateString('fr-FR')}</span>` : ''}
          </div>
        </div>
        <div class="rl-race-actions">
          <button class="icon-btn" data-click="rlMarkAsQualifier" data-args="${admin.attrArgs([String(r.url)])}" data-tooltip="Marquer comme qualification" aria-label="Marquer comme qualification">🏅</button>
        </div>
      </div>
    `}).join('');
  },

  /** Toggle collapsible section */
  rlToggleSection(sectionId) {
    const section = document.getElementById(sectionId);
    if (!section) return;
    const list = section.querySelector('.rl-items-list');
    const desc = section.querySelector('.rl-section-desc');
    if (!list) return;
    const isCollapsed = section.classList.toggle('rl-collapsed');
    list.style.display = isCollapsed ? 'none' : '';
    if (desc) desc.style.display = isCollapsed ? 'none' : '';
  },

  /** Show qualifier add modal */
  rlShowAddQualifier() {
    const modal = document.getElementById('rl-qualifier-modal');
    modal.style.display = 'flex';
    document.getElementById('rl-qualifier-url').value = '';

    // Show unlinked races as pick list
    const unlinked = this.rlRaces.filter(r => !r.isLinked && !r.isQualifier);
    const list = document.getElementById('rl-qualifier-unlinked-list');
    if (!unlinked.length) {
      list.innerHTML = '<p class="text-muted">Toutes les races sont déjà associées.</p>';
    } else {
      list.innerHTML = unlinked.map(r => `
        <div class="rl-qualifier-pick" data-click="rlPickQualifier" data-args="${admin.attrArgs([String(r.url)])}">
          <span>${this.escapeHtml(r.label || r.url)}</span>
          <span class="text-muted">${r.entrantCount} entrant${r.entrantCount > 1 ? 's' : ''} ${r.startedAt ? '· ' + new Date(r.startedAt).toLocaleDateString('fr-FR') : ''}</span>
        </div>
      `).join('');
    }
  },

  rlPickQualifier(url) {
    document.getElementById('rl-qualifier-url').value = url;
  },

  rlCloseQualifierModal() {
    document.getElementById('rl-qualifier-modal').style.display = 'none';
  },

  async rlConfirmAddQualifier() {
    const url = document.getElementById('rl-qualifier-url').value.trim();
    if (!url) {
      this.showToast('URL requise', 'error');
      return;
    }
    await this.rlMarkAsQualifier(url);
    this.rlCloseQualifierModal();
  },

  async rlShowSuggestions(matchId) {
    this.rlCurrentMatchId = matchId;
    const panel = document.getElementById('rl-suggestion-panel');
    const listEl = document.getElementById('rl-suggestions-list');
    const infoEl = document.getElementById('rl-suggestion-match-info');

    // Show modal
    panel.style.display = 'flex';
    listEl.innerHTML = '<p class="text-muted">Chargement des suggestions...</p>';

    // Find match info
    const match = this.rlMatches.find(m => String(m._id) === matchId);
    if (match) {
      const roundLabel = match.round ? (match.round > 0 ? `Round ${match.round}` : `Losers R${Math.abs(match.round)}`) : '';
      infoEl.innerHTML = `
        <div class="rl-suggestion-match-detail">
          <strong>${this.escapeHtml(match.player1Name)}</strong> vs <strong>${this.escapeHtml(match.player2Name)}</strong>
          ${match.phase ? ` · ${this.escapeHtml(match.phase)}` : ''}
          ${roundLabel ? ` · ${roundLabel}` : ''}
          ${match.displayScore ? ` · ${this.escapeHtml(match.displayScore)}` : ''}
        </div>
      `;
    }

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/suggestions/${matchId}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      this.rlRenderSuggestions(data);
    } catch (error) {
      console.error('Error loading suggestions:', error);
      listEl.innerHTML = '<p class="text-muted">Erreur lors du chargement des suggestions</p>';
    }
  },

  rlRenderSuggestions(data) {
    const listEl = document.getElementById('rl-suggestions-list');
    const matchId = this.rlCurrentMatchId;

    // Get the raceUrls already linked to THIS match (in their saved order)
    const match = this.rlMatches.find(m => String(m._id) === matchId);
    const linkedUrls = match
      ? (match.raceUrls?.length ? match.raceUrls : (match.raceUrl ? [match.raceUrl] : []))
      : [];
    const linkedSet = new Set(linkedUrls);
    const isBo = linkedUrls.length > 1;

    // Separate suggestions: linked-to-THIS-match vs unlinked suggestions
    const linkedSuggestions = linkedUrls
      .map(url => data.suggestions.find(s => s.raceUrl === url))
      .filter(Boolean);
    const unlinkedSuggestions = data.suggestions.filter(s => !linkedSet.has(s.raceUrl));

    let html = '';

    // Section 1: races already linked to this match (in manche order, draggable if BO)
    if (linkedSuggestions.length > 0) {
      const sortableAttr = isBo ? 'data-sortable="true"' : '';
      html += `
        <div class="rl-match-races rl-suggestion-linked-section" id="rl-match-races-modal-${this.escapeHtml(String(matchId))}" data-match-id="${this.escapeHtml(String(matchId))}" ${sortableAttr}>
          ${linkedSuggestions.map((s, idx) => `
            <div class="rl-linked-race" draggable="${isBo ? 'true' : 'false'}"
                 data-race-url="${this.escapeHtml(s.raceUrl)}" data-match-id="${this.escapeHtml(String(matchId))}" data-index="${idx}">
              <span class="rl-race-order" data-tooltip="Manche">⠿ ${idx + 1}</span>
              <div class="rl-suggestion-info" style="flex:1;">
                <div class="rl-suggestion-label">${this.escapeHtml(s.label)}</div>
                <div class="rl-suggestion-details">
                  ${s.entrantNames.length ? `<span>${s.entrantNames.slice(0, 2).map(n => this.escapeHtml(n)).join(' vs ')}</span>` : ''}
                  ${s.startedAt ? `<span>· ${new Date(s.startedAt).toLocaleDateString('fr-FR')}</span>` : ''}
                  ${this.renderExternalLink(this.sanitizeRacetimeUrl(s.raceUrl), s.raceUrl, 'rl-race-link', 'style="font-size:0.8rem;"')}
                </div>
              </div>
              <button class="icon-btn icon-btn-danger" data-click="rlUnlinkRace" data-args="${admin.attrArgs([String(s.raceUrl)])}" data-stop data-tooltip="Délier la course" aria-label="Délier la course">✖️</button>
            </div>
          `).join('')}
        </div>
      `;
    }

    // Section 2: unlinked suggestions
    if (unlinkedSuggestions.length > 0) {
      const maxScore = unlinkedSuggestions[0]?.score || 1;
      html += unlinkedSuggestions.map((s, i) => {
        const barWidth = Math.min(100, Math.round((s.score / maxScore) * 100));
        const scoreClass = s.score >= 500 ? 'rl-score-high' : s.score >= 300 ? 'rl-score-medium' : 'rl-score-low';
        return `
          <div class="rl-suggestion-item ${s.isAlreadyLinked ? 'rl-suggestion-linked' : ''}">
            <div class="rl-suggestion-rank">#${i + 1}</div>
            <div class="rl-suggestion-info">
              <div class="rl-suggestion-label">${this.escapeHtml(s.label)}</div>
              <div class="rl-suggestion-details">
                <span>${s.entrantCount} entrant${s.entrantCount > 1 ? 's' : ''}</span>
                ${s.entrantNames.length ? `<span>· ${s.entrantNames.slice(0, 2).map(n => this.escapeHtml(n)).join(' vs ')}</span>` : ''}
                ${s.startedAt ? `<span>· ${new Date(s.startedAt).toLocaleDateString('fr-FR')}</span>` : ''}
                ${s.isAlreadyLinked ? '<span class="badge badge-muted">Déjà liée</span>' : ''}
              </div>
              <div class="rl-score-bar-container">
                <div class="rl-score-bar ${scoreClass}" style="width: ${barWidth}%"></div>
              </div>
            </div>
            <div class="rl-suggestion-score">
              <span class="rl-score-value ${scoreClass}">${s.score}</span>
            </div>
            <div class="rl-suggestion-actions">
              <button class="btn btn-sm btn-primary" data-click="rlLinkRace" data-args="${admin.attrArgs([String(s.raceUrl), String(String(this.rlCurrentMatchId))])}">
                Lier
              </button>
            </div>
          </div>
        `;
      }).join('');
    }

    if (!html) {
      listEl.innerHTML = '<p class="text-muted">Aucune suggestion trouvée. Utilisez le lien manuel ci-dessous.</p>';
      return;
    }

    listEl.innerHTML = html;

    // Init drag-and-drop for BO reorder inside the modal only (avoids duplicate listeners on main panel)
    if (isBo && linkedSuggestions.length > 1) {
      this.rlInitDragAndDrop(document.getElementById('rl-suggestion-panel'));
    }
  },

  rlCloseSuggestions() {
    document.getElementById('rl-suggestion-panel').style.display = 'none';
    this.rlCurrentMatchId = null;
  },

  async rlLinkRace(raceUrl, matchId) {
    if (!this.rlCurrentTournament) return;

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/link-race`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ raceUrl, matchId })
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Failed');
      }

      this.showToast('Race liée avec succès', 'success');

      // Reload tournament data
      await this.rlSelectTournament(this.rlCurrentTournament._id);

      // If the suggestion modal is open, refresh it with updated data
      if (document.getElementById('rl-suggestion-panel').style.display === 'flex') {
        this.rlCurrentMatchId = matchId;
        await this.rlShowSuggestions(matchId);
      }
    } catch (error) {
      console.error('Error linking race:', error);
      this.showToast(`Erreur: ${error.message}`, 'error');
    }
  },

  async rlUnlinkRace(raceUrl) {
    if (!this.rlCurrentTournament) return;
    if (!confirm(`Délier la race ${raceUrl} ?`)) return;

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/unlink-race`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ raceUrl })
      });

      if (!response.ok) throw new Error('Failed');

      this.showToast('Race déliée', 'success');
      const savedMatchId = this.rlCurrentMatchId;
      await this.rlSelectTournament(this.rlCurrentTournament._id);

      // If the suggestion modal is open, refresh it with updated data
      if (savedMatchId && document.getElementById('rl-suggestion-panel').style.display === 'flex') {
        this.rlCurrentMatchId = savedMatchId;
        await this.rlShowSuggestions(savedMatchId);
      }
    } catch (error) {
      console.error('Error unlinking race:', error);
      this.showToast('Erreur lors du déliage', 'error');
    }
  },

  async rlMarkAsQualifier(raceUrl) {
    if (!this.rlCurrentTournament) return;

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/link-race`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ raceUrl, isQualifier: true })
      });

      if (!response.ok) throw new Error('Failed');

      this.showToast('Race marquée comme qualification', 'success');
      await this.rlSelectTournament(this.rlCurrentTournament._id);
    } catch (error) {
      console.error('Error marking as qualifier:', error);
      this.showToast('Erreur', 'error');
    }
  },

  async rlManualLink() {
    let raceUrl = document.getElementById('rl-manual-race-url')?.value.trim();
    if (!raceUrl || !this.rlCurrentMatchId || !this.rlCurrentTournament) {
      this.showToast('URL de race requise', 'error');
      return;
    }

    // Normalize: accept full racetime.gg URLs or just the path
    if (raceUrl.includes('racetime.gg')) {
      try {
        raceUrl = new URL(raceUrl).pathname;
      } catch { /* keep as-is */ }
    }

    await this.rlLinkRace(raceUrl, this.rlCurrentMatchId);
    document.getElementById('rl-manual-race-url').value = '';
  },

  // ==================== QUALIFIER DETECTION ====================

  rlShowDetectQualifiers() {
    if (!this.rlCurrentTournament) return;
    document.getElementById('rl-qualifier-detect-modal').style.display = 'flex';
    document.getElementById('rl-qualifier-detect-racetime').checked = false;
    this.rlDetectQualifiers();
  },

  async rlDetectQualifiers() {
    if (!this.rlCurrentTournament) return;

    const list = document.getElementById('rl-qualifier-detect-list');
    const summary = document.getElementById('rl-qualifier-detect-summary');
    const confirmBtn = document.getElementById('rl-qualifier-detect-confirm');
    const selectAll = document.getElementById('rl-qualifier-detect-select-all');
    const racetime = document.getElementById('rl-qualifier-detect-racetime').checked;

    list.innerHTML = `<p class="text-muted">${racetime ? 'Recherche dans la base et sur racetime.gg (environ 1 min)...' : 'Recherche en cours...'}</p>`;
    confirmBtn.disabled = true;
    selectAll.checked = false;
    summary.textContent = '';
    this.rlQualifierProposals = null;

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/qualifiers-preview${racetime ? '?racetime=1' : ''}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      this.rlQualifierProposals = data.proposals;
      const alreadyText = data.alreadyAttached ? `, ${data.alreadyAttached} déjà ajoutée(s)` : '';

      if (!data.proposals.length) {
        list.innerHTML = '<p class="text-muted">Aucune nouvelle race de qualification trouvée.</p>';
        summary.textContent = alreadyText.replace(/^, /, '');
        return;
      }

      const missing = data.proposals.filter(p => !p.inDatabase).length;
      summary.textContent = `${data.proposals.length} race(s) trouvée(s)${missing ? ` dont ${missing} à importer` : ''}${alreadyText}`;

      list.innerHTML = data.proposals.map((p, i) => `
        <div class="rl-autolink-item">
          <label class="rl-autolink-check">
            <input type="checkbox" class="form-checkbox rl-qualifier-detect-cb" data-index="${i}" checked data-change="rlDetectQualifiersUpdateCount">
          </label>
          <div class="rl-autolink-info">
            <div class="rl-autolink-race">
              ${this.renderExternalLink(this.sanitizeRacetimeUrl(p.raceUrl), p.raceLabel || p.raceUrl, 'rl-race-link')}
              ${p.raceEntrants != null ? `<span class="text-muted">${p.raceEntrants} entrant${p.raceEntrants > 1 ? 's' : ''}</span>` : ''}
            </div>
            <div class="rl-autolink-match">
              ${p.startedAt ? `<span class="text-muted">${new Date(p.startedAt).toLocaleDateString('fr-FR')}</span>` : ''}
              ${p.goal ? `<span class="text-muted">${this.escapeHtml(p.goal)}</span>` : ''}
              <span class="badge ${p.matchType === 'named' ? 'badge-success' : 'badge-muted'}" data-tooltip="${p.matchType === 'named' ? 'Le titre nomme ce tournoi' : 'Titre générique, joué avant le tournoi'}">${p.matchType === 'named' ? 'Nommée' : 'Générique'}</span>
              ${!p.inDatabase ? '<span class="badge badge-warning">À importer</span>' : ''}
              ${p.attached ? '<span class="badge badge-muted">Déjà rattachée</span>' : ''}
            </div>
          </div>
        </div>
      `).join('');

      selectAll.checked = true;
      this.rlDetectQualifiersUpdateCount();
    } catch (error) {
      console.error('Error detecting qualifiers:', error);
      list.innerHTML = '<p class="text-muted">Erreur lors de la recherche</p>';
    }
  },

  rlDetectQualifiersUpdateCount() {
    const checked = document.querySelectorAll('.rl-qualifier-detect-cb:checked').length;
    const confirmBtn = document.getElementById('rl-qualifier-detect-confirm');
    confirmBtn.disabled = checked === 0;
    confirmBtn.textContent = `🏅 Ajouter ${checked} qualification${checked > 1 ? 's' : ''}`;
  },

  rlDetectQualifiersToggleAll(checked) {
    document.querySelectorAll('.rl-qualifier-detect-cb').forEach(cb => { cb.checked = checked; });
    this.rlDetectQualifiersUpdateCount();
  },

  rlCloseDetectQualifiers() {
    document.getElementById('rl-qualifier-detect-modal').style.display = 'none';
    this.rlQualifierProposals = null;
  },

  async rlConfirmDetectQualifiers() {
    if (!this.rlCurrentTournament || !this.rlQualifierProposals) return;

    const raceUrls = [...document.querySelectorAll('.rl-qualifier-detect-cb:checked')]
      .map(cb => this.rlQualifierProposals[parseInt(cb.dataset.index)]?.raceUrl)
      .filter(Boolean);
    if (!raceUrls.length) return;

    const confirmBtn = document.getElementById('rl-qualifier-detect-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = '⏳ Ajout en cours...';

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/qualifiers-confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ raceUrls })
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      const importedText = data.imported ? ` (${data.imported} importée(s) depuis racetime.gg)` : '';
      this.showToast(`${data.attached} qualification(s) ajoutée(s)${importedText}`, data.errors.length ? 'error' : 'success');
      if (data.errors.length) console.warn('Qualifier errors:', data.errors);
      this.rlCloseDetectQualifiers();
      await this.rlSelectTournament(this.rlCurrentTournament._id);
    } catch (error) {
      console.error('Error adding qualifiers:', error);
      this.showToast('Erreur lors de l\'ajout', 'error');
      this.rlDetectQualifiersUpdateCount();
    }
  },

  // ==================== AUTO-LINK PREVIEW ====================

  async rlAutoLinkPreview() {
    if (!this.rlCurrentTournament) return;

    const modal = document.getElementById('rl-autolink-modal');
    const list = document.getElementById('rl-autolink-list');
    const summary = document.getElementById('rl-autolink-summary');
    const confirmBtn = document.getElementById('rl-autolink-confirm');
    const selectAll = document.getElementById('rl-autolink-select-all');

    modal.style.display = 'flex';
    list.innerHTML = '<p class="text-muted">Calcul des suggestions en cours...</p>';
    confirmBtn.disabled = true;
    selectAll.checked = false;
    summary.textContent = '';

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/auto-link-preview`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      this.rlAutoLinkData = data.proposals;

      if (!data.proposals.length) {
        list.innerHTML = '<p class="text-muted">Aucune association possible trouvée.</p>';
        summary.textContent = `${data.skipped} race(s) ignorée(s)`;
        return;
      }

      summary.textContent = `${data.proposals.length} association(s) proposée(s), ${data.skipped} ignorée(s)`;

      list.innerHTML = data.proposals.map((p, i) => {
        const scoreClass = p.score >= 500 ? 'rl-score-high' : p.score >= 300 ? 'rl-score-medium' : 'rl-score-low';
        return `
          <div class="rl-autolink-item" data-index="${i}">
            <label class="rl-autolink-check">
              <input type="checkbox" class="form-checkbox rl-autolink-cb" data-index="${i}" checked data-change="rlAutoLinkUpdateCount">
            </label>
            <div class="rl-autolink-info">
              <div class="rl-autolink-race">
                <strong>${this.escapeHtml(p.raceLabel)}</strong>
                <span class="text-muted">${p.raceEntrants} entrant${p.raceEntrants > 1 ? 's' : ''}</span>
              </div>
              <div class="rl-autolink-arrow">→</div>
              <div class="rl-autolink-match">
                <strong>${this.escapeHtml(p.matchPlayers)}</strong>
                ${p.matchPhase ? `<span class="text-muted">${this.escapeHtml(p.matchPhase)}</span>` : ''}
                ${p.matchRound ? `<code>${p.matchRound > 0 ? 'R' + p.matchRound : 'L' + Math.abs(p.matchRound)}</code>` : ''}
                ${p.replacesRaceUrl ? `<span class="text-muted">remplace ${this.escapeHtml(p.replacesRaceUrl)}</span>` : ''}
              </div>
            </div>
            <div class="rl-autolink-score">
              <span class="rl-score-value ${scoreClass}">${p.score}</span>
            </div>
          </div>
        `;
      }).join('');

      selectAll.checked = true;
      this.rlAutoLinkUpdateCount();
    } catch (error) {
      console.error('Error loading auto-link preview:', error);
      list.innerHTML = '<p class="text-muted">Erreur lors du calcul</p>';
    }
  },

  rlAutoLinkUpdateCount() {
    const checked = document.querySelectorAll('.rl-autolink-cb:checked').length;
    const confirmBtn = document.getElementById('rl-autolink-confirm');
    confirmBtn.disabled = checked === 0;
    confirmBtn.textContent = `✅ Valider ${checked} association${checked > 1 ? 's' : ''}`;
  },

  rlAutoLinkToggleAll(checked) {
    document.querySelectorAll('.rl-autolink-cb').forEach(cb => { cb.checked = checked; });
    this.rlAutoLinkUpdateCount();
  },

  rlCloseAutoLinkModal() {
    document.getElementById('rl-autolink-modal').style.display = 'none';
    this.rlAutoLinkData = null;
  },

  async rlConfirmAutoLink() {
    if (!this.rlCurrentTournament || !this.rlAutoLinkData) return;

    // Get selected items
    const checkboxes = document.querySelectorAll('.rl-autolink-cb:checked');
    const selected = [...checkboxes].map(cb => {
      const idx = parseInt(cb.dataset.index);
      return this.rlAutoLinkData[idx];
    }).filter(Boolean);

    if (!selected.length) return;

    const confirmBtn = document.getElementById('rl-autolink-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = '⏳ Liaison en cours...';

    try {
      const response = await fetch(`/api/admin/tournaments/${this.rlCurrentTournament._id}/auto-link-confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({ proposals: selected })
      });

      if (!response.ok) throw new Error('Failed');

      const data = await response.json();
      this.showToast(`${data.linked} race(s) liée(s) avec succès`, 'success');
      this.rlCloseAutoLinkModal();
      await this.rlSelectTournament(this.rlCurrentTournament._id);
    } catch (error) {
      console.error('Error confirming auto-link:', error);
      this.showToast('Erreur lors de la liaison', 'error');
      confirmBtn.disabled = false;
      confirmBtn.textContent = '✅ Valider les associations sélectionnées';
    }
  },

  // ==================== STATISTICS ====================
  
  // ==================== AUDIENCE ====================

  async loadAudience() {
    const container = document.getElementById('audience-content');
    const days = document.getElementById('audience-days').value;
    this.loadSearchConsole(days);
    try {
      const response = await fetch(`/api/admin/audience?days=${encodeURIComponent(days)}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      this.renderAudience(await response.json());
    } catch (error) {
      console.error('Error loading audience:', error);
      container.innerHTML = '<div class="alert alert-danger"><span class="alert-icon">⚠️</span><span class="alert-text">Impossible de charger l’audience</span></div>';
    }
  },

  renderAudience(data) {
    const container = document.getElementById('audience-content');
    const { current, previous, outbound } = data;
    if (!data.firstViewAt) {
      container.innerHTML = '<p class="text-muted">Aucune visite enregistrée pour l’instant.</p>';
      document.getElementById('audience-details').innerHTML = '';
      return;
    }
    const PAGE_LABELS = {
      index: 'Accueil', games: 'Liste des jeux', 'game-detail': 'Fiche d’un jeu',
      races: 'Liste des courses', 'race-detail': 'Fiche d’une course',
      tournaments: 'Liste des tournois', 'tournament-detail': 'Fiche d’un tournoi',
      players: 'Liste des joueurs', 'player-detail': 'Fiche d’un joueur',
      streams: 'Streams', resources: 'Ressources', about: 'À propos', terms: 'Mentions',
      search: 'Recherche', 'compare-players': 'Comparaison de joueurs'
    };
    const LANG_LABELS = { en: '🇬🇧 Anglais', fr: '🇫🇷 Français', es: '🇪🇸 Espagnol', de: '🇩🇪 Allemand', it: '🇮🇹 Italien', pt: '🇧🇷 Portugais' };
    const DEVICE_LABELS = { desktop: '🖥️ Ordinateur', mobile: '📱 Mobile', tablet: '📲 Tablette' };
    const percent = (part, whole) => whole ? Math.round(100 * part / whole) : 0;
    const change = (now, before) => {
      if (!before) return '';
      const delta = Math.round(100 * (now - before) / before);
      return `${delta > 0 ? '+' : ''}${delta} % par rapport à la période précédente`;
    };
    const rows = (list, label) => list.map(r => ({ label: label(r.key), value: r.visits }));
    const pageLink = path => `<a href="${this.escapeHtml(path)}" target="_blank" rel="noopener">${this.escapeHtml(path)}</a>`;
    const dateLabel = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });

    container.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-icon">🟢</div><div>
          <div class="stat-value">${this.formatNumber(data.liveVisitors)}</div><div class="stat-label">En ce moment</div>
          <div class="stat-sub">visiteurs ces 5 dernières minutes</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">👀</div><div>
          <div class="stat-value">${this.formatNumber(current.visits)}</div><div class="stat-label">Visites</div>
          <div class="stat-sub">${change(current.visits, previous.visits)}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">📄</div><div>
          <div class="stat-value">${this.formatNumber(current.views)}</div><div class="stat-label">Pages vues</div>
          <div class="stat-sub">${current.visits ? (current.views / current.visits).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : 0} par visite</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">↩️</div><div>
          <div class="stat-value">${percent(current.bounces, current.visits)} %</div><div class="stat-label">Visites d’une seule page</div>
          ${outbound ? `<div class="stat-sub">dont ${percent(outbound.bouncesFollowed, outbound.bounces)} % ont suivi un lien vers un autre site</div>` : ''}
        </div></div>
      </div>

      <div class="card mt-4">
        <h3 class="card-title">📅 Visites par jour</h3>
        ${this.renderAudienceDays(data)}
        <p class="text-muted audience-note">Mesure sans cookie depuis le ${new Date(data.firstViewAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}. Une visite = un visiteur sur une journée  ; robots et navigateurs de l’admin exclus, même déconnectés.</p>
      </div>`;

    document.getElementById('audience-details').innerHTML = `
      <div class="section-header mt-4">
        <h2 class="section-title">👥 Détail des visites</h2>
      </div>
      <div class="stats-columns">
        <div class="card">
          <h3 class="card-title">🔝 Pages les plus visitées</h3>
          ${data.pages.length ? this.renderBars(data.pages.map(r => ({ label: pageLink(r.key), value: r.visits }))) : '<p class="text-muted">Rien sur la période</p>'}
        </div>
        <div class="card">
          <h3 class="card-title">🧭 Types de pages</h3>
          ${this.renderBars(rows(data.pageTypes, k => this.escapeHtml(PAGE_LABELS[k] || k)))}
          <h3 class="card-title mt-4">🔗 Sites d’où viennent les visiteurs</h3>
          ${data.referrers.length ? this.renderBars(rows(data.referrers, k => this.escapeHtml(k))) : '<p class="text-muted">Aucun site référent sur la période</p>'}
        </div>
        <div class="card">
          <h3 class="card-title">🌐 Langue du site</h3>
          ${this.renderBars(rows(data.langs, k => this.escapeHtml(LANG_LABELS[k] || k)))}
          <h3 class="card-title mt-4">💻 Appareils</h3>
          ${this.renderBars(rows(data.devices, k => this.escapeHtml(DEVICE_LABELS[k] || k)))}
          <h3 class="card-title mt-4">🧩 Navigateurs</h3>
          ${this.renderBars(rows(data.browsers, k => this.escapeHtml(k)))}
        </div>
        <div class="card">
          <h3 class="card-title">🚪 Sites ouverts depuis le site</h3>
          ${outbound?.sites.length ? `${this.renderBars(rows(outbound.sites, k => this.escapeHtml(k)))}
          <h3 class="card-title mt-4">📤 Pages d’où ils sont ouverts</h3>
          ${this.renderBars(outbound.pages.map(r => ({ label: pageLink(r.key), value: r.visits })))}
          <p class="text-muted audience-note">${percent(outbound.followed, outbound.visits)} % des visites ont suivi au moins un lien vers un autre site (hors pied de page), compté depuis le ${new Date(outbound.since).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}.</p>` : '<p class="text-muted">Aucun lien suivi sur la période</p>'}
        </div>
      </div>`;

    // One tooltip for every bar of the daily chart
    const chart = container.querySelector('.audience-days');
    const tooltip = container.querySelector('.audience-tooltip');
    if (!chart) return;
    // Hovered with a mouse, tapped on a phone
    const show = (event) => {
      const bar = event.target.closest('.audience-day');
      if (!bar) return;
      tooltip.innerHTML = `<strong>${dateLabel(bar.dataset.day)}</strong><br>${this.formatNumber(bar.dataset.visits)} visites · ${this.formatNumber(bar.dataset.views)} pages vues`;
      tooltip.hidden = false;
      const half = tooltip.offsetWidth / 2;
      const left = bar.offsetLeft + bar.offsetWidth / 2;
      tooltip.style.left = `${Math.min(Math.max(left, half), chart.offsetWidth - half)}px`;
    };
    chart.addEventListener('mouseover', show);
    chart.addEventListener('click', show);
    chart.addEventListener('mouseleave', () => { tooltip.hidden = true; });
  },

  // Google and Bing under the audience, loaded apart: Search Console, Bing Webmaster
  // Tools and the crawl log each show without the others, and an answer for another
  // period is dropped
  async loadSearchConsole(days) {
    const container = document.getElementById('audience-search');
    const get = async (path) => {
      const response = await fetch(`${path}?days=${encodeURIComponent(days)}`, { headers: { 'Authorization': `Bearer ${this.token}` } });
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
      return response.json();
    };
    const [search, bing, crawl] = await Promise.allSettled([get('/api/admin/search-console'), get('/api/admin/bing-webmaster'), get('/api/admin/crawlers')]);
    if (document.getElementById('audience-days').value !== days) return;
    if (search.status === 'rejected') console.error('Error loading Search Console:', search.reason);
    if (bing.status === 'rejected') console.error('Error loading Bing Webmaster Tools:', bing.reason);
    if (crawl.status === 'rejected') console.error('Error loading crawlers:', crawl.reason);
    const crawlData = crawl.status === 'fulfilled' ? crawl.value : null;
    container.innerHTML = this.renderGoogle(search.status === 'fulfilled' ? search.value : { failed: true }, crawlData)
      + this.renderBing(bing.status === 'fulfilled' ? bing.value : { failed: true }, crawlData);
  },

  // What the Google and Bing blocks share: dates, numbers, tables of queries or pages
  searchHelpers() {
    const dayLabel = (day, opts = {}) => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC', ...opts });
    const decimal = value => value === null || value === undefined ? '–' : value.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const count = value => value === null || value === undefined ? '–' : this.formatNumber(value);
    const cell = value => value ? this.formatNumber(value) : '<span class="text-muted">·</span>';
    const read = r => r?.distinct ? `<span title="${this.formatNumber(r.pages)} lectures de pages, ${this.formatNumber(r.api)} appels à l’API pendant le rendu">${this.formatNumber(r.distinct)}</span>` : cell(0);
    const table = (rows, head, label) => rows.length ? `
      <div class="table-container search-table-wrap"><table class="table table-plain search-table">
        <thead><tr><th>${head}</th><th class="table-number"><span class="th-full">Affichages</span><span class="th-short" title="Affichages">Affich.</span></th><th class="table-number">Clics</th><th class="table-number"><span class="th-full">Position</span><span class="th-short" title="Position moyenne">Pos.</span></th></tr></thead>
        <tbody>${rows.map(r => `<tr><td class="search-key">${label(r.key)}</td><td class="table-number">${this.formatNumber(r.impressions)}</td><td class="table-number">${this.formatNumber(r.clicks)}</td><td class="table-number">${decimal(r.position)}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="text-muted">Rien sur la période</p>';
    const path = (url) => { try { return new URL(url).pathname; } catch { return url; } };
    const pageLink = k => `<a href="${this.escapeHtml(k)}" target="_blank" rel="noopener">${this.escapeHtml(path(k))}</a>`;
    return { dayLabel, decimal, count, cell, read, table, pageLink };
  },

  // Google, step by step: pages read by its crawler, shown in its results, clicked,
  // and the visits that followed (the site's own audience)
  renderGoogle(search, crawl) {
    const hasSearch = search.configured === true;
    if (!hasSearch && !crawl) {
      return search.failed ? '<div class="card"><h3 class="card-title">🔎 Google</h3><p class="text-muted">Search Console et le suivi des robots ne répondent pas pour l’instant.</p></div>' : '';
    }
    const { dayLabel, decimal, count, cell, read, table, pageLink } = this.searchHelpers();
    const total = hasSearch ? search.total : null;
    const googleCrawl = crawl?.totals.find(t => t.engine === 'google');
    const googleVisits = crawl ? crawl.googleVisits.reduce((sum, d) => sum + d.visits, 0) : null;
    const crawlSince = crawl?.since && crawl.since > crawl.from ? `depuis le ${dayLabel(crawl.since, { month: 'long' })}` : 'pages différentes';

    // Days with anything, latest first
    const byDay = new Map();
    const row = day => byDay.get(day) || byDay.set(day, { day }).get(day);
    for (const r of crawl?.daily || []) if (r.engine === 'google') row(r.day).google = r;
    for (const r of hasSearch ? search.daily : []) if (r.impressions || r.clicks) row(r.key).search = r;
    for (const r of crawl?.googleVisits || []) row(r.day).visits = r.visits;
    const days = [...byDay.values()].sort((x, y) => y.day.localeCompare(x.day));

    const REGIONS = {
      fra: 'FR', bel: 'BE', che: 'CH', can: 'CA', lux: 'LU', usa: 'US', gbr: 'GB', irl: 'IE', aus: 'AU', nzl: 'NZ',
      deu: 'DE', aut: 'AT', esp: 'ES', mex: 'MX', arg: 'AR', chl: 'CL', col: 'CO', per: 'PE', ita: 'IT', prt: 'PT',
      bra: 'BR', nld: 'NL', swe: 'SE', nor: 'NO', dnk: 'DK', fin: 'FI', pol: 'PL', cze: 'CZ', hun: 'HU', rou: 'RO',
      grc: 'GR', tur: 'TR', rus: 'RU', ukr: 'UA', jpn: 'JP', kor: 'KR', chn: 'CN', twn: 'TW', hkg: 'HK', sgp: 'SG',
      ind: 'IN', idn: 'ID', phl: 'PH', tha: 'TH', vnm: 'VN', mys: 'MY', isr: 'IL', zaf: 'ZA', mar: 'MA', dza: 'DZ',
      tun: 'TN', egy: 'EG', bgr: 'BG', blz: 'BZ'
    };
    const countries = new Intl.DisplayNames(['fr'], { type: 'region' });
    const countryLabel = code => REGIONS[code] ? countries.of(REGIONS[code]) : code.toUpperCase();
    const sitemap = hasSearch ? search.sitemap : null;

    return `
      <div class="section-header">
        <h2 class="section-title">🔎 Google : de l’exploration à la visite</h2>
        ${hasSearch ? `<span class="text-muted">du ${dayLabel(search.startDate)} au ${dayLabel(search.endDate)}</span>` : ''}
      </div>
      <div class="stats-grid google-steps">
        <div class="stat-card"><div class="stat-icon">🕷️</div><div>
          <div class="stat-value">${count(googleCrawl ? googleCrawl.distinct : crawl ? 0 : null)}</div><div class="stat-label">Pages lues par Google</div>
          <div class="stat-sub">${crawl ? crawlSince : 'suivi indisponible'}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">👁️</div><div>
          <div class="stat-value">${count(total?.impressions)}</div><div class="stat-label">Affichages</div>
          <div class="stat-sub">${total ? `position moyenne ${decimal(total.position)}` : 'Search Console indisponible'}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">🖱️</div><div>
          <div class="stat-value">${count(total?.clicks)}</div><div class="stat-label">Clics</div>
          <div class="stat-sub">${total?.impressions ? `${decimal(100 * total.clicks / total.impressions)} % des affichages` : ''}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">🚪</div><div>
          <div class="stat-value">${count(googleVisits)}</div><div class="stat-label">Visites venues de Google</div>
          <div class="stat-sub">mesurées sur le site</div>
        </div></div>
      </div>

      <div class="card mt-4">
        <h3 class="card-title">📆 Jour par jour</h3>
        ${days.length ? `<div class="table-container search-table-wrap"><table class="table table-plain search-table google-days">
          <thead><tr>
            <th>Jour</th>
            <th class="table-number"><span class="th-full">Pages lues</span><span class="th-short" title="Pages différentes lues par Google">Lues</span></th>
            <th class="table-number"><span class="th-full">Affichages</span><span class="th-short" title="Affichages dans Google">Affich.</span></th>
            <th class="table-number">Clics</th>
            <th class="table-number"><span class="th-full">Visites</span><span class="th-short" title="Visites venues de Google">Visites</span></th>
          </tr></thead>
          <tbody>${days.map(d => `<tr>
            <td class="google-day">${dayLabel(d.day, { weekday: 'short' })}</td>
            <td class="table-number">${read(d.google)}</td>
            <td class="table-number">${cell(d.search?.impressions)}</td>
            <td class="table-number">${cell(d.search?.clicks)}</td>
            <td class="table-number">${cell(d.visits)}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<p class="text-muted">Rien sur la période</p>'}
        <p class="text-muted audience-note">Une page doit d’abord être lue par Google, puis indexée, avant d’être affichée dans ses résultats. « Pages lues » ne compte que les robots dont l’adresse appartient vraiment à Google (beaucoup de scanners se font passer pour Googlebot), depuis le 24 novembre 2026. Jours de Google (heure du Pacifique) ; affichages et clics arrivent avec un à deux jours de retard.</p>
      </div>

      ${hasSearch ? `
      <div class="stats-columns mt-4">
        <div class="card">
          <h3 class="card-title">💬 Recherches</h3>
          ${table(search.queries, 'Recherche', k => this.escapeHtml(k))}
        </div>
        <div class="card">
          <h3 class="card-title">📄 Pages affichées</h3>
          ${table(search.pages, 'Page', pageLink)}
        </div>
        <div class="card">
          <h3 class="card-title">🌍 Pays</h3>
          ${table(search.countries, 'Pays', k => this.escapeHtml(countryLabel(k)))}
        </div>
      </div>
      <p class="text-muted audience-note">Chiffres de Google Search Console, relus une fois par heure. Google ne détaille pas les recherches trop rares : leur total peut être inférieur aux affichages.${sitemap?.submitted ? ` Sitemap : ${this.formatNumber(sitemap.submitted)} pages envoyées${sitemap.lastDownloaded ? `, lu par Google le ${new Date(sitemap.lastDownloaded).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}` : ''}.` : ''}</p>` : `
      <p class="text-muted audience-note">${search.failed ? 'Search Console ne répond pas pour l’instant : affichages et clics manquent.' : 'Search Console n’est pas configurée.'}</p>`}`;
  },

  // Bing, step by step as for Google. Its results also feed DuckDuckGo, Yahoo and
  // Ecosia: the visits count them all
  renderBing(bing, crawl) {
    const hasBing = bing.configured === true;
    if (!hasBing && !crawl) {
      return bing.failed ? '<div class="card mt-4"><h3 class="card-title">🔎 Bing</h3><p class="text-muted">Bing Webmaster Tools et le suivi des robots ne répondent pas pour l’instant.</p></div>' : '';
    }
    const { dayLabel, decimal, count, cell, read, table, pageLink } = this.searchHelpers();
    const total = hasBing ? bing.total : null;
    const bingCrawl = crawl?.totals.find(t => t.engine === 'bing');
    const bingVisits = crawl?.bingVisits ? crawl.bingVisits.reduce((sum, d) => sum + d.visits, 0) : null;
    const crawlSince = crawl?.since && crawl.since > crawl.from ? `depuis le ${dayLabel(crawl.since, { month: 'long' })}` : 'pages différentes';

    // Days with anything, latest first. Crawl and visits are in Google's days
    // (Pacific time), Bing's figures in UTC days: close enough side by side
    const byDay = new Map();
    const row = day => byDay.get(day) || byDay.set(day, { day }).get(day);
    for (const r of crawl?.daily || []) if (r.engine === 'bing') row(r.day).bing = r;
    for (const r of hasBing ? bing.daily : []) row(r.key).search = r;
    for (const r of crawl?.bingVisits || []) row(r.day).visits = r.visits;
    const days = [...byDay.values()].sort((x, y) => y.day.localeCompare(x.day));
    const sitemap = hasBing ? bing.sitemap : null;
    const sitemapNote = !sitemap?.count ? ' Aucun sitemap n’est déclaré chez Bing.'
      : sitemap.lastCrawled ? ` Sitemap : ${this.formatNumber(sitemap.urls)} pages trouvées, lu par Bing le ${new Date(sitemap.lastCrawled).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}.`
      : ' Sitemap déclaré, pas encore lu par Bing.';
    const index = hasBing ? bing.index : null;
    const indexNote = index ? ` Erreurs d’exploration le ${dayLabel(index.day, { month: 'long' })} : ${this.formatNumber(index.errors)}.` : '';

    return `
      <div class="section-header mt-4">
        <h2 class="section-title">🔎 Bing : de l’exploration à la visite</h2>
        ${hasBing ? `<span class="text-muted">du ${dayLabel(bing.startDate)} au ${dayLabel(bing.endDate)}</span>` : ''}
      </div>
      <div class="stats-grid google-steps">
        <div class="stat-card"><div class="stat-icon">🕷️</div><div>
          <div class="stat-value">${count(bingCrawl ? bingCrawl.distinct : crawl ? 0 : null)}</div><div class="stat-label">Pages lues par Bing</div>
          <div class="stat-sub">${crawl ? crawlSince : 'suivi indisponible'}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">🗂️</div><div>
          <div class="stat-value">${count(index?.pages)}</div><div class="stat-label">Pages dans l’index</div>
          <div class="stat-sub">${index ? `au ${dayLabel(index.day, { month: 'long' })}` : ''}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">👁️</div><div>
          <div class="stat-value">${count(total?.impressions)}</div><div class="stat-label">Affichages</div>
          <div class="stat-sub">${total ? (total.position ? `position moyenne ${decimal(total.position)}` : 'dans Bing') : bing.failed ? 'Bing ne répond pas' : 'non configuré'}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">🖱️</div><div>
          <div class="stat-value">${count(total?.clicks)}</div><div class="stat-label">Clics</div>
          <div class="stat-sub">${total?.impressions ? `${decimal(100 * total.clicks / total.impressions)} % des affichages` : ''}</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">🚪</div><div>
          <div class="stat-value">${count(bingVisits)}</div><div class="stat-label">Visites venues de Bing</div>
          <div class="stat-sub">avec DuckDuckGo, Yahoo, Ecosia</div>
        </div></div>
      </div>

      <div class="card mt-4">
        <h3 class="card-title">📆 Jour par jour</h3>
        ${days.length ? `<div class="table-container search-table-wrap"><table class="table table-plain search-table google-days">
          <thead><tr>
            <th>Jour</th>
            <th class="table-number"><span class="th-full">Pages lues</span><span class="th-short" title="Pages différentes lues par Bing">Lues</span></th>
            <th class="table-number"><span class="th-full">Affichages</span><span class="th-short" title="Affichages dans Bing">Affich.</span></th>
            <th class="table-number">Clics</th>
            <th class="table-number"><span class="th-full">Visites</span><span class="th-short" title="Visites venues de Bing, DuckDuckGo, Yahoo ou Ecosia">Visites</span></th>
          </tr></thead>
          <tbody>${days.map(d => `<tr>
            <td class="google-day">${dayLabel(d.day, { weekday: 'short' })}</td>
            <td class="table-number">${read(d.bing)}</td>
            <td class="table-number">${cell(d.search?.impressions)}</td>
            <td class="table-number">${cell(d.search?.clicks)}</td>
            <td class="table-number">${cell(d.visits)}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<p class="text-muted">Rien sur la période</p>'}
        <p class="text-muted audience-note">DuckDuckGo, Yahoo et Ecosia affichent les résultats de Bing : les visites venues d’eux sont comptées avec celles de Bing, mais leurs affichages et clics n’apparaissent pas dans Bing Webmaster Tools. Bing envoie ses chiffres avec deux ou trois jours de retard.</p>
      </div>

      ${hasBing ? `
      <div class="stats-columns mt-4">
        <div class="card">
          <h3 class="card-title">💬 Recherches</h3>
          ${table(bing.queries, 'Recherche', k => this.escapeHtml(k))}
        </div>
        <div class="card">
          <h3 class="card-title">📄 Pages affichées</h3>
          ${table(bing.pages, 'Page', pageLink)}
        </div>
      </div>
      <p class="text-muted audience-note">Chiffres de Bing Webmaster Tools, relus une fois par heure. Bing compte les recherches et les pages par semaine : les semaines à cheval sur le début de la période sont comptées en entier. Il ne donne pas de répartition par pays.${sitemapNote}${indexNote}</p>` : `
      <p class="text-muted audience-note">${bing.failed ? 'Bing Webmaster Tools ne répond pas pour l’instant : affichages et clics manquent.' : 'Bing Webmaster Tools n’est pas configuré.'}</p>`}`;
  },

  // Columns of visits per day, days without visits included
  renderAudienceDays(data) {
    const byDay = new Map(data.daily.map(d => [d.day, d]));
    const days = [];
    const paris = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' });
    const start = new Date(Math.max(new Date(data.from).getTime(), new Date(data.firstViewAt).getTime()));
    for (let t = start.getTime(); paris.format(t) <= paris.format(new Date(data.to)); t += 86400000) {
      const day = paris.format(t);
      if (days.at(-1)?.day !== day) days.push(byDay.get(day) || { day, visits: 0, views: 0 });
    }
    const max = Math.max(1, ...days.map(d => d.visits));
    const label = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `
      <div class="audience-chart">
        <div class="audience-axis"><span>${this.formatNumber(max)}</span><span>0</span></div>
        <div class="audience-days${days.length > 60 ? ' audience-days-dense' : ''}">
          ${days.map(d => `<div class="audience-day" data-day="${d.day}" data-visits="${d.visits}" data-views="${d.views}"><span class="audience-day-fill" style="height: ${(100 * d.visits / max).toFixed(1)}%"></span></div>`).join('')}
          <div class="audience-tooltip" hidden></div>
        </div>
      </div>
      <div class="audience-dates"><span>${label(days[0].day)}</span><span>${label(days.at(-1).day)}</span></div>`;
  },

  async loadStatistics() {
    const container = document.getElementById('statistics-content');
    try {
      const response = await fetch('/api/admin/content-stats', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error();
      this.renderStatistics(await response.json());
    } catch (error) {
      console.error('Error loading statistics:', error);
      container.innerHTML = '<div class="alert alert-danger"><span class="alert-icon">⚠️</span><span class="alert-text">Impossible de charger les statistiques</span></div>';
    }
  },
  
  // Horizontal bars: label, bar, value
  renderBars(rows) {
    const max = Math.max(1, ...rows.map(r => r.value));
    return `<div class="stat-bars">${rows.map(r => `
      <div class="stat-bar-row">
        <span class="stat-bar-label">${r.label}</span>
        <span class="stat-bar-track"><span class="stat-bar-fill" style="width: ${(100 * r.value / max).toFixed(1)}%"></span></span>
        <span class="stat-bar-value">${this.formatNumber(r.value)}</span>
      </div>`).join('')}</div>`;
  },
  
  renderStatistics(data) {
    const container = document.getElementById('statistics-content');
    const c = data.catalog;
    // Share of the enabled games, with the filter of the Games tab showing the others
    const coverage = [
      ['📜 Histoire', c.withHistory, 'history'],
      ['🖼️ Jaquette', c.withCover, 'cover'],
      ['🌐 Site officiel', c.withOfficialSite, 'official-site'],
      ['📺 Catégorie Twitch', c.withTwitch, 'twitch'],
      ['🏁 racetime.gg', c.withRacetime, 'racetime'],
      ['🏷️ Catégories', c.withCategories, null]
    ];
    const sources = [
      ['rando-list', c.onRandoList],
      ['Archipelago', c.onArchipelago],
      ['Multiworld', c.onMultiworld],
      ['APWorld communautaire', c.onApworld]
    ];
    const monthLabel = m => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    
    container.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-icon">🎮</div><div>
          <div class="stat-value">${this.formatNumber(c.games)}</div><div class="stat-label">Jeux activés</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">👥</div><div>
          <div class="stat-value">${this.formatNumber(data.players.total)}</div><div class="stat-label">Joueurs</div>
          <div class="stat-sub">${this.formatNumber(data.players.activeLast30Days)} actifs sur 30 jours</div>
        </div></div>
        <div class="stat-card"><div class="stat-icon">📺</div><div>
          <div class="stat-value">${this.formatNumber(data.players.withTwitch)}</div><div class="stat-label">Joueurs avec Twitch</div>
        </div></div>
      </div>
      
      <div class="stats-columns mt-4">
        <div class="card">
          <h3 class="card-title">📚 Fiches complètes</h3>
          <table class="table table-compact coverage-table">
            <tbody>
              ${coverage.map(([label, value, missing]) => {
                const percent = c.games ? Math.round(100 * value / c.games) : 0;
                return `
                  <tr>
                    <td class="coverage-label">${label}</td>
                    <td class="stat-coverage"><span class="stat-bar-track"><span class="stat-bar-fill" style="width: ${percent}%"></span></span></td>
                    <td class="nowrap">${this.formatNumber(value)} <span class="text-muted">(${percent} %)</span></td>
                    <td>${missing && value < c.games ? `<button class="btn btn-sm btn-ghost" data-click="navigateToGamesWithFilter" data-args="${admin.attrArgs([missing])}">${this.formatNumber(c.games - value)} manquants →</button>` : ''}</td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
          <h3 class="card-title mt-4">🧩 Jeux par source</h3>
          ${this.renderBars(sources.map(([label, value]) => ({ label: this.escapeHtml(label), value })))}
        </div>
        
        <div class="card">
          <h3 class="card-title">🏁 Courses par mois</h3>
          ${this.renderBars(data.racesByMonth.map(m => ({ label: monthLabel(m.month), value: m.races })))}
        </div>
        
        <div class="card">
          <h3 class="card-title">🔥 Jeux les plus joués (30 jours)</h3>
          ${data.topCategories.length ? this.renderBars(data.topCategories.map(g => ({
            label: g.gameId
              ? `<a href="/games/${encodeURIComponent(g.gameId)}" target="_blank" rel="noopener">${this.escapeHtml(g.name)}</a>`
              : this.escapeHtml(g.name),
            value: g.races
          }))) : '<p class="text-muted">Aucune course sur 30 jours.</p>'}
        </div>
        
        <div class="card">
          <h3 class="card-title">🏆 Tournois par année</h3>
          ${this.renderBars(data.tournamentsByYear.map(y => ({ label: String(y.year), value: y.tournaments })))}
        </div>
      </div>
    `;
  },
  
  // ==================== MONITORING ====================

  monitoringTimer: null,

  async loadMonitoring() {
    // Refreshed every minute while the page is on screen
    clearTimeout(this.monitoringTimer);
    this.monitoringTimer = setTimeout(() => {
      if (this.currentSection === 'monitoring' && !document.hidden) this.loadMonitoring();
      else this.monitoringTimer = null;
    }, 60 * 1000);

    try {
      const response = await fetch('/api/admin/health', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      
      if (!response.ok) {
        this.renderMonitoringError();
        return;
      }
      
      const data = await response.json();
      this.renderMonitoring(data);
      
    } catch (error) {
      console.error('Error loading monitoring:', error);
      this.renderMonitoringError();
    }
  },
  
  renderMonitoringError() {
    const container = document.getElementById('monitoring-content');
    if (!container) return;
    
    container.innerHTML = `
      <div class="alert alert-danger">
        <span class="alert-icon">⚠️</span>
        <span class="alert-text">Impossible de charger les données de monitoring</span>
      </div>
    `;
  },

  // Browser's time zone, e.g. "Europe/Paris (UTC+2)"
  timeZoneLabel() {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const offset = new Intl.DateTimeFormat('fr-FR', { timeZoneName: 'shortOffset' })
      .formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value;
    return [zone, offset && `(${offset})`].filter(Boolean).join(' ');
  },

  formatClock(date) {
    return date ? new Date(date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '-';
  },

  // Like formatRelativeTime, for a date to come
  formatUntil(date) {
    if (!date) return '-';
    const minutes = Math.round((new Date(date) - new Date()) / 60000);
    if (minutes < 1) return 'imminent';
    if (minutes < 60) return `dans ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `dans ${hours} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`;
  },
  
  renderMonitoring(data) {
    const container = document.getElementById('monitoring-content');
    if (!container) return;

    const updated = document.getElementById('monitoring-updated');
    if (updated) updated.textContent = `Mis à jour à ${new Date().toLocaleTimeString('fr-FR')}`;

    const isOk = (status) => status === 'ok' || status === 'online' || status === true;
    const host = data.host;
    const dbConnected = isOk(data.database?.status);
    // On the VPS the site's link to MongoDB shows on the MongoDB row of the server
    // services; elsewhere (dev against a remote base) it stays among these
    const services = [
      ...(host ? [] : [{ name: 'MongoDB', status: data.database?.status, detail: 'site déconnecté', note: 'connexion du site' }]),
      ...(Array.isArray(data.external) ? data.external : [])
    ];
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    const failingJobs = jobs.filter(job => job.state === 'error' || job.state === 'late');
    const downServices = services.filter(service => service.status !== 'warning' && !isOk(service.status));
    const limitedServices = services.filter(service => service.status === 'warning');
    const stoppedUnits = (host?.services || []).filter(unit => unit.state === 'error');
    const notAtBoot = (host?.services || []).filter(unit => unit.state === 'warning');
    const problems = [
      failingJobs.length ? `${failingJobs.length} tâche${failingJobs.length > 1 ? 's' : ''} à vérifier (${failingJobs.map(job => job.name).join(', ')})` : '',
      [...downServices, ...limitedServices].map(service => `${service.name} : ${service.detail || 'à vérifier'}`).join(', '),
      host && !dbConnected ? 'le site n’est plus connecté à MongoDB' : '',
      stoppedUnits.length ? `${stoppedUnits.map(unit => unit.label).join(', ')} arrêté${stoppedUnits.length > 1 ? 's' : ''} sur le serveur` : '',
      notAtBoot.length ? `${notAtBoot.map(unit => unit.label).join(', ')} ne repartirai${notAtBoot.length > 1 ? 'en' : ''}t pas après un redémarrage` : '',
      host?.reboot?.required && !host.updates?.autoReboot ? 'redémarrage du serveur à faire à la main' : ''
    ].filter(Boolean);
    const next = jobs.filter(job => job.nextRunAt).sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt))[0];
    const running = jobs.filter(job => job.state === 'running');

    const system = data.system || {};
    const pm2 = data.pm2;
    const row = (label, value, title = '') => `
      <div class="monitoring-item">
        <span class="monitoring-label">${label}</span>
        <span class="monitoring-value"${title ? ` data-tooltip="${this.escapeHtml(title)}"` : ''}>${value}</span>
      </div>
    `;
    
    const hostCards = this.renderHostCards(host, row, dbConnected);

    container.innerHTML = `
      <div class="monitoring-summary monitoring-summary-${problems.length ? 'danger' : 'success'}">
        <strong>${problems.length ? `⚠️ ${this.escapeHtml(problems.join(' · '))}` : '✓ Tout fonctionne'}</strong>
        <span class="text-muted">
          ${running.length ? `En cours : ${running.map(job => this.escapeHtml(job.name)).join(', ')} · ` : ''}
          ${next ? `Prochaine tâche : <code>${this.escapeHtml(next.name)}</code> à ${this.formatClock(next.nextRunAt)} (${this.formatUntil(next.nextRunAt)})` : ''}
        </span>
      </div>

      <div class="monitoring-grid">
        ${this.renderJobsCard(jobs)}

        <div class="monitoring-card">
          <h3 class="monitoring-card-title">💻 Serveur</h3>
          <div class="monitoring-items">
            ${row('Site en ligne depuis', this.formatDuration((system.uptime || 0) * 1000))}
            ${row('Machine allumée depuis', this.formatDuration((system.hostUptime || 0) * 1000))}
            ${row('Charge (1 / 5 / 15 min)', system.load ? `${system.load.join(' / ')} <span class="text-muted">sur ${system.cpus} CPU</span>` : '-')}
            ${row('Mémoire de la machine', system.memory ? `${system.memory.used} / ${system.memory.total} (${system.memory.usedPercent} %)` : '-')}
            ${row('Mémoire du site', system.memory ? `${system.memory.app}${pm2?.memoryLimit ? ` <span class="text-muted">/ redémarrage à ${pm2.memoryLimit}</span>` : ''}` : '-')}
            ${row('Disque', system.disk ? `${system.disk.free} libres sur ${system.disk.total} (${system.disk.usedPercent} % utilisés)` : '-')}
            ${row('Heure', system.now ? `${this.formatClock(system.now)} <span class="text-muted">chez toi · ${new Date(system.now).toISOString().slice(11, 16)} UTC sur le serveur</span>` : '-')}
            ${row('Node.js', this.escapeHtml(system.nodeVersion || '-'))}
          </div>
        </div>

        ${hostCards.updates}

        <div class="monitoring-card">
          <h3 class="monitoring-card-title">⚙️ PM2</h3>
          ${pm2 ? `
            <div class="monitoring-items">
              ${row('Processus', `<span class="badge badge-success">✓ en ligne</span> <code>${this.escapeHtml(pm2.name || '-')}</code>`)}
              ${row('Redémarrages', pm2.restarts
                ? `<span class="badge badge-warning">${pm2.restarts}</span>${pm2.unstableRestarts ? ` <span class="text-muted">dont ${pm2.unstableRestarts} instable${pm2.unstableRestarts > 1 ? 's' : ''}</span>` : ''}`
                : '0', 'Plantages, dépassements de la limite mémoire et pm2 restart, depuis le dernier pm2 start')}
              ${row('Limite mémoire', this.escapeHtml(pm2.memoryLimit || 'aucune'))}
            </div>
            <p class="text-muted monitoring-sub mt-3">Journaux : <code>pm2 logs ${this.escapeHtml(pm2.name || 'randomizer')} --lines 50</code></p>
          ` : `
            <p class="text-muted monitoring-sub">Le site ne tourne pas sous PM2 ici (normal en local). Sur le VPS, il est lancé par <code>pm2 start server.js --name randomizer</code>.</p>
          `}
        </div>

        ${hostCards.services}

        <div class="monitoring-card">
          <h3 class="monitoring-card-title">🔌 Services externes</h3>
          <div class="monitoring-items">
            ${services.map(service => {
              const badge = isOk(service.status)
                ? '<span class="badge badge-success">✓ ok</span>'
                : `<span class="badge badge-${service.status === 'warning' ? 'warning' : 'danger'}">${service.status === 'warning' ? '⚠️' : '✗'} ${this.escapeHtml(service.detail || service.status || 'inconnu')}</span>`;
              const note = [service.note, service.checkedAt ? this.formatRelativeTime(service.checkedAt) : ''].filter(Boolean).join(', ');
              return row(this.escapeHtml(service.name), `${badge}${note ? `<div class="text-muted monitoring-sub">${this.escapeHtml(note)}</div>` : ''}`);
            }).join('')}
          </div>
        </div>
      </div>
    `;
  },
  
  // systemd services of the VPS and its unattended upgrades (services/system-health.js)
  renderHostCards(host, row, dbConnected = true) {
    if (!host) return { services: '', updates: '' };
    const words = { running: 'actif', waiting: 'programmé', exited: 'terminé', inactive: 'arrêté', failed: 'en échec', absent: 'absent' };
    const word = (value) => this.escapeHtml(words[value] || value);
    const badges = {
      ok: (unit) => `<span class="badge badge-success">✓ ${word(unit.sub || unit.active)}</span>`,
      warning: (unit) => `<span class="badge badge-warning">⚠️ ${word(unit.sub || unit.active)}, pas au démarrage</span>`,
      error: (unit) => `<span class="badge badge-danger">✗ ${word(unit.active)}</span>`
    };
    // MongoDB running is not enough: the site must also be connected to it
    const siteLink = (unit) => unit.unit === 'mongod.service' && unit.state !== 'error'
      ? (dbConnected ? ' <span class="badge badge-success">✓ site connecté</span>' : ' <span class="badge badge-danger">✗ site déconnecté</span>')
      : '';
    const services = host.services.map(unit => row(
      `${this.escapeHtml(unit.label)}<div class="text-muted monitoring-sub">${this.escapeHtml(unit.role)}</div>`,
      `${badges[unit.state](unit)}${siteLink(unit)}${unit.since && unit.state !== 'error' ? `<div class="text-muted monitoring-sub">depuis ${this.formatDuration(Date.now() - new Date(unit.since))}</div>` : ''}`,
      `${unit.unit} · ${unit.enabled === 'enabled' ? 'lancé au démarrage' : `démarrage : ${unit.enabled || 'inconnu'}`}`
    )).join('');

    const { updates, reboot } = host;
    const atTime = updates.autoRebootTime && updates.autoRebootTime !== 'now' ? updates.autoRebootTime : null;
    let rebootValue;
    if (reboot.scheduled) {
      rebootValue = `<span class="badge badge-warning">⏳ prévu ${this.formatUntil(reboot.scheduled.at)}</span><div class="text-muted monitoring-sub">${this.formatDateTime(reboot.scheduled.at)}</div>`;
    } else if (reboot.required) {
      rebootValue = updates.autoReboot
        ? `<span class="badge badge-warning">⏳ en attente</span><div class="text-muted monitoring-sub">à ${this.escapeHtml(atTime || 'la fin')} UTC après le prochain passage des mises à jour</div>`
        : `<span class="badge badge-danger">✗ à faire à la main</span><div class="text-muted monitoring-sub"><code>sudo reboot</code></div>`;
    } else {
      rebootValue = '<span class="badge badge-success">✓ aucun nécessaire</span>';
    }
    const packages = reboot.packages.length
      ? row('Paquets qui l’attendent', `<code>${reboot.packages.map(p => this.escapeHtml(p)).join('</code> <code>')}</code>`)
      : '';

    return {
      services: `
      <div class="monitoring-card">
        <h3 class="monitoring-card-title">🧩 Services du serveur</h3>
        <div class="monitoring-items">${services}</div>
      </div>
      `,
      updates: `
      <div class="monitoring-card">
        <h3 class="monitoring-card-title">🔄 Mises à jour et redémarrage</h3>
        <div class="monitoring-items">
          ${row('Dernier passage', updates.lastRunAt ? `<span data-tooltip="${this.escapeHtml(this.formatDateTime(updates.lastRunAt))}">${this.formatRelativeTime(updates.lastRunAt)}</span>` : '-', 'Mises à jour de sécurité installées par unattended-upgrades')}
          ${row('Prochain passage', updates.nextRunAt ? `${this.formatUntil(updates.nextRunAt)} <span class="text-muted">· ${this.formatClock(updates.nextRunAt)}</span>` : '-')}
          ${row('Redémarrage', rebootValue)}
          ${packages}
          ${row('Redémarrage automatique', updates.autoReboot
            ? `si nécessaire, à ${this.escapeHtml(atTime || 'la fin des mises à jour')}${atTime ? ' UTC' : ''}`
            : '<span class="text-muted">désactivé</span>')}
          ${row('Noyau', `<code>${this.escapeHtml(reboot.kernel)}</code> <span class="text-muted">· démarré ${this.formatRelativeTime(reboot.bootedAt)}</span>`)}
        </div>
      </div>
      `
    };
  },

  // Scheduled tasks of the server's crontab (scripts/cron/run-job.sh)
  renderJobsCard(jobs) {
    if (!jobs.length) return '';
    const states = {
      ok: { badge: 'success', text: '✓ ok' },
      running: { badge: 'warning', text: '⏳ en cours' },
      late: { badge: 'warning', text: '⚠️ en retard' },
      error: { badge: 'danger', text: '✗ en échec' },
      unknown: { badge: 'muted', text: '— jamais lancée' }
    };
    const failure = (job) => {
      const details = [];
      if (job.state === 'warning') {
        if (job.lastSuccessAt) details.push(`depuis ${this.formatRelativeTime(job.lastSuccessAt)}`);
      } else if (job.state === 'running') {
        if (job.consecutiveFailures) details.push(`précédente en échec (${job.consecutiveFailures}×)`);
      } else if (job.exitCode === 124) {
        details.push('délai dépassé');
      } else if (job.exitCode) {
        details.push(`code ${job.exitCode}${job.consecutiveFailures > 1 ? `, ${job.consecutiveFailures} échecs de suite` : ''}`);
      }
      if ((job.state === 'error' || job.state === 'late') && job.lastSuccessAt) {
        details.push(`dernier succès ${this.formatRelativeTime(job.lastSuccessAt)}`);
      }
      return details.join(' · ');
    };
    // Minutes past the hour are the same in every time zone the site cares about,
    // daily start times are shown in the browser's
    const schedule = (job) => {
      if (job.everyMinutes >= 1440) return `Tous les jours à ${this.formatClock(job.nextRunAt)}`;
      const offset = job.minutes?.[0] ? ` <span class="text-muted">(${job.minutes.map(m => `:${String(m).padStart(2, '0')}`).join(', ')})</span>` : '';
      return `Toutes les ${job.everyMinutes} min${offset}`;
    };
    const lastRun = (job) => {
      if (!job.startedAt) return '<span class="text-muted">-</span>';
      const sub = job.state === 'running'
        ? `depuis ${this.formatDuration(Date.now() - new Date(job.startedAt))}`
        : `${this.formatClock(job.startedAt)}${job.durationMs !== null ? ` · ${this.formatDuration(job.durationMs || 1000)}` : ''}`;
      return `
        <span data-tooltip="${this.escapeHtml(this.formatDateTime(job.startedAt))}">${this.formatRelativeTime(job.startedAt)}</span>
        <div class="text-muted monitoring-sub">${sub}</div>
      `;
    };
    const rowsOf = (list) => list.map(job => {
      const state = job.state === 'warning' ? { badge: 'warning', text: `⚠️ ${job.warning}` } : states[job.state] || states.unknown;
      const detail = failure(job);
      return `
        <tr>
          <td>
            <strong>${this.escapeHtml(job.label)}</strong>
            <div class="text-muted monitoring-sub"><code>${this.escapeHtml(job.name)}</code></div>
          </td>
          <td data-tooltip="cron ${this.escapeHtml(job.cron || '')} (UTC)">${schedule(job)}</td>
          <td>
            <span class="badge badge-${state.badge}">${state.text}</span>
            ${detail ? `<div class="text-muted monitoring-sub">${this.escapeHtml(detail)}</div>` : ''}
          </td>
          <td>${lastRun(job)}</td>
          <td>
            ${job.nextRunAt ? `
              <span data-tooltip="${this.escapeHtml(this.formatDateTime(job.nextRunAt))}">${this.formatUntil(job.nextRunAt)}</span>
              <div class="text-muted monitoring-sub">${this.formatClock(job.nextRunAt)}</div>
            ` : '<span class="text-muted">-</span>'}
          </td>
          <td>
            ${job.lastData ? `
              <span data-tooltip="${this.escapeHtml(this.formatDateTime(job.lastData.at))}">${this.formatRelativeTime(job.lastData.at)}</span>
              <div class="text-muted monitoring-sub">${this.escapeHtml(job.lastData.label)}</div>
            ` : '<span class="text-muted">-</span>'}
          </td>
        </tr>
        ${job.logTail?.length ? `
          <tr>
            <td colspan="6">
              <details>
                <summary class="text-muted monitoring-sub" style="cursor: pointer;">Fin du journal <code>~/logs/${this.escapeHtml(job.name)}.log</code></summary>
                <pre class="monitoring-log">${this.escapeHtml(job.logTail.join('\n'))}</pre>
              </details>
            </td>
          </tr>
        ` : ''}
      `;
    }).join('');

    const frequent = jobs.filter(job => job.everyMinutes < 1440);
    // Daily tasks in the order they run over the day
    const minuteOfDay = (job) => {
      const date = new Date(job.nextRunAt);
      return date.getHours() * 60 + date.getMinutes();
    };
    const daily = jobs.filter(job => job.everyMinutes >= 1440)
      .sort((a, b) => minuteOfDay(a) - minuteOfDay(b));
    const failing = jobs.filter(job => job.state === 'error' || job.state === 'late').length;
    const neverRan = jobs.every(job => job.state === 'unknown');

    return `
      <div class="monitoring-card monitoring-card-wide">
        <h3 class="monitoring-card-title">
          ⏱️ Tâches planifiées
          ${failing ? `<span class="badge badge-danger">${failing} à vérifier</span>` : ''}
        </h3>
        ${neverRan ? '<p class="text-muted monitoring-sub">Aucune tâche n\'a encore tourné sur ce serveur (crontab absente ou <code>LOG_DIR</code> différent).</p>' : ''}
        <div class="table-container">
          <table class="table monitoring-jobs">
            <thead>
              <tr><th>Tâche</th><th>Horaire</th><th>État</th><th>Dernière exécution</th><th>Prochaine</th><th>En base</th></tr>
            </thead>
            <tbody>
              <tr class="monitoring-group"><td colspan="6">Plusieurs fois par heure</td></tr>
              ${rowsOf(frequent)}
              <tr class="monitoring-group"><td colspan="6">Une fois par jour</td></tr>
              ${rowsOf(daily)}
            </tbody>
          </table>
        </div>
        <p class="text-muted monitoring-sub mt-3">🕒 Heures à ton heure locale, ${this.escapeHtml(this.timeZoneLabel())}. La crontab du serveur est réglée en UTC : survoler un horaire pour voir son expression cron.</p>
      </div>
    `;
  },

  // ==================== TOURNAMENTS MANAGEMENT ====================

  tmPage: 1,
  tmGamesCache: null,
  tmImportPreviewData: null,

  async tmLoadTournaments(page) {
    if (page) this.tmPage = page;
    const search = document.getElementById('tm-search')?.value || '';
    const source = document.getElementById('tm-source-filter')?.value || '';
    const game = document.getElementById('tm-game-filter')?.value || '';
    const limit = document.getElementById('tm-limit')?.value || 20;
    const status = document.getElementById('tm-status-filter')?.value || '';
    const sort = document.getElementById('tm-sort')?.value || '';

    try {
      const params = new URLSearchParams({ page: this.tmPage, limit, search, source, game, status, sort });
      const response = await fetch(`/api/admin/tournaments-mgmt?${params}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed to load tournaments');
      const data = await response.json();

      this.tmRenderTable(data.tournaments);
      this.tmRenderPagination(data.page, data.totalPages, data.total);

      // Load games for filter dropdown (once)
      if (!this.tmGamesCache) {
        await this.tmLoadGamesList();
      }
    } catch (error) {
      console.error('Error loading tournaments:', error);
      document.getElementById('tm-table-body').innerHTML = '<tr><td colspan="8" class="text-center text-muted">Erreur de chargement</td></tr>';
    }
  },

  async tmLoadGamesList() {
    try {
      const response = await fetch('/api/admin/tournaments-mgmt/games-list', {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) return;
      this.tmGamesCache = await response.json();

      // Populate filter dropdown
      const filterSelect = document.getElementById('tm-game-filter');
      if (filterSelect && filterSelect.options.length <= 1) {
        this.tmGamesCache.forEach(g => {
          const opt = document.createElement('option');
          opt.value = g.id;
          opt.textContent = g.randomizer?.shortName || g.name;
          filterSelect.appendChild(opt);
        });
      }
    } catch (e) {
      console.error('Error loading games list:', e);
    }
  },

  tmRenderTable(tournaments) {
    const body = document.getElementById('tm-table-body');
    if (!tournaments.length) {
      body.innerHTML = '<tr><td colspan="8" class="text-center text-muted">Aucun tournoi trouvé</td></tr>';
      return;
    }

    body.innerHTML = tournaments.map(t => {
      const sourceIcon = t.source === 'startgg' ? '🟣' : t.source === 'challonge' ? '🟠' : '🔵';
      const sourceName = t.sourceLabel || t.source;
      const statusClass = { 'terminé': 'muted', 'en cours': 'warning', 'à venir': 'info' }[t.status] || 'muted';
      const formatDay = d => new Date(d).toLocaleDateString('fr-FR');
      const date = t.startDate
        ? `${formatDay(t.startDate)}${t.endDate && formatDay(t.endDate) !== formatDay(t.startDate) ? ` → ${formatDay(t.endDate)}` : ''}`
        : '-';
      const gameName = [t.gameShortName || t.gameSlug || t.gameName || '-', ...(t.otherGameSlugs || [])].join(' × ');
      const externalUrl = t.url || (t.startggSlug ? `https://start.gg/${t.startggSlug}` : null);

      return `<tr>
        <td>
          <strong>${this.escapeHtml(t.name)}</strong>
          ${externalUrl ? `<br>${this.renderExternalLink(externalUrl, `↗ Voir sur ${sourceName}`, 'text-muted', 'style="font-size:0.75rem;"')}` : ''}
        </td>
        <td>
          <span class="badge badge-${t.source === 'startgg' ? 'info' : t.source === 'challonge' ? 'warning' : 'muted'}">${sourceIcon} ${this.escapeHtml(sourceName)}</span>
          ${t.scheduleSite ? `<div class="text-muted table-sub">+ ${this.escapeHtml(t.scheduleSite)}</div>` : ''}
        </td>
        <td>${this.escapeHtml(gameName)}</td>
        <td>${t.participantsCount || '-'}</td>
        <td>${t.matchCount || '-'}</td>
        <td>
          <span class="badge badge-${statusClass}">${this.escapeHtml(t.status || '-')}</span>
          ${t.state ? `<div class="text-muted table-sub" data-tooltip="État donné par la plateforme">${this.escapeHtml(t.state)}</div>` : ''}
        </td>
        <td>${date}</td>
        <td class="table-actions">
          <a class="icon-btn" href="/tournaments/${encodeURIComponent(t._id)}" target="_blank" rel="noopener" data-tooltip="Page publique" aria-label="Page publique">🌐</a>
          <button class="icon-btn" data-click="tmOpenLinking" data-args="${admin.attrArgs([String(t._id)])}" data-tooltip="Rattacher les courses" aria-label="Rattacher les courses">🔗</button>
          <button class="icon-btn" data-click="tmShowDetail" data-args="${admin.attrArgs([String(t._id)])}" data-tooltip="Détails du tournoi" aria-label="Détails du tournoi">ℹ️</button>
          <button class="icon-btn" data-click="tmShowEditGame" data-args="${admin.attrArgs([String(t._id), String(t.gameSlug || ''), (t.otherGameSlugs || []).join(',')])}" data-tooltip="Changer le jeu associé" aria-label="Changer le jeu associé">🎮</button>
          <button class="icon-btn icon-btn-danger" data-click="tmDeleteTournament" data-args="${admin.attrArgs([String(t._id), String(t.name)])}" data-tooltip="Supprimer" aria-label="Supprimer">🗑️</button>
        </td>
      </tr>`;
    }).join('');
  },

  // The tournament in the Race ↔ Match tab
  tmOpenLinking(id) {
    this.navigateTo('race-linking');
    this.rlSelectTournament(id);
  },

  // ==================== MULTIWORLD RACES ====================

  async mwLoad(page = 1) {
    const filter = document.getElementById('mw-filter')?.value || 'untied';
    const list = document.getElementById('mw-list');
    const requestId = this.mwRequest = (this.mwRequest || 0) + 1;
    try {
      await this.mwLoadGames();
      const params = new URLSearchParams({ filter, page, limit: 25 });
      const response = await fetch(`/api/admin/multiworld-races?${params}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed');
      const data = await response.json();
      if (requestId !== this.mwRequest) return;
      this.mwRaces = new Map(data.races.map(race => [race._id, race]));
      const c = data.counts || {};
      document.getElementById('mw-counts').textContent =
        `${c.untied ?? 0} à rattacher · ${c.tied ?? 0} rattachées (dont ${c.manual ?? 0} à la main) · ${c.all ?? 0} au total`;
      list.innerHTML = data.races.length
        ? data.races.map(race => this.mwRaceHtml(race)).join('')
        : '<p class="text-muted">Aucune course.</p>';
      this.mwRenderPagination(data.pagination);
    } catch (error) {
      console.error('Error loading multiworld races:', error);
      this.showToast('Erreur lors du chargement des courses multiworld', 'error');
    }
  },

  // Game picker options: "<id>" with the game's label
  async mwLoadGames() {
    if (this.mwGameLabels) return;
    const response = await fetch('/api/admin/games?limit=5000&fields=light', {
      headers: { 'Authorization': `Bearer ${this.token}` }
    });
    if (!response.ok) throw new Error('Failed to load games');
    const data = await response.json();
    const label = g => g.randomizer?.displayName || g.randomizer?.shortName || g.name || g.id;
    this.mwGameLabels = new Map((data.games || []).map(g => [g.id, label(g)]));
    document.getElementById('mw-games').innerHTML = (data.games || [])
      .map(g => `<option value="${this.escapeHtml(g.id)}">${this.escapeHtml(label(g))}</option>`).join('');
  },

  mwRaceHtml(race) {
    const esc = v => this.escapeHtml(v == null ? '' : String(v));
    const date = race.startedAt ? new Date(race.startedAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : 'sans date';
    const source = race.gamesSource === 'manual' ? 'à la main' : race.games.length ? 'synchro' : '';
    const chips = race.games.length
      ? race.games.map(id => `<span class="mw-chip">${esc(this.mwGameLabels?.get(id) || id)} <code>${esc(id)}</code>
          <button type="button" class="mw-chip-remove" title="Retirer" data-click="mwRemoveGame" data-args="${this.attrArgs([race._id, id])}">×</button></span>`).join('')
      : `<span class="text-muted">${race.gamesSource === 'manual' ? 'Aucun jeu (choisi à la main)' : 'Aucun jeu'}</span>`;
    const rooms = race.rooms.length
      ? `<div class="mw-line text-muted">Rooms : ${race.rooms.map(room => `${esc(room.id)} → ${room.missing ? 'introuvable' : esc(room.games.join(', ') || 'aucun jeu')}`).join(' ; ')}</div>`
      : '';
    return `
      <div class="mw-race" id="mw-race-${esc(race._id)}">
        <div class="mw-race-head">
          <a href="https://racetime.gg${esc(race.url)}" target="_blank" rel="noopener noreferrer">${esc(race.name)}</a>
          <span class="text-muted">${esc(date)} · ${race.entrantCount} participant(s)</span>
        </div>
        <div class="mw-line"><strong>${esc(race.goal || 'Sans goal')}</strong></div>
        ${race.info ? `<div class="mw-info">${esc(race.info)}</div>` : ''}
        ${rooms}
        ${race.entrants.length ? `<div class="mw-line text-muted">${esc(race.entrants.join(', '))}${race.entrantCount > race.entrants.length ? '…' : ''}</div>` : ''}
        <div class="mw-games">${chips}${source ? `<span class="mw-source text-muted">(${source})</span>` : ''}</div>
        <div class="mw-actions">
          <input type="text" class="form-input mw-input" id="mw-input-${esc(race._id)}" list="mw-games" placeholder="Id du jeu…" autocomplete="off">
          <button type="button" class="btn btn-sm btn-primary" data-click="mwAddGame" data-args="${this.attrArgs([race._id])}">Ajouter</button>
          <button type="button" class="btn btn-sm btn-outline" data-click="mwSetNoGame" data-args="${this.attrArgs([race._id])}">Aucun jeu</button>
          ${race.gamesSource === 'manual' ? `<button type="button" class="btn btn-sm btn-ghost" data-click="mwReset" data-args="${this.attrArgs([race._id])}">Rendre à la synchro</button>` : ''}
        </div>
      </div>`;
  },

  async mwSave(raceId, body) {
    try {
      const response = await fetch(`/api/admin/multiworld-races/${encodeURIComponent(raceId)}`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed');
      const race = this.mwRaces.get(raceId);
      race.games = data.games || [];
      race.gamesSource = data.gamesSource;
      document.getElementById(`mw-race-${raceId}`).outerHTML = this.mwRaceHtml(race);
      this.showToast(body.reset ? 'Course rendue à la synchro (prochain passage)' : 'Course enregistrée', 'success');
    } catch (error) {
      this.showToast(`Erreur : ${error.message}`, 'error');
    }
  },

  mwAddGame(raceId) {
    const input = document.getElementById(`mw-input-${raceId}`);
    const id = (input?.value || '').trim().toLowerCase();
    if (!id) return;
    if (this.mwGameLabels && !this.mwGameLabels.has(id)) {
      this.showToast(`Jeu inconnu : ${id}`, 'error');
      return;
    }
    const race = this.mwRaces.get(raceId);
    this.mwSave(raceId, { games: [...new Set([...race.games, id])] });
  },

  mwRemoveGame(raceId, gameId) {
    const race = this.mwRaces.get(raceId);
    this.mwSave(raceId, { games: race.games.filter(id => id !== gameId) });
  },

  mwSetNoGame(raceId) {
    this.mwSave(raceId, { games: [] });
  },

  mwReset(raceId) {
    this.mwSave(raceId, { reset: true });
  },

  mwRenderPagination(pagination) {
    const container = document.getElementById('mw-pagination');
    if (!pagination || pagination.pages <= 1) { container.innerHTML = ''; return; }
    const { page, pages, total } = pagination;
    let html = '<div class="pagination">';
    if (page > 1) html += `<button class="btn btn-sm btn-outline" data-click="mwLoad" data-args="${this.attrArgs([page - 1])}">← Précédent</button>`;
    html += `<span class="pagination-info">Page ${page} / ${pages} (${total} courses)</span>`;
    if (page < pages) html += `<button class="btn btn-sm btn-outline" data-click="mwLoad" data-args="${this.attrArgs([page + 1])}">Suivant →</button>`;
    html += '</div>';
    container.innerHTML = html;
  },

  tmRenderPagination(page, totalPages, total) {
    const container = document.getElementById('tm-pagination');
    if (totalPages <= 1) { container.innerHTML = ''; return; }

    let html = '<div class="pagination">';
    if (page > 1) html += `<button class="btn btn-sm btn-outline" data-click="tmLoadTournaments" data-args="${admin.attrArgs([page - 1])}">← Précédent</button>`;
    html += `<span class="pagination-info">Page ${page} / ${totalPages} (${total} tournois)</span>`;
    if (page < totalPages) html += `<button class="btn btn-sm btn-outline" data-click="tmLoadTournaments" data-args="${admin.attrArgs([page + 1])}">Suivant →</button>`;
    html += '</div>';
    container.innerHTML = html;
  },

  // Import
  tmShowImportModal() {
    document.getElementById('tm-import-modal').style.display = 'flex';
    document.getElementById('tm-import-url').value = '';
    document.getElementById('tm-import-preview').style.display = 'none';
    document.getElementById('tm-import-error').style.display = 'none';
    document.getElementById('tm-import-success').style.display = 'none';
    document.getElementById('tm-import-confirm-btn').disabled = true;
    this.tmImportPreviewData = null;

    // Populate games dropdown
    const select = document.getElementById('tm-import-game');
    select.innerHTML = '<option value="">Sélectionner un jeu...</option>';
    const games = this.tmGamesCache || [];
    games.forEach(g => {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = `${g.randomizer?.shortName || g.name} (${g.id})`;
      select.appendChild(opt);
    });
  },

  tmCloseImportModal() {
    document.getElementById('tm-import-modal').style.display = 'none';
  },

  async tmPreviewImport() {
    const url = document.getElementById('tm-import-url').value.trim();
    const errorEl = document.getElementById('tm-import-error');
    const previewEl = document.getElementById('tm-import-preview');
    const successEl = document.getElementById('tm-import-success');
    errorEl.style.display = 'none';
    previewEl.style.display = 'none';
    successEl.style.display = 'none';
    document.getElementById('tm-import-confirm-btn').disabled = true;

    if (!url) { errorEl.textContent = 'Veuillez saisir une URL.'; errorEl.style.display = 'block'; return; }

    const btn = document.getElementById('tm-import-preview-btn');
    btn.disabled = true;
    btn.textContent = '⏳ Chargement...';

    try {
      const response = await fetch('/api/admin/tournaments-mgmt/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
        body: JSON.stringify({ url })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur');

      this.tmImportPreviewData = data;

      let previewHtml = '';
      if (data.alreadyImported) {
        previewHtml += '<p class="text-muted">⚠️ Ce tournoi est déjà importé. L\'import mettra à jour les données existantes.</p>';
      }

      if (data.source === 'startgg') {
        const p = data.preview;
        previewHtml += `<p><strong>${this.escapeHtml(p.name)}</strong></p>`;
        previewHtml += `<p class="text-muted">📅 ${p.startDate ? new Date(p.startDate).toLocaleDateString('fr-FR') : '?'} — 👥 ${p.numAttendees || '?'} participants</p>`;
        if (p.events?.length) {
          previewHtml += '<ul>';
          p.events.forEach(e => {
            previewHtml += `<li>${this.escapeHtml(e.name)} — ${e.numEntrants || '?'} entrants, ${e.setsTotal || '?'} sets${e.game ? ` (${this.escapeHtml(e.game.name)})` : ''}</li>`;
          });
          previewHtml += '</ul>';
        }
      } else {
        const p = data.preview;
        previewHtml += `<p><strong>${this.escapeHtml(p.name)}</strong></p>`;
        previewHtml += `<p class="text-muted">Type: ${this.escapeHtml(p.tournamentType || '?')} — État: ${this.escapeHtml(p.state || '?')} — 👥 ${this.escapeHtml(p.participantsCount || '?')} participants</p>`;
        if (p.gameName) previewHtml += `<p class="text-muted">🎮 ${this.escapeHtml(p.gameName)}</p>`;
      }

      document.getElementById('tm-import-preview-title').textContent = `Prévisualisation (${data.source === 'startgg' ? 'start.gg' : 'Challonge'})`;
      document.getElementById('tm-import-preview-content').innerHTML = previewHtml;
      previewEl.style.display = 'block';
      document.getElementById('tm-import-confirm-btn').disabled = false;

    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.style.display = 'block';
    } finally {
      btn.disabled = false;
      btn.textContent = '👁 Prévisualiser';
    }
  },

  async tmConfirmImport() {
    const url = document.getElementById('tm-import-url').value.trim();
    const gameSlug = document.getElementById('tm-import-game').value;
    const errorEl = document.getElementById('tm-import-error');
    const successEl = document.getElementById('tm-import-success');
    errorEl.style.display = 'none';
    successEl.style.display = 'none';

    if (!url) { errorEl.textContent = 'URL requise'; errorEl.style.display = 'block'; return; }
    if (!gameSlug) { errorEl.textContent = 'Veuillez sélectionner un jeu.'; errorEl.style.display = 'block'; return; }

    const btn = document.getElementById('tm-import-confirm-btn');
    btn.disabled = true;
    btn.textContent = '⏳ Import en cours...';

    try {
      const response = await fetch('/api/admin/tournaments-mgmt/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
        body: JSON.stringify({ url, gameSlug })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur');

      successEl.textContent = `✅ Tournoi "${data.tournament.name}" importé avec succès !`;
      successEl.style.display = 'block';
      document.getElementById('tm-import-preview').style.display = 'none';

      // Refresh list after short delay
      setTimeout(() => {
        this.tmCloseImportModal();
        this.tmLoadTournaments(1);
      }, 1500);

    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = '📥 Importer';
    }
  },

  // Detail
  async tmShowDetail(id) {
    document.getElementById('tm-detail-modal').style.display = 'flex';
    document.getElementById('tm-detail-content').innerHTML = '<p class="text-muted">Chargement...</p>';

    try {
      const response = await fetch(`/api/admin/tournaments-mgmt/${id}`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Failed to load tournament');
      const t = await response.json();

      const sourceLabel = t.source === 'startgg' ? 'start.gg' : t.source === 'challonge' ? 'Challonge' : t.source;
      const externalUrl = t.fullUrl || t.url || (t.startggSlug ? `https://start.gg/${t.startggSlug}` : null);

      let html = `
        <div class="tm-detail-grid">
          <div class="tm-detail-field"><span class="tm-detail-label">Source</span><span>${this.escapeHtml(sourceLabel)}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Jeu</span><span>${this.escapeHtml(t.gameSlug || t.gameName || '-')}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Participants</span><span>${t.participantsCount || (t.participants || []).length || '-'}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Matchs</span><span>${t.matchCountTotal || '-'}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Races liées</span><span>${t.linkedRaces || 0}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">État</span><span>${this.escapeHtml(t.state || '-')}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Date début</span><span>${t.startDate ? new Date(t.startDate).toLocaleDateString('fr-FR') : '-'}</span></div>
          <div class="tm-detail-field"><span class="tm-detail-label">Date fin</span><span>${t.endDate ? new Date(t.endDate).toLocaleDateString('fr-FR') : '-'}</span></div>
          ${externalUrl ? `<div class="tm-detail-field"><span class="tm-detail-label">Lien externe</span>${this.renderExternalLink(externalUrl, `↗ Voir sur ${sourceLabel}`)}</div>` : ''}
          <div class="tm-detail-field"><span class="tm-detail-label">Importé le</span><span>${t.source?.importedAt ? new Date(t.source.importedAt).toLocaleDateString('fr-FR') : t.createdAt ? new Date(t.createdAt).toLocaleDateString('fr-FR') : '-'}</span></div>
        </div>
      `;

      // Show phases if present
      if (t.phases?.length) {
        html += '<h4 style="margin-top:1rem;">Phases</h4><ul>';
        t.phases.forEach(p => { html += `<li>${this.escapeHtml(p.name)} (${p.bracketType || '?'}) — ${p.numSeeds || '?'} seeds</li>`; });
        html += '</ul>';
      }

      document.getElementById('tm-detail-title').textContent = t.name;
      document.getElementById('tm-detail-content').innerHTML = html;

    } catch (error) {
      document.getElementById('tm-detail-content').innerHTML = '<p class="text-muted">❌ Erreur de chargement</p>';
    }
  },

  tmCloseDetailModal() {
    document.getElementById('tm-detail-modal').style.display = 'none';
  },

  // Edit game association
  async tmShowEditGame(tournamentId, currentGameSlug, otherGameSlugs = '') {
    document.getElementById('tm-edit-game-modal').style.display = 'flex';
    document.getElementById('tm-edit-game-tournament-id').value = tournamentId;

    const select = document.getElementById('tm-edit-game-select');
    const othersSelect = document.getElementById('tm-edit-other-games-select');
    select.innerHTML = '<option value="">Aucun jeu (dissocier)</option>';
    othersSelect.innerHTML = '';
    const others = new Set(String(otherGameSlugs || '').split(',').filter(Boolean));
    const games = this.tmGamesCache || [];
    games.forEach(g => {
      const label = `${g.randomizer?.shortName || g.name} (${g.id})`;
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = label;
      if (g.id === currentGameSlug) opt.selected = true;
      select.appendChild(opt);
      const otherOpt = document.createElement('option');
      otherOpt.value = g.id;
      otherOpt.textContent = label;
      if (others.has(g.id)) otherOpt.selected = true;
      othersSelect.appendChild(otherOpt);
    });
  },

  tmCloseEditGameModal() {
    document.getElementById('tm-edit-game-modal').style.display = 'none';
  },

  async tmSaveGameAssociation() {
    const tournamentId = document.getElementById('tm-edit-game-tournament-id').value;
    const gameSlug = document.getElementById('tm-edit-game-select').value;
    const otherGameSlugs = [...document.getElementById('tm-edit-other-games-select').selectedOptions].map(opt => opt.value);

    try {
      const response = await fetch(`/api/admin/tournaments-mgmt/${tournamentId}/game`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.token}` },
        body: JSON.stringify({ gameSlug, otherGameSlugs })
      });
      if (!response.ok) throw new Error('Erreur lors de la sauvegarde');

      this.tmCloseEditGameModal();
      this.tmLoadTournaments();
      this.showToast('Jeu modifié avec succès', 'success');
    } catch (error) {
      this.showToast(error.message, 'error');
    }
  },

  // Delete
  async tmDeleteTournament(id, name) {
    if (!confirm(`Supprimer le tournoi "${name}" ?\n\nLes races liées seront dissociées mais pas supprimées.`)) return;

    try {
      const response = await fetch(`/api/admin/tournaments-mgmt/${id}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}` }
      });
      if (!response.ok) throw new Error('Erreur lors de la suppression');

      this.showToast(`Tournoi "${name}" supprimé`, 'success');
      this.tmLoadTournaments();
    } catch (error) {
      this.showToast(error.message, 'error');
    }
  }
};

// Initialize on load
document.addEventListener('DOMContentLoaded', () => admin.init());
