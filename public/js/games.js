// games.js
// Affiche la liste des jeux avec tri
document.addEventListener('DOMContentLoaded', async () => {
  const grid = document.getElementById('games-grid');
  const sortSelect = document.getElementById('sort-select');
  const filterInput = document.getElementById('games-filter');
  const countEl = document.getElementById('games-count');

  // i18n.js loads async: English until it is ready
  function tr(key, fallback, params = {}) {
    if (window.i18n && typeof window.i18n.t === 'function') return window.i18n.t(key, params, fallback);
    return fallback.replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
  }
  function locale() {
    return (window.i18n && window.i18n.getLanguage) ? window.i18n.getLanguage() : undefined;
  }
  function formatCount(n) {
    return Number(n || 0).toLocaleString(locale());
  }
  
  const loadingText = (typeof i18n !== 'undefined' && typeof i18n.t === 'function') 
    ? i18n.t('common.loading', {}, 'Loading...')
    : 'Loading...';
  grid.innerHTML = `<div class="loading">${loadingText}</div>`;
  
  const STATS_WAIT_MS = 400;

  // Store games data and stream stats globally for sorting
  let gamesData = [];
  let streamStats = {}; // { gameId: { streamers: number, viewers: number } }
  
  // A missing cover hides the image and shows the id instead (data-fallback)
  function getGameImage(game) {
    return `/assets/covers/${encodeURIComponent((game.id || '').toLowerCase())}.webp`;
  }

  function sanitizeExternalUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';

    try {
      const parsed = new URL(raw, window.location.origin);
      if (!/^https?:$/i.test(parsed.protocol)) return '';
      return parsed.href;
    } catch {
      return '';
    }
  }
  
  // By the year shown on the game's page, then by the exact date within that year when it
  // is known. Games without a year always come last.
  function compareReleases(a, b, direction) {
    const yearOf = (game) => game.official?.releaseYear;
    const dateOf = (game) => Date.parse(game.official.releaseDate) || Date.UTC(yearOf(game), 0);
    if (!yearOf(a) || !yearOf(b)) return (yearOf(a) ? 0 : 1) - (yearOf(b) ? 0 : 1);
    return direction * ((yearOf(a) - yearOf(b)) || (dateOf(a) - dateOf(b)));
  }

  function sortGames(games, sortBy) {
    const sorted = [...games];
    switch (sortBy) {
      case 'name-asc':
        sorted.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        break;
      case 'streamers-desc':
        sorted.sort((a, b) => (streamStats[b.id]?.streamers || 0) - (streamStats[a.id]?.streamers || 0));
        break;
      case 'streamers-asc':
        sorted.sort((a, b) => (streamStats[a.id]?.streamers || 0) - (streamStats[b.id]?.streamers || 0));
        break;
      case 'viewers-desc':
        sorted.sort((a, b) => (streamStats[b.id]?.viewers || 0) - (streamStats[a.id]?.viewers || 0));
        break;
      case 'viewers-asc':
        sorted.sort((a, b) => (streamStats[a.id]?.viewers || 0) - (streamStats[b.id]?.viewers || 0));
        break;
      case 'races-desc':
        sorted.sort((a, b) => (b.totalRaces || 0) - (a.totalRaces || 0));
        break;
      case 'races-asc':
        sorted.sort((a, b) => (a.totalRaces || 0) - (b.totalRaces || 0));
        break;
      case 'tournaments-desc':
        sorted.sort((a, b) => (b.totalTournaments || 0) - (a.totalTournaments || 0));
        break;
      case 'tournaments-asc':
        sorted.sort((a, b) => (a.totalTournaments || 0) - (b.totalTournaments || 0));
        break;
      case 'release-desc':
        sorted.sort((a, b) => compareReleases(a, b, -1));
        break;
      case 'release-asc':
        sorted.sort((a, b) => compareReleases(a, b, 1));
        break;
      default:
        sorted.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }
    return sorted;
  }
  
  // Lowercase without accents, so a search typed without accents still finds the name
  function normalize(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  // Every name a game goes by: abbreviation, short name, full name...
  function searchableText(game) {
    const r = game.randomizer || {};
    return normalize([game.id, game.name, game.official?.name, r.displayName, r.shortName, r.tinyName, r.name].filter(Boolean).join(' | '));
  }

  function filterGames(games) {
    const words = normalize(filterInput ? filterInput.value : '').split(/\s+/).filter(Boolean);
    if (!words.length) return games;
    return games.filter(game => {
      const text = searchableText(game);
      return words.every(word => text.includes(word));
    });
  }

  // Search and sort are kept in the history entry (not the URL): a back navigation or a reload
  // that rebuilds the page finds them there, while a fresh visit starts empty
  const savedState = history.state || {};
  if (filterInput && typeof savedState.q === 'string') filterInput.value = savedState.q;
  if (savedState.sort && [...sortSelect.options].some(o => o.value === savedState.sort)) sortSelect.value = savedState.sort;

  function saveState() {
    history.replaceState({
      ...(history.state || {}),
      q: filterInput ? filterInput.value : '',
      sort: sortSelect.value,
      scrollY: window.scrollY
    }, '');
  }

  // The grid is rendered after a fetch, too late for the browser to restore the scroll by itself
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let pendingScroll = typeof savedState.scrollY === 'number' ? savedState.scrollY : null;
  const dropPendingScroll = () => { pendingScroll = null; };
  ['wheel', 'touchstart', 'keydown'].forEach(type => window.addEventListener(type, dropPendingScroll, { once: true, passive: true }));
  window.addEventListener('pagehide', saveState);

  // Filter, sort, render and update the count
  function renderCurrent() {
    const shown = sortGames(filterGames(gamesData), sortSelect.value);
    renderGames(shown);
    if (countEl) {
      countEl.textContent = shown.length === gamesData.length
        ? tr('games.count', '{count} games', { count: formatCount(gamesData.length) })
        : tr('games.countFiltered', '{count} of {total} games', { count: formatCount(shown.length), total: formatCount(gamesData.length) });
    }
    if (pendingScroll !== null) window.scrollTo(0, pendingScroll);
  }

  function onControlsChange() {
    saveState();
    renderCurrent();
  }

  function gameCard(game) {
    const id = (game.id || '').toLowerCase();
    // Afficher randomizer.shortName sur la page liste
    const displayTitle = game.randomizer?.shortName || game.randomizer?.displayName || `${game.name} Randomizer`;
    // Afficher le nom complet du jeu en sous-titre
    const gameName = game.official?.name || game.name;
    const stats = streamStats[game.id] || { streamers: 0, viewers: 0 };
    const website = sanitizeExternalUrl(game.website);

    return `
      <div class="game-card" data-game-id="${escHtml(id)}" style="display:flex;flex-direction:column;align-items:center;cursor:pointer;overflow:hidden;">
        <img src="${escHtml(getGameImage(game))}" alt="${escHtml(game.name)}" width="256" height="360" loading="lazy" decoding="async" style="width:256px;max-width:100%;height:auto;aspect-ratio:256/360;object-fit:cover;border-radius:12px;box-shadow:0 2px 12px #0003;display:block;"
             data-fallback="hide-show-next">
        <div style="display:none;width:256px;max-width:100%;height:auto;aspect-ratio:256/360;background:#1f2937;border-radius:12px;box-shadow:0 2px 12px #0003;align-items:center;justify-content:center;font-size:2.5rem;font-weight:bold;color:#6b7280;text-transform:uppercase;padding:0 0.5rem;box-sizing:border-box;"><span class="poster-missing-name">${escHtml(id)}</span></div>
        <h2 style="color:#fbbf24;font-size:1.3rem;font-weight:bold;margin:1rem 0 0.5rem 0;text-align:center;"><a class="game-card-title" href="/games/${encodeURIComponent(game.id)}" style="color:inherit;font-size:inherit;text-decoration:none;">${escHtml(displayTitle)}</a></h2>
        <p style="color:#d1d5db;font-size:1rem;text-align:center;margin:0 0 0.5rem 0;">${escHtml(gameName)}</p>
        <div style="display:flex;gap:1rem;color:#9ca3af;font-size:0.85rem;margin-bottom:0.5rem;">
          <span title="${escHtml(tr('games.legendRaces', 'races'))}">🏁 ${formatCount(game.totalRaces)}</span>
          <span title="${escHtml(tr('games.legendTournaments', 'tournaments'))}">🏆 ${formatCount(game.totalTournaments)}</span>
          ${stats.streamers > 0 ? `<span title="${escHtml(tr('games.legendLive', 'live streams'))}">📺 ${formatCount(stats.streamers)}</span>` : ''}
        </div>
        ${website ? `<a class="official-link" href="${escHtml(website)}" target="_blank" rel="noopener noreferrer" data-hover-style="color:#fbbf24;textDecorationColor:#fbbf24" data-rest-style="color:#60a5fa;textDecorationColor:#60a5fa" style="color:#60a5fa;text-decoration:underline;transition:color 0.2s,text-decoration-color 0.2s;">${typeof i18n !== 'undefined' ? i18n.t('common.officialSite') : 'Official site'} →</a>` : ''}
      </div>
    `;
  }

  const showCards = createCardList(grid, gameCard);

  function renderGames(games) {
    // Every card above the visitor is drawn, so that the page keeps its exact place
    showCards(games, pendingScroll ?? window.scrollY);
    if (games.length) return;
    const noGamesText = (typeof i18n !== 'undefined' && typeof i18n.t === 'function')
      ? i18n.t('common.noGamesFound', {}, 'No games found')
      : 'No games found';
    grid.innerHTML = `<div class="loading">${noGamesText}</div>`;
  }

  // Live streams and viewers of each game
  async function loadStreamStats() {
    try {
      const res = await fetch('/api/streams/stats/by-game');
      if (res.ok) streamStats = (await res.json()).stats || {};
    } catch (e) {
      console.warn('Live streams of the games unavailable:', e);
    }
  }

  try {
    const statsRequest = loadStreamStats();
    const gamesRes = await fetch('/api/games/with-stats?view=cards');
    const gamesJson = await gamesRes.json();
    gamesData = gamesJson.games || [];

    // The default order needs the live streams: a moment for them to come, rather than
    // cards changing places under the visitor's eyes
    const statsInTime = await Promise.race([
      statsRequest.then(() => true),
      new Promise(resolve => setTimeout(resolve, STATS_WAIT_MS, false))
    ]);
    renderCurrent();

    sortSelect.addEventListener('change', onControlsChange);
    if (filterInput) filterInput.addEventListener('input', onControlsChange);
    // Count and tooltips arrive with the translations
    window.addEventListener('languageChanged', () => {
      if (filterInput) filterInput.setAttribute('aria-label', tr('games.searchPlaceholder', 'Search a game or a randomizer...'));
      renderCurrent();
    });

    if (!statsInTime) {
      await statsRequest;
      renderCurrent();
    }
    pendingScroll = null;

  } catch (e) {
    const errText = (typeof i18n !== 'undefined' && typeof i18n.t === 'function') ? i18n.t('common.error') : 'Loading error';
    grid.innerHTML = `<div class="loading">${escHtml(errText)}</div>`;
  }
});
