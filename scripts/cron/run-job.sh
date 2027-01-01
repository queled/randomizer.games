#!/usr/bin/env bash
# Tâches récurrentes du serveur de production, lancées par la crontab
# (voir docs/DEPLOYMENT.md).
#
# Usage : scripts/cron/run-job.sh <tâche>
#   racetime              nouvelles courses racetime.gg            (toutes les 5 min)
#   tournaments-update    tournois actifs + rattachement des courses (toutes les 15 min)
#   schedule-sites        restreams SpeedGaming, horaires, restreams et VOD des races (Mido's House, Hyrule Town Hall), saisons de ligue, VOD Speedrace, plannings localhorst et iCal (toutes les 15 min)
#   race-vods             VOD Twitch des joueurs, restreams trouvés sur Twitch (toutes les 30 min)
#   tournaments-discover  nouveaux tournois des 2 derniers jours, séries async, saisons de ligue, runs GDQ et leurs restreams en français, chaînes YouTube de restream (tous les jours)
#   tournaments-organizers  autres tournois des organisateurs des tournois start.gg en base (le lundi)
#   rando-list            cache rando-list, si le dépôt a changé    (tous les jours)
#   archipelago           jeux d'archipelago.gg et multiworld.gg, puis APWorlds communautaires (tous les jours)
#   players               joueurs et profils racetime.gg, comptes des participants (tous les jours)
#   challonge-check       une requête pour savoir si le quota Challonge est revenu (tous les jours)
#   backup                mongodump avec rotation                   (toutes les nuits)
#   publish-assets        récupère les jaquettes et histoires poussées sur main, commite et pousse celles écrites sur le serveur (tous les jours, après archipelago)
#   project-releases      versions des projets liés aux fiches (GitHub, GitLab, GameBanana, Nexus Mods) : dernière version en bas des histoires (tous les jours)
#   history-dossiers      prochaines fiches à documenter et histoires à mettre à jour, avec leurs sources, pour la tâche planifiée des histoires (tous les jours, après project-releases)
#   indexnow              signale à Bing, Yandex… les pages nouvelles ou modifiées du sitemap (tous les jours)
#
# Chaque tâche écrit dans $LOG_DIR/<tâche>.log (~/logs par défaut). Un verrou
# empêche deux exécutions simultanées : si la précédente tourne encore, la
# nouvelle s'arrête sans rien faire.

set -uo pipefail

APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
LOG_DIR="${LOG_DIR:-$HOME/logs}"
JOB="${1:-}"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

run_racetime() {
  timeout 10m node scripts/sync-racetime-global.js
}

run_tournaments_update() {
  local status=0
  timeout 10m node scripts/sync-tournaments.js --update-only || status=$?
  timeout 10m node scripts/auto-link-tournaments.js || status=$?
  return "$status"
}

run_schedule_sites() {
  local status=0
  timeout 3m node scripts/sync-speedgaming.js || status=$?
  # Crée les tournois dont sync-schedule-sites.js lit ensuite le planning
  timeout 4m node scripts/sync-midos-qualifiers.js || status=$?
  timeout 8m node scripts/sync-schedule-sites.js || status=$?
  timeout 5m node scripts/sync-midos-league.js --current || status=$?
  timeout 5m node scripts/sync-midos-events.js --active || status=$?
  timeout 2m node scripts/sync-speedrace.js || status=$?
  timeout 3m node scripts/sync-localhorst.js || status=$?
  timeout 3m node scripts/sync-ical-restreams.js || status=$?
  return "$status"
}

run_race_vods() {
  local status=0
  timeout 10m node scripts/sync-race-vods.js || status=$?
  timeout 10m node scripts/sync-race-restreams.js || status=$?
  return "$status"
}

run_tournaments_discover() {
  local since
  since="$(date -u -d '-2 days' +%Y-%m-%d)"
  local status=0
  timeout 50m node scripts/discover-tournaments.js --since "$since" --max-pages 3 || status=$?
  timeout 5m node scripts/sync-alttpr-asyncs.js || status=$?
  timeout 10m node scripts/sync-alttpr-league.js --current || status=$?
  timeout 5m node scripts/sync-gdq-runs.js || status=$?
  timeout 5m node scripts/sync-esa-runs.js || status=$?
  timeout 5m node scripts/sync-marathon-restreams.js || status=$?
  timeout 15m node scripts/discover-youtube-restreamers.js --max-searches 40 || status=$?
  return "$status"
}

run_rando_list() {
  local dir="${RANDO_LIST_DIR:-$APP_DIR/scripts/tmp/rando-list}"
  local repo="${RANDO_LIST_REPO:-https://github.com/video-game-randomizers/rando-list.git}"
  local branch="${RANDO_LIST_BRANCH:-main}"

  if [ -d "$dir/.git" ]; then
    git -C "$dir" fetch --depth 1 origin "$branch" && git -C "$dir" reset --hard "origin/$branch" || return 1
  else
    mkdir -p "$(dirname "$dir")"
    git clone --depth 1 --branch "$branch" "$repo" "$dir" || return 1
  fi

  local commit check
  commit="$(git -C "$dir" rev-parse HEAD)"
  check="$(RANDO_LIST_DIR="$dir" node scripts/check-rando-list-changes.js --commit "$commit")"

  # Le script répond hasChanges=true en cas de doute : on ne saute la
  # synchronisation que s'il confirme que ce commit est déjà en base.
  if [[ "$check" == *'"hasChanges":false'* ]]; then
    log "rando-list inchangé ($commit)"
    return 0
  fi

  RANDO_LIST_DIR="$dir" timeout 15m node scripts/sync-rando-list.js
}

run_archipelago() {
  local status=0
  timeout 10m node scripts/sync-archipelago-games.js || status=$?
  # Après : il s'appuie sur les mondes que la synchro précédente vient de rattacher
  timeout 15m node scripts/sync-community-apworlds.js || status=$?
  return "$status"
}

run_players() {
  local status=0
  timeout 10m node scripts/sync-players-from-races.js || status=$?
  # 1/7 des profils par jour : chacun est relu chaque semaine
  timeout 40m node scripts/sync-racetime-profiles.js --stale-days 7 --limit 1200 || status=$?
  timeout 20m node scripts/link-participant-accounts.js --all --apply || status=$?
  return "$status"
}

run_tournaments_organizers() {
  timeout 30m node scripts/discover-tournaments.js --source organizers
}

run_challonge_check() {
  timeout 2m node scripts/check-challonge-quota.js
}

run_backup() {
  timeout 30m node scripts/backup-db.js
}

# Jaquettes et histoires écrites sur le serveur (admin, fetch-covers.js de la
# tâche archipelago) : commitées et poussées sur main, pour que le prochain
# git pull ne bute pas sur ces fichiers et que le dépôt les garde.
PUBLISHED_PATHS=(public/assets/covers public/data/history)

# Commits de main pas encore déployés qui ne touchent que des jaquettes, des
# histoires et leur suivi (data/history-*.json) (histoires écrites par la tâche planifiée hebdomadaire) : récupérés
# tout de suite, sans attendre un déploiement. Dès qu'il y a du code, rien ne
# bouge. Un fichier écrit sur le serveur au même endroit bloque aussi la
# récupération (git refuse de l'écraser) : on attend alors le déploiement.
deploy_assets_only() {
  local head base other
  head="$(git rev-parse HEAD)"
  base="$(git rev-parse origin/main)"
  [ "$head" != "$base" ] || return 0
  git merge-base --is-ancestor "$head" "$base" || return 0
  other="$(git diff --name-only "$head" "$base" | grep -v -e '^public/assets/covers/' -e '^public/data/history/' -e '^data/history-[a-z]*\.json$')"
  if [ -n "$other" ]; then
    log "main a des commits de code pas encore déployés : jaquettes et histoires récupérées au prochain déploiement"
    return 0
  fi
  if git merge -q --ff-only "$base"; then
    log "jaquettes et histoires de main récupérées : $(git rev-parse --short "$base")"
  else
    log "jaquettes et histoires de main non récupérées (fichiers du serveur au même endroit) : à déployer à la main"
  fi
}

run_publish_assets() {
  git fetch -q origin main || return 1
  deploy_assets_only
  if [ -z "$(git status --porcelain -- "${PUBLISHED_PATHS[@]}")" ]; then
    log "rien à publier"
    return 0
  fi
  local head base
  head="$(git rev-parse HEAD)"
  base="$(git rev-parse origin/main)"
  # Le serveur peut être en retard sur main (commits pas encore déployés),
  # mais pas en avance ni divergent
  if ! git merge-base --is-ancestor "$head" "$base"; then
    log "serveur divergent de origin/main : publication impossible, à régler à la main"
    return 1
  fi
  # Si main a changé ces fichiers depuis le déploiement, les versions du
  # serveur écraseraient les siennes : on attend le prochain déploiement
  if [ -n "$(git diff --name-only "$head" "$base" -- "${PUBLISHED_PATHS[@]}")" ]; then
    log "main a modifié des jaquettes ou histoires pas encore déployées : publication remise après le prochain déploiement"
    return 0
  fi

  # Commit construit sur origin/main dans un index à part : le code du
  # serveur (HEAD) ne bouge pas tant qu'il n'est pas déployé
  local index commit
  index="$(git rev-parse --git-dir)/publish-assets.index"
  rm -f "$index"
  if ! GIT_INDEX_FILE="$index" git read-tree "$base" ||
     ! GIT_INDEX_FILE="$index" git add -A -- "${PUBLISHED_PATHS[@]}"; then
    rm -f "$index"
    return 1
  fi
  GIT_INDEX_FILE="$index" git diff --cached --stat "$base" -- "${PUBLISHED_PATHS[@]}"
  commit="$(git -c user.name="randomizer.games server" -c user.email="server@randomizer.games" \
    commit-tree "$(GIT_INDEX_FILE="$index" git write-tree)" -p "$base" \
    -m "chore(assets): covers and histories written on the server")"
  rm -f "$index"
  [ -n "$commit" ] || return 1
  # Refusé si main a bougé entre-temps : rien n'a changé ici, nouvel essai demain
  git push -q origin "$commit:main" || return 1

  # Fichiers indexés tels que publiés : le prochain git pull --ff-only les
  # trouve déjà à jour au lieu de buter dessus
  git add -A -- "${PUBLISHED_PATHS[@]}" || return 1
  if [ "$head" = "$base" ]; then
    git merge -q --ff-only "$commit" || return 1
  fi
  log "publié : $(git rev-parse --short "$commit")"
}

run_project_releases() {
  timeout 30m node scripts/sync-project-releases.js
}

# La tâche planifiée cloud qui écrit les histoires ne peut pas joindre
# api.github.com : le serveur lui prépare un fichier statique du site
run_history_dossiers() {
  timeout 10m node scripts/history-candidates.js --dossiers --out public/data/history-dossiers.json
}

run_indexnow() {
  timeout 5m node scripts/submit-indexnow.js
}

case "$JOB" in
  racetime)             fn=run_racetime ;;
  tournaments-update)   fn=run_tournaments_update ;;
  schedule-sites)       fn=run_schedule_sites ;;
  race-vods)            fn=run_race_vods ;;
  tournaments-discover) fn=run_tournaments_discover ;;
  tournaments-organizers) fn=run_tournaments_organizers ;;
  rando-list)           fn=run_rando_list ;;
  archipelago)          fn=run_archipelago ;;
  players)              fn=run_players ;;
  challonge-check)      fn=run_challonge_check ;;
  backup)               fn=run_backup ;;
  publish-assets)       fn=run_publish_assets ;;
  project-releases)     fn=run_project_releases ;;
  history-dossiers)     fn=run_history_dossiers ;;
  indexnow)             fn=run_indexnow ;;
  *)
    echo "Usage: $0 <racetime|tournaments-update|schedule-sites|race-vods|tournaments-discover|tournaments-organizers|rando-list|archipelago|players|challonge-check|backup|publish-assets|project-releases|history-dossiers|indexnow>" >&2
    exit 2
    ;;
esac

mkdir -p "$LOG_DIR"
exec >>"$LOG_DIR/$JOB.log" 2>&1

exec 9>"${TMPDIR:-/tmp}/randomizer-$JOB.lock"
if ! flock -n 9; then
  log "$JOB : l'exécution précédente tourne encore, on passe"
  exit 0
fi

cd "$APP_DIR" || exit 1

# État de la dernière exécution, lu par la page de santé du panneau admin
# (services/job-health.js) : $LOG_DIR/status/<tâche>.json
STATUS_FILE="$LOG_DIR/status/$JOB.json"
mkdir -p "$LOG_DIR/status"

status_field() {
  sed -n "s/.*\"$1\": *\"\{0,1\}\([^\",}]*\).*/\1/p" "$STATUS_FILE" 2>/dev/null | head -n 1
}

write_status() {
  printf '{"job":"%s","state":"%s","startedAt":"%s","endedAt":"%s","exitCode":%s,"lastSuccessAt":"%s","consecutiveFailures":%s}\n' \
    "$JOB" "$1" "$started_at" "$2" "$3" "$last_success" "$failures" >"$STATUS_FILE.tmp" &&
    mv "$STATUS_FILE.tmp" "$STATUS_FILE"
}

last_success="$(status_field lastSuccessAt)"
failures="$(status_field consecutiveFailures)"
failures="${failures:-0}"
previous_end="$(status_field endedAt)"
previous_code="$(status_field exitCode)"
started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
write_status running "$previous_end" "${previous_code:-null}"

log "début $JOB"
"$fn"
status=$?
log "fin $JOB (code $status)"

if [ "$status" -eq 0 ]; then
  last_success="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  failures=0
else
  failures=$((failures + 1))
fi
write_status done "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$status"
exit "$status"
