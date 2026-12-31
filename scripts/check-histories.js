#!/usr/bin/env node
/**
 * Checks history files (public/data/history/<id>.json) the way the admin
 * does when it saves one (helpers/game-history.js), plus what the admin cannot
 * check: French and English in every text, at least one source, nothing the
 * normalization would drop. Exit code 1 if a file is wrong.
 *
 * The histories named on the command line, the ones being written or updated, must
 * also follow the rules that keep them readable over the years (docs/HISTORIES.md):
 * few events a year, no text that goes stale, no line added at every update.
 * --all only counts the ones that do not.
 *
 * Usage:
 *   node scripts/check-histories.js a b c     # these games
 *   node scripts/check-histories.js --all
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { normalizeHistory } = require('../helpers/game-history');
const { staleTexts, crowdedYears } = require('../helpers/history-signals');

const HISTORY_DIR = path.join(__dirname, '..', 'public', 'data', 'history');

function problems(raw) {
  const out = [];
  let history;
  try {
    history = normalizeHistory(raw);
  } catch (error) {
    return [error.message];
  }
  const bilingual = (value, where) => {
    if (typeof value === 'string') return;
    if (!value?.fr || !value?.en) out.push(`${where} : français et anglais attendus`);
  };
  if (!history.intro) out.push('intro manquante');
  else bilingual(history.intro, 'intro');
  if (!history.events.length) out.push('aucun événement');
  history.events.forEach((event, i) => {
    if (!event.date) out.push(`événement ${i + 1} : date manquante`);
    for (const key of ['title', 'text']) {
      if (!event[key]) out.push(`événement ${i + 1} : ${key} manquant`);
      else bilingual(event[key], `événement ${i + 1}, ${key}`);
    }
  });
  if ((raw.events || []).length !== history.events.length) out.push('événement vide ignoré par le site');
  if (!history.sources.length) out.push('aucune source');
  if ((raw.sources || []).length !== history.sources.length) out.push('source sans libellé ou sans URL');
  return out;
}

// An update adds one event at most: a second one takes the place of an older one
const ADDED_MAX = 1;

/** What makes a history too long or bound to go stale; `before` is the version it replaces, if any */
function styleProblems(history, before = null) {
  const out = [];
  for (const { year, count, max } of crowdedYears(history)) out.push(`${count} événements en ${year} : à regrouper (${max} au plus)`);
  for (const text of staleTexts(history)) out.push(`texte qui se périme (la dernière version est affichée automatiquement) : « ${text.slice(0, 80)} »`);
  const added = before ? (history.events || []).length - (before.events || []).length : 0;
  if (added > ADDED_MAX) out.push(`${added} événements de plus qu’avant : ${ADDED_MAX} au plus, regrouper avec les précédents`);
  return out;
}

// The history as last pushed, null for a new one
function pushedVersion(id) {
  for (const ref of ['origin/main', 'HEAD']) {
    try {
      return JSON.parse(execFileSync('git', ['show', `${ref}:public/data/history/${id}.json`], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 24 }));
    } catch { /* not there: a new history, or no such ref */ }
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const ids = args.includes('--all')
    ? fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
    : args;
  if (!ids.length) {
    console.error('Usage : node scripts/check-histories.js <id>… | --all');
    process.exit(2);
  }
  const all = args.includes('--all');
  let failed = 0;
  let toCondense = 0;
  for (const id of ids) {
    const file = path.join(HISTORY_DIR, `${id}.json`);
    let found;
    try {
      const history = JSON.parse(fs.readFileSync(file, 'utf8'));
      found = problems(history);
      if (all) toCondense += styleProblems(history).length ? 1 : 0;
      else found.push(...styleProblems(history, pushedVersion(id)));
    } catch (error) {
      found = [error.message];
    }
    if (found.length) {
      failed++;
      console.log(`❌ ${id} : ${found.join(' ; ')}`);
    } else if (!all) {
      console.log(`✅ ${id}`);
    }
  }
  console.log(`${ids.length - failed}/${ids.length} fichiers valides${toCondense ? `, ${toCondense} à regrouper ou à rafraîchir à leur prochaine mise à jour` : ''}`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = { problems, styleProblems };
