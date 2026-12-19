#!/usr/bin/env node
/**
 * Checks history files (public/data/history/<id>.json) the way the admin
 * does when it saves one (helpers/game-history.js), plus what the admin cannot
 * check: French and English in every text, at least one source, nothing the
 * normalization would drop. Exit code 1 if a file is wrong.
 *
 * Usage:
 *   node scripts/check-histories.js a b c     # these games
 *   node scripts/check-histories.js --all
 */

const fs = require('fs');
const path = require('path');
const { normalizeHistory } = require('../helpers/game-history');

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

function main() {
  const args = process.argv.slice(2);
  const ids = args.includes('--all')
    ? fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
    : args;
  if (!ids.length) {
    console.error('Usage : node scripts/check-histories.js <id>… | --all');
    process.exit(2);
  }
  let failed = 0;
  for (const id of ids) {
    const file = path.join(HISTORY_DIR, `${id}.json`);
    let found;
    try {
      found = problems(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      found = [error.message];
    }
    if (found.length) {
      failed++;
      console.log(`❌ ${id} : ${found.join(' ; ')}`);
    } else if (!args.includes('--all')) {
      console.log(`✅ ${id}`);
    }
  }
  console.log(`${ids.length - failed}/${ids.length} fichiers valides`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = { problems };
