# Architecture

Comment les données arrivent dans le site, où elles sont stockées, et quels scripts les entretiennent.

## Vue d'ensemble

```
 rando-list (GitHub)   racetime.gg   SpeedRunsLive   start.gg   Challonge   speedrun.com   Twitch
        │                   │              │            │           │            │           │
        ▼                   ▼              ▼            ▼           ▼            ▼           ▼
 ┌───────────────────────────────────────────────────────────────────────────────────────────────┐
 │  scripts/  —  lancés par la crontab du serveur, depuis le panneau admin, ou à la main          │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
                                              │
                                              ▼
                     MongoDB : games · races · tournaments · matches · players
                                     + rando_list_cache
                                              │
                                              ▼
                       server.js (Express) : API /api/* + pages statiques public/
```

| Source | Ce qu'on en tire |
|--------|------------------|
| [rando-list](https://github.com/video-game-randomizers/rando-list) | Liste des jeux et randomizers, sites officiels |
| [archipelago.gg](https://archipelago.gg/games) / [multiworld.gg](https://multiworld.gg/games) | Jeux jouables en multiworld Archipelago : pages, guides d'installation, wiki |
| [Tableur des APWorlds communautaires](https://docs.google.com/spreadsheets/d/1iuzDTOAvdoNe8Ne8i461qGNucg5OuEoF-Ikqs8aUQZw/edit) | Mondes distribués hors d'Archipelago : téléchargement, stabilité, trackers, guides, fil Discord |
| racetime.gg | Courses (en continu) et catégories de jeux |
| SpeedRunsLive | Historique des courses d'avant racetime.gg (import ponctuel) |
| start.gg / Challonge | Tournois, participants, matchs |
| [Mido's House](https://midos.house) | Horaires et restreams des races des tournois OoTR |
| [Hyrule Town Hall](https://hyruletownhall.com) | Le même outil pour d'autres jeux Zelda (ALTTPR, TWWR, MMR…) : horaires, restreams et nouveaux tournois |
| [SpeedGaming](https://speedgaming.org) | Liens des brackets (Challonge, start.gg) des tournois qu'il restreame, et son planning : matchs restreamés sur ses chaînes |
| [ALTTPR League](https://alttprleague.com) | Saisons de la ligue par équipes ALTTPR (Invitational, et Open sur open.alttprleague.com) : équipes, divisions, matchs et temps |
| [GDQ](https://tracker.gamesdonequick.com) | Runs randomizer des marathons Games Done Quick et leur VOD YouTube |
| [Speedrace](https://speedrace.deeplydevs.com) | VOD saisies par les restreamers de quelques tournois OoTR |
| [alttp.localhorst.tv](https://alttp.localhorst.tv) | Planning communautaire ALTTPR, Super Metroid Rando et SMZ3 (surtout allemand) : chaînes de restream de chaque room racetime.gg |
| Calendriers iCal | Plannings publics des chaînes de restream (ZeldaSpeedRuns FR et DE) : restreams des matchs, retrouvés sur racetime.gg |
| [ALttPR Asyncs](https://alttprasyncs.com) | Séries de seeds async ALTTPR : entraînements des tournois, qualifs live et leurs résultats async |
| speedrun.com | Plateformes, date de sortie, images des jeux |
| Twitch | Streams en direct, identifiants des jeux, VOD des restreams |
| YouTube | Restreams archivés sur YouTube une fois la rediffusion Twitch effacée, et contrôle des vidéos YouTube liées (`YOUTUBE_API_KEY`) |

### Adresses des pages et référencement

Les pages publiques ont des adresses propres, déclarées dans `helpers/site-routes.js` (et lues dans le navigateur par `public/js/site-urls.js`) : `/games/<id>`, `/tournaments/<id>`, `/races/<id>`, `/players/<userId>` (ou `/players/name/<nom>` sans compte racetime), et `/games`, `/races`… pour les listes. Les anciennes adresses (`/game-detail.html?id=…`) redirigent en 301.

Chaque page existe en six langues : l'anglais sans préfixe, les autres avec (`/fr/games/hk`). `services/seo-pages.js` écrit dans le HTML, dans la langue de l'adresse, le titre, la description, le canonical, les liens `hreflang` et le JSON-LD (textes dans `services/seo-texts.js`). Un visiteur qui a choisi une autre langue que l'anglais voit l'adresse passer à son préfixe, sans rechargement ; les liens internes gardent le préfixe. Les robots n'ont pas de langue enregistrée : ils restent sur l'adresse anglaise et suivent les `hreflang` vers les autres.

Les pages chargent leur contenu depuis `/api/`, que `robots.txt` laisse donc ouvert (les réponses portent `X-Robots-Tag: noindex`) ; les robots de Google, Bing et Apple, vérifiés par DNS, ne sont pas soumis à la limite d'appels (`helpers/search-crawlers.js`).

Les pages trop pauvres pour un résultat de recherche (`helpers/thin-pages.js`) : un jeu sans course, sans tournoi et sans histoire, un joueur de moins de 3 courses sans tournoi, sont en `noindex,follow` et absents du sitemap. Dans le sitemap, la date d'une fiche jeu est celle de sa dernière course ou de la dernière modification de son histoire (les synchros touchent le `updatedAt` de tous les jeux), celle d'un joueur sa dernière course.

### Ce qui est gardé prêt

Ce qui met plus d'une seconde à calculer ou à lire ailleurs est fait d'avance : une page n'attend que juste après un démarrage.

- **Listes des jeux et des joueurs** (`routes/games.js`, `routes/players.js`) : calculées au démarrage et gardées en mémoire, puis refaites toutes les 10 min et 5 min, qu'il y ait des visites ou non (`helpers/stale-cache.js`). Ce calcul ralentit tout le site : fait à la demande, il tombait sur le premier visiteur d'un moment calme. Pour la même raison, il avance par petits morceaux séparés d'une pause, pendant laquelle les autres pages sont servies. Hors production, la visite qui trouve une liste trop vieille la reçoit quand même et la fait recalculer derrière elle. Une fiche de jeu modifiée dans l'admin fait recalculer celle des jeux tout de suite. Les pages demandent une version allégée, sérialisée et compressée une seule fois pour tous les visiteurs (`helpers/ready-json.js`) : `?view=cards` pour les cartes, `?view=names` pour les noms et les jaquettes. Sans ce paramètre, l'API donne les fiches complètes.
- **Cartes de /games et de /players** (`public/js/card-list.js`) : seules celles proches de l'écran sont dessinées, les autres au défilement ; un bloc vide de la bonne hauteur tient leur place. La recherche du navigateur (Ctrl+F) ne trouve donc que les cartes déjà dessinées, celle de la page cherche dans toute la liste. Pour les moteurs de recherche, le serveur ajoute les liens des jeux, et ceux des 1 000 derniers joueurs actifs, dans un `<noscript>`.
- **Recherche** (`GET /api/search`, `routes/search.js`) : tout est cherché en mémoire, sauf les tournois et la page de courses à afficher. Un texte à trouver au milieu d'un autre n'a pas d'index dans MongoDB, qui relisait toutes les courses à chaque fois. Le nom, l'objectif, les infos et la catégorie de chaque course (`services/race-search.js`, environ 75 Mo) sont lus une dizaine de secondes après le démarrage en production, à la première recherche ailleurs ; ensuite une recherche relit d'abord les courses modifiées, une fois par minute au plus, et tout est relu une fois par jour. Les joueurs (`helpers/player-search.js`) viennent des données de leur liste : chacun est cherché sous son nom actuel, ses anciens noms, ses noms de bracket et son identifiant racetime, et montre les mêmes nombres de courses que la page des joueurs. Les jeux viennent de leur liste. Les accents ne comptent pas, ni dans la recherche ni dans le texte trouvé (`helpers/search-pattern.js`, repris par `public/js/search.js` pour le surlignage).
- **Avatars** (`GET /api/avatar`, `services/avatar-cache.js`) : téléchargés une fois depuis racetime.gg, sinon Twitch, réduits à 400 px et gardés 30 jours sur le disque, 30 000 au plus. Le profil racetime est relu au bout de 6 h, derrière la visite.
- **Streams** (`routes/streams.js`) : une passe toutes les 5 min relit chaque catégorie Twitch et les courses racetime.gg en cours, puis en tire la liste, les compteurs par jeu et les streams de chaque fiche (voir [plus bas](#streams-en-direct) comment un randomizer est reconnu). Elle demande environ 1 350 requêtes, sur un quota de 800 par minute commun à tout ce qui utilise la clé Twitch : elle dure donc près d'une minute. Grouper les catégories dans une même requête ferait perdre des streams. Le résultat est aussi écrit sur le disque, et repris au démarrage s'il a moins de 20 min. Si Twitch ne répond plus, la dernière liste reste une vingtaine de minutes.

Les avatars et les derniers streams sont dans `CACHE_DIR` (`~/randomizer-cache` par défaut), hors du dépôt : le serveur refait ces fichiers tout seul, on peut les supprimer.

## Tâches planifiées

En production, la base MongoDB tourne sur le même serveur que le site et n'écoute que sur `127.0.0.1`. Les synchronisations sont lancées par la crontab du serveur via [`scripts/cron/run-job.sh`](../scripts/cron/run-job.sh), qui pose un verrou par tâche (une exécution encore en cours n'est pas doublée), limite leur durée et écrit dans `~/logs/<tâche>.log`. La crontab elle-même est dans [DEPLOYMENT.md](DEPLOYMENT.md#6-tâches-planifiées). L'ordre des étapes et leur relance à la main sur une période sont dans [SYNC-WORKFLOW.md](SYNC-WORKFLOW.md).

| Tâche | Fréquence (UTC) | Ce qu'elle fait |
|-------|-----------------|-----------------|
| `racetime` | toutes les 5 min | `sync-racetime-global.js` : nouvelles courses, finalisation des courses bloquées « en cours » depuis plus de 24 h, rattrapage des courses terminées entre deux exécutions, puis rattachement des courses multiworld à leurs jeux (voir plus bas) |
| `tournaments-update` | toutes les 15 min | `sync-tournaments.js --update-only` met à jour les tournois actifs (une fois par semaine seulement ceux que leur organisateur n'a jamais clos, voir plus bas), puis `auto-link-tournaments.js` rattache les courses aux matchs (tournois actifs, et importés ou relus depuis moins de 24 h même terminés), et les tie-breaks de poule (room « tie-break » entre joueurs d'une même poule) à leur poule |
| `race-vods` | toutes les 30 min | `sync-race-vods.js` : VOD Twitch des joueurs de chaque race, puis `sync-race-restreams.js` : restreams absents de Mido's House, trouvés par le titre Twitch ou YouTube (voir plus bas) |
| `schedule-sites` | toutes les 15 min | `sync-speedgaming.js` : matchs restreamés par SpeedGaming (voir plus bas), puis `sync-midos-qualifiers.js` : qualifications des tournois dont le bracket n'est pas encore tiré, puis `sync-schedule-sites.js` : horaires et restreams des races des tournois de Mido's House et Hyrule Town Hall, rattachement des courses par leur room, VOD Twitch des restreams, puis `sync-midos-league.js --current` : saison en cours de l'OoTR League, puis `sync-midos-events.js --active` : tournois Mido's House sans bracket en cours, puis `sync-speedrace.js` : VOD saisies sur Speedrace, puis `sync-localhorst.js` : restreams planifiés sur localhorst, puis `sync-ical-restreams.js` : restreams des calendriers iCal (voir plus bas) |
| `rando-list` | tous les jours à 6h | met à jour la copie locale de rando-list ; si `check-rando-list-changes.js` signale un nouveau commit, `sync-rando-list.js` crée les jeux absents du site (un nom seulement approchant d'une fiche est signalé, à trancher dans ses `OVERRIDES`), met à jour les liens, puis le cache ; une fiche qu'il a créée et que rando-list a retirée perd ses liens, et est supprimée une semaine plus tard s'il ne reste rien dessus |
| `archipelago` | tous les jours à 6h20 | `sync-archipelago-games.js` : jeux listés sur [archipelago.gg](https://archipelago.gg/games) et [multiworld.gg](https://multiworld.gg/games) ; ajoute à chaque jeu sa page sur ces sites, le guide d'installation et le wiki (page vérifiée sur le wiki, titre corrigé ou lien retiré quand elle n'existe pas), crée les jeux absents (puis catégorie Twitch et année de sortie) et retire les liens des jeux qui en sont partis, puis `sync-community-apworlds.js` : APWorlds du tableur communautaire (voir plus bas) |
| `tournaments-discover` | tous les jours à 8h30 UTC, après la remise à zéro du quota YouTube (minuit, heure du Pacifique) | `discover-tournaments.js --since <il y a 2 jours> --max-pages 3` : nouveaux tournois sur start.gg, et ceux liés depuis Mido's House, Hyrule Town Hall et SpeedGaming, puis `sync-alttpr-asyncs.js` : séries async ALTTPR, puis `sync-alttpr-league.js --current` : saison en cours de l'ALTTPR League, puis `sync-gdq-runs.js` et `sync-esa-runs.js` : runs randomizer des marathons GDQ et ESA (voir plus bas), puis `discover-youtube-restreamers.js --max-searches 40` : chaînes YouTube qui archivent des restreams (voir plus bas) |
| `players` | tous les jours à 10h UTC, une fois `tournaments-discover` terminée (85 min au plus) | `sync-players-from-races.js` : un joueur par compte racetime.gg (source de vérité), au nom de sa dernière course ; `sync-racetime-profiles.js --stale-days 7 --limit 1200` relit le profil racetime des joueurs (chacun une fois par semaine) : nom actuel, compte supprimé ; puis `link-participant-accounts.js --all --apply` relie chaque participant de tournoi au compte racetime qui a couru ses matchs (voir plus bas) |
| `tournaments-organizers` | le lundi à 11h30 UTC | `discover-tournaments.js --source organizers` : autres tournois des organisateurs des tournois start.gg en base (voir « Détection des tournois ») ; ceux à vérifier sont listés dans le journal |
| `challonge-check` | tous les jours à 10h15 UTC | `check-challonge-quota.js` : une seule requête Challonge, en avertissement « quota épuisé » (pas en échec) sur la page de santé tant que le quota (500 requêtes sur 30 jours glissants) est épuisé ; à son retour, les imports Challonge en attente se lancent à la main |
| `backup` | tous les jours à 3h30 | `backup-db.js` : archive `mongodump` de la base, 7 gardées |
| `project-releases` | tous les jours à 5h UTC | `sync-project-releases.js` : versions des projets vers lesquels mènent les fiches (GitHub, GitLab, GameBanana, Nexus Mods), voir « Histoires des jeux » |
| `history-dossiers` | tous les jours à 6h30 UTC, après `project-releases` | `history-candidates.js --dossiers` : prochaines fiches sans histoire et histoires à mettre à jour, avec leurs sources, pour la tâche planifiée des histoires |
| `publish-assets` | tous les jours à 6h45, après `archipelago` | récupère d'abord les commits de `main` qui ne touchent que des jaquettes, des histoires et leur suivi (sans code), puis commite et pousse sur `main` les jaquettes (`public/assets/covers/`) et histoires (`public/data/history/`) écrites sur le serveur par l'admin ou `fetch-covers.js`, par un commit construit sur `origin/main` (le serveur peut être en retard) |
| `indexnow` | tous les jours à 7h | `submit-indexnow.js` : signale à IndexNow (Bing, Yandex, Seznam, Naver…) les pages du sitemap nouvelles ou modifiées depuis le dernier envoi, toutes la première fois ; la clé `INDEXNOW_KEY` est servie à `/<clé>.txt`. Google n'y participe pas et lit le sitemap |

Chaque tâche se lance aussi à la main : `scripts/cron/run-job.sh <tâche>`.

L'API Challonge n'autorise que 500 requêtes par 30 jours (au-delà : erreur 429 jusqu'à la fin de la fenêtre). Un bracket coûte une seule requête (`getTournamentDetails`, participants et matchs inclus). `tournaments-update` ne relit un tournoi Challonge qu'une fois par 24 h (`--challonge-hours`), et n'appelle plus Challonge dès le premier 429. La découverte speedgaming.org n'interroge pas l'API pour un lien déjà en base, dont le titre n'évoque pas un randomizer, ou écarté depuis moins de 30 jours (`discoveryskips`).

Certains organisateurs ne closent jamais leur tournoi, que start.gg ou Challonge garde alors « actif » pendant des années. Un tournoi terminé pour le site (`helpers/tournament-status.js`), ou qui attend la validation de l'organisateur (`awaiting_review`), n'est relu qu'une fois par semaine, et l'auto-link ne le reprend que dans les 24 h qui suivent ; une course jouée dans la semaine le remet au rythme normal (`helpers/tournament-refresh.js`).

À chaque exécution, `run-job.sh` écrit l'état de la tâche dans `~/logs/status/<tâche>.json` (début, fin, code de sortie, dernier succès, échecs de suite). La page **Monitoring** du panneau admin les lit (`services/job-health.js`), affiche l'horaire de chaque tâche (tiré de son expression cron), la durée de sa dernière exécution et l'heure de la prochaine, et la classe : ok, en cours, en échec (avec la fin de son journal), en retard (pas de succès depuis plus de deux périodes) ou jamais lancée. Elle montre aussi la dernière donnée écrite en base par la tâche (dernière course, dernière recherche de VOD, dernière archive…), qui trahit une tâche « réussie » sans rien faire. Le serveur et la crontab doivent partager le même `LOG_DIR` (`~/logs` par défaut). Pour resynchroniser entièrement un jeu : `node scripts/sync-racetime-game.js --game <slug> [--max-pages N]`.

## Détection des tournois

`discover-tournaments.js` retient un tournoi s'il correspond à :

1. des mots-clés génériques : `randomizer`, `randomiser`, `rando`, `multiworld`, `archipelago`…
2. les noms des jeux présents en base (nom, acronymes) ;
3. le jeu déclaré sur start.gg ou Challonge.

Challonge n'a pas de recherche publique : son API (v1 comme v2.1) ne liste que les tournois du compte de la clé. Ses brackets arrivent donc par les sites qui les lient (SpeedGaming…) ou par les liens donnés à la main (`import-challonge.js`, `import-challonge-batch.js`, `--challonge-url`).

Aucun import ne crée de doublon (`helpers/tournament-duplicates.js`) : un tournoi qui a au moins 80 % des joueurs d'un tournoi d'une autre source, à 45 jours près, est écarté, qu'il vienne d'une source automatique, d'un lien donné à la main (`import-challonge.js`, `import-challonge-batch.js`, `import-startgg.js`, `--startgg-slug`) ou du panneau admin (réponse 409). Un bracket Challonge n'est comparé qu'aux tournois d'autres sources, et un tournoi start.gg jamais à un autre tournoi start.gg : deux semaines d'une série hebdomadaire réunissent les mêmes joueurs. `import-challonge-batch.js --summary` signale un doublon avant l'import. Un tournoi start.gg doublon trouvé par une source automatique est noté dans `discoveryskips` (`permanent`) et n'est plus relu ; un bracket Challonge doublon aussi, ce qui épargne le quota. En `--dry-run`, les tournois start.gg retenus sont lus en entier, pour que les doublons apparaissent avant toute écriture.

`discover-tournaments.js --source organizers` part des propriétaires des tournois start.gg en base et liste tous leurs tournois (vue « admin » de l'API), y compris ceux que la recherche start.gg ne montre pas. Ils passent le même tri que les résultats de recherche (nom ou jeu d'un randomizer suivi). Un tournoi sur le même jeu start.gg qu'un tournoi en base de son organisateur, sans nom de randomizer, est seulement listé « à vérifier », si les tournois en base forment au moins un quart des tournois de l'organisateur sur ce jeu (un club qui organise des tournois du jeu de base est ainsi écarté). La source tourne une fois par semaine (tâche `tournaments-organizers`) : un organisateur lance rarement plus d'un tournoi par semaine.

`discover-tournaments.js --source speedgaming` lit la page [speedgaming.org/events](https://speedgaming.org/events/), qui n'a pas d'API, et y prend les liens « Bracket/standings » de chaque événement. Un bracket start.gg passe par l'import start.gg ; un bracket Challonge coûte une requête, aussi n'est-il lu que si le titre de l'événement évoque un randomizer. Un lien écarté (pas un randomizer suivi, bracket privé ou supprimé) est noté dans `discoveryskips`. La source fait partie de la découverte quotidienne.

`helpers/find-game-for-tournament.js` associe ensuite le tournoi à un jeu du site. Les tournois déjà présents en base ne sont pas réimportés.

Les courses sont rattachées aux matchs par `services/tournament-autolink.js` (score de confiance) et aux qualifications par `services/tournament-qualifiers.js`. Le panneau admin permet de vérifier ou de corriger ces liens. Sa liste des tournois (« Race ↔ Match ») donne pour chacun la part des matchs joués qui ont leurs courses (`services/link-coverage.js` : matchs terminés entre deux joueurs, forfaits « DQ » exclus) et les courses rattachées au tournoi sans match, qualification ni tie-break. Le filtre « À reprendre » et le tri « Plus de rattachements manquants » mènent aux tournois à compléter ; un tournoi sans aucune course (jeu qui ne se court pas sur racetime.gg, comme Melee) est classé « sans course » et sort du total. Un tournoi sans bracket en ligne, reconstruit depuis ses courses (ligues, événements de Mido's House, tableaux Google), compte dans le total mais pas dans « À reprendre » : ses matchs sans course se sont joués sans room.

### Horaires Mido's House et Hyrule Town Hall

[Hyrule Town Hall](https://hyruletownhall.com) fait tourner le code de Mido's House pour d'autres jeux Zelda (ALTTPR, TWWR, MMR, mais aussi des tournois speedrun BotW et TP) : mêmes pages, même API. Tout ce qui suit vaut pour les deux sites ; `midosHouse.site` dit d'où viennent les données d'un tournoi (`midos` ou `hth`, absent : Mido's House). `sync-schedule-sites.js` lit les deux sites, ou un seul avec `--site midos|hth`.

Les joueurs des tournois OoTR fixent l'horaire de leurs races sur [Mido's House](https://midos.house) (commande `/schedule` du bot Discord, dans le serveur du tournoi) et les restreamers y ajoutent leur chaîne, par langue. Son API GraphQL ne donne ni les liens de restream ni les sets start.gg : `services/schedule-sites.js` lit donc la page `/event/<série>/<édition>/races` de chaque événement listé sur l'accueil, et y prend l'heure de départ, le lien du set start.gg et les liens « <Langue> restream ».

`sync-schedule-sites.js` range ces races sur le tournoi start.gg correspondant (trouvé par son `startggSlug`), dans un champ à part de `matches`, que la synchronisation start.gg reconstruit à chaque passage :

- `midosHouse.schedule` : les races à venir, remplacées à chaque exécution. Une race jouée en sort, et un événement qui quitte l'accueil de son site voit sa liste vidée.
- `midosHouse.pastRestreams` : les races jouées qui ont eu un restream, gardées une fois l'événement terminé.

Une race encore listée « à venir » 12 h après son heure compte comme jouée : la page d'un événement terminé n'a qu'un seul tableau, sans titre « Past races ».

Chaque ligne donne aussi la room racetime.gg de la race et son set start.gg : la course est rattachée directement à ce match (confiance 900), sans passer par les noms et les horaires de l'auto-link. Une course que l'auto-link avait mise sur un autre match du tournoi est déplacée ; un lien fait à la main (999) ne bouge pas. Un lien fait depuis le site suit le site (`helpers/schedule-rooms.js`) : quand une race est rejouée dans une autre room, seule la nouvelle y est donnée, et l'ancienne quitte le match, qui paraîtrait sinon complet et refuserait la nouvelle. Une room annulée part dès que la nouvelle est en base ; une room terminée, seulement si le set est fini et compte plus de rooms que de manches jouées, car le site oublie parfois une race bien disputée. Une room annulée sans remplaçante reste : elle montre que personne n'a fini.

Le filtre des titres Twitch par série (« tournoi fr », « rsl »…, `helpers/restream-titles.js`) ne vaut que pour Mido's House : sur Hyrule Town Hall, « SpeedGaming » dans un titre ne désigne pas un autre tournoi.

Le script cherche ensuite la VOD de chaque restream joué, de trois façons :

1. **Lien de Mido's House** : pour les anciens événements, Mido's House donne souvent la vidéo elle-même (`twitch.tv/videos/…`, YouTube) au lieu de la chaîne. Elle devient la VOD, et la chaîne de la vidéo Twitch, demandée à Twitch, garde la trace de qui a restreamé. Le lien d'origine reste dans `sourceUrl`.
2. **Rediffusion Twitch** (`services/twitch-vods.js`, avec `TWITCH_CLIENT_ID` et `TWITCH_CLIENT_SECRET`) : pour les restreams joués depuis moins de 60 jours, la diffusion en cours à l'heure de départ de la race racetime.gg (ou à l'heure prévue si la race n'est pas en base). Le lien pointe sur ce moment de la vidéo.
3. **Temps forts et vidéos mises en ligne** : Twitch les garde sans limite de durée. Une vidéo de la chaîne convient si son titre contient le nom des deux joueurs (pseudo Mido's House ou start.gg), si elle a été créée après la race, et si le titre ne nomme ni un autre tournoi ni une autre saison. Pour une série en plusieurs races, le numéro de manche (`game`, calculé dans l'ordre des races du set) doit correspondre au « Game N » du titre. En routine, seules les races des 60 derniers jours sont cherchées ; `--archive` les cherche toutes.

Twitch efface les rediffusions au bout de 7 à 60 jours selon la chaîne (ou plus tôt, si le streamer les supprime). À chaque exécution, le script vérifie que les VOD Twitch trouvées sont encore en ligne : une VOD disparue perd son lien (`vodUrl`) et reçoit `vodGoneAt`, mais le restream garde sa chaîne et sa langue, et la page renvoie alors vers la chaîne.

`GET /api/tournaments/:id/matches` ajoute `scheduledAt` et `restreams` (avec `vodUrl`) à chaque match. L'onglet Restream de la page d'un tournoi liste les races à venir et jouées qui ont un restream, filtrables par langue. L'onglet Calendrier place mois par mois, à l'heure du visiteur, toutes les races du tournoi : jouées (départ de la room racetime.gg) et planifiées (`midosHouse.schedule`), chacune menant à son match.

Pour reprendre les événements terminés (une seule fois) : `node scripts/sync-schedule-sites.js --archive` (les deux sites, ou `--site hth --archive`).

`discover-tournaments.js --source hth` importe les tournois start.gg liés depuis les événements de Hyrule Town Hall. Le jeu vient de la page `/games/<slug>` de l'événement : ses slugs sont des catégories racetime.gg, et seul un slug qui est la catégorie d'un de nos jeux (`integrations.racetime.gameSlug(s)` : `alttpr`, `twwr`, `mmr`) mène à un import. Les tournois speedrun (`botw`, `tp`, dont les randomizers sont `botwr` et `tpr`) sont ignorés. La source fait partie de la découverte quotidienne.

Un événement reconstruit par `sync-midos-events.js` (voir plus bas) est rattaché à ce tournoi, sets start.gg ou non. Un événement sans sets start.gg (Challonge, bracket géré sur Mido's House) est rattaché au tournoi auquel sont liées ses races racetime.gg, si au moins 5 d'entre elles (et un tiers de ses rooms) y mènent : c'est le cas des Standard S6 et S7 et des RSL S2 et S3. Les restreams y sont reliés aux matchs par leur room racetime.gg. Les autres événements (Tournoi Francophone S4-S5, Scrubs, SpeedGaming…) n'ont pas de tournoi en base et sont ignorés. La league et les tournois sans aucun bracket ont leur propre script (ci-dessous).

### OoTR League

L'[OoTR League](https://league.ootrandomizer.com) fait s'affronter en 1 contre 1 les joueurs d'une même division ; son site, derrière une connexion Discord, n'est pas lisible. `sync-midos-league.js` crée donc un tournoi par saison (`source.type: 'midos-house'`, `source.externalId: 'league/<saison>'`), avec une phase round robin et un groupe par division, à partir des races racetime.gg :

- les rooms que l'API GraphQL de Mido's House donne pour la saison (série `league`), avec leur division (`round: "Div 7B"`) ;
- les races de l'objectif de la saison (« League Season 10 ») dont l'info commence par « Div 7D: A vs B » : la League ouvre aussi des rooms que Mido's House ne liste pas. Les races d'entraînement du même objectif (plusieurs joueurs, sans division) sont écartées.

Seules les races à deux joueurs, non annulées, comptent ; le vainqueur est celui qui finit premier. Une race déjà rattachée à un autre tournoi y reste. Les races retenues reçoivent le `tournamentId` de la saison ; une room rattachée pendant qu'elle était ouverte, puis annulée, le perd (sinon elle s'afficherait parmi les qualifications). La page du tournoi montre victoires et défaites par division, pas les points officiels de la League. Mido's House ne connaît la League qu'à partir de la saison 4.

### Qualifications avant le bracket

Un tournoi connu par son seul bracket start.gg n'apparaîtrait qu'après des semaines de qualifications. `sync-midos-qualifiers.js` crée donc dès le début les tournois listés dans `EVENTS` (`helpers/midos-qualifiers.js` : Standard S10), retrouvés ensuite par `qualifiers.event` :

- la source est l'événement Mido's House (`source.type: 'midos-house'`), ce qui suffit à `sync-schedule-sites.js` pour remplir les horaires et les restreams des qualifications ;
- les rooms que l'API donne pour la phase « Qualifier » sont rattachées au tournoi (`tournamentPhase: 'Qualifications'`) ; les courses hebdomadaires du même événement ne le sont pas ;
- le classement officiel est recopié de l'onglet « Entrants » (`qualifiers.standings`), points compris, sans rien recalculer. Mido's House y retire lui-même les joueurs qui se désistent. À partir de `bracketStart`, la page ne liste plus que les inscrits au bracket : le classement est figé. Une liste soudain bien plus courte ne remplace pas non plus l'ancienne. Le compte racetime.gg d'un joueur inscrit sur Mido's House vient de son profil public, lu une seule fois ;
- dès que la page de l'événement lie un bracket start.gg absent de la base, `discover-tournaments.js` l'importe. Le bracket principal (fonction `bracket` d'`EVENTS`, même jeu, à 45 jours près de `bracketStart`) est enregistré sur ce même tournoi (`bracketFilter`) : la page garde son adresse, ses courses et son classement. Les autres (Challenge Cup) ont leur propre tournoi.

La date de début devient alors celle du bracket, comme pour les saisons passées ; le tournoi reste « en cours » grâce à `qualifiers.startAt`. Pour une nouvelle saison : ajouter une entrée à `EVENTS`, puis vérifier avec `--dry-run`.

### Tournois sans bracket start.gg ni Challonge

Certains événements de Mido's House n'ont aucun bracket ailleurs : le site apparie lui-même les joueurs. `sync-midos-events.js` en fait des tournois (`source.type: 'midos-house'`, `source.externalId: '<série>/<événement>'`) pour les événements listés dans sa constante `EVENTS` (RSL S6, 12 MQ, SlugCentral Open 2026, Tournoi Francophone S6, Mixed Pools S4 et S5, Copa do Brasil, Copa Latinoamerica 2025). Un événement dont la page lie un bracket start.gg ou Challonge, ou déjà en base depuis un bracket, est écarté : c'est ce bracket qu'il faut importer. Exception : quand seule la dernière phase a un bracket start.gg, que Mido's House le lie ou non (Top 16 du Tournoi Francophone S6 et des Mixed Pools S4 et S5), l'événement reste reconstruit avec toutes ses phases et son entrée `startggUrl` met un lien « Voir sur Start.gg » sur la page du tournoi ; la découverte ne réimporte pas ce bracket. Son entrée `resultsSheet` lit le tableau Google des organisateurs (WIN/LOSE ou 1/0 par joueur et par round, colonnes « Round 1 » ou « R1 ») : il donne le vainqueur des matchs async et l'emporte sur les rooms ; les joueurs y sont retrouvés par nom Mido's House ou racetime, chaîne Twitch, début de nom, ou la table `names`. Un match perdu par les deux joueurs (double forfait) reste sans vainqueur.

- Les phases et rounds viennent de l'API GraphQL (`phase: "Top 8"`, `round: "Semifinal"`) ; `EVENTS` donne le type de chaque phase (`ROUND_ROBIN`, `SWISS`, `SINGLE_ELIMINATION`, `DOUBLE_ELIMINATION`) et l'ordre des rounds d'élimination (rounds perdants négatifs, à partir de -1), avec `thirdPlace`, le libellé de la petite finale : jouée dans le round de la finale comme sur start.gg, elle départage les perdants des demi-finales (3e et 4e). En poules, le round est le groupe.
- Les races d'une paire dans un round forment un match (BO3 = 3 races) ; le vainqueur d'une race est celui qui finit premier sur racetime.gg, celui du match le côté qui en gagne le plus, une fois les manches restantes incapables de changer le résultat. Un match d'élimination sans résultat (forfait) revient au seul des deux qui joue un round suivant. Un forfait que Mido's House ne liste pas du tout est ajouté quand le bracket montre qui s'affrontait : le joueur du round suivant sans match dans ce round, contre le seul vainqueur du round d'avant qui ne va pas plus loin.
- Une room annulée quitte le tournoi et est remplacée par la course que ses deux joueurs ont terminée dans une autre room, à un jour près ; les rooms absentes de la base sont lues sur racetime.gg pour connaître leurs joueurs.
- Les races marquées tie-break, ou à plus de deux côtés, sont rattachées comme tie-breaks de leur groupe (`tiebreak: true`).
- Événements par équipes (`teams`) : chaque côté est une équipe Mido's House, le joueur de chaque course retrouvé dans la room ; `perRace` fait un match par course (SlugCentral Open : un point par course gagnée en suisse).
- Les rounds pas encore appariés d'une simple élimination ont des matchs d'attente (vainqueurs déjà connus, TBD sinon), comme sur start.gg.
- Les async se jouent hors racetime.gg : Mido's House ne publie pas leur résultat, ces matchs restent sans vainqueur.

Les rangs viennent de `helpers/provisional-ranks.js`. La tâche `schedule-sites` relance le script avec `--active` (événements pas encore terminés). `--dry-run --verbose` affiche les brackets et le top 8 reconstruits, à vérifier avant d'ajouter un événement à `EVENTS`.

En routine, `--current` reprend la dernière saison en base et la suivante, dès que Mido's House la connaît. Sans option, le script reprend toutes les saisons.

### Tournois suisses tenus dans un tableau Google

Certains tournois communautaires n'ont ni bracket ni page Mido's House : les organisateurs apparient eux-mêmes les rondes suisses et publient le classement dans un tableau Google public (une ligne par joueur : rang, puis résultat et adversaire de chaque ronde), puis tirent un bracket à élimination directe de ce classement. `sync-sheet-swiss.js` en fait des tournois (`source.type: 'sheet'`, `source.externalId: <clé de EVENTS>`) pour les événements de sa constante `EVENTS` (SMZ3 Winter 2025) :

- le tableau, lu en CSV, donne les appariements et les résultats officiels du suisse, et les têtes de série du bracket (placées comme dans un bracket standard : 1 contre 16, 8 contre 9…) ;
- un match suisse reçoit la room racetime.gg 1v1 de ses deux joueurs pendant sa semaine (à un jour avant et deux jours après près) ; un match de bracket, les rooms de ses deux joueurs après le suisse, jusqu'à ce que l'un gagne la série. Les rooms dont l'info parle d'une autre course (weekly, pilot spoiler, casual…) sont écartées, celles d'un autre tournoi y restent ;
- le résultat du tableau l'emporte sur la room (les async n'en ont pas) ; celui du bracket vient des rooms. Les byes et les abandons ne font pas de match ;
- les joueurs éliminés au suisse gardent le rang du tableau. `aliases` relie un nom du tableau au nom racetime.gg quand aucun ne contient l'autre.

La page du tournoi affiche un bouton « Page du tournoi » vers `fullUrl` (inertia.run pour SMZ3). `speedgaming` donne le planning de restreams SpeedGaming (voir plus bas), `asyncs` les seeds de smz3asyncs.com (série d'entraînement, qualif et ses résultats). `--dry-run --verbose` affiche les matchs suisses sans room, le bracket reconstruit et le top 8.

### VOD Speedrace

[Speedrace](https://speedrace.deeplydevs.com) gère les restreams de quelques tournois OoTR, surtout francophones (Tournoi Francophone, Rupees of Time, Mixed Pools) : les organisateurs y créent les matchs, les restreamers s'y voient attribuer un match et y saisissent le lien de leur VOD. Les races restent planifiées sur Mido's House, où Speedrace renvoie le restreamer. Son API publique (`https://speedrace-api.deeplydevs.com/api/Planning/<jeu>/<tournoi>/<saison>?scope=All`, lue par `services/speedrace.js`) donne les matchs de chaque saison avec leurs restreams.

`sync-speedrace.js` lit la saison active de chaque tournoi (toutes avec `--all-seasons`) et retrouve chaque restream dans `midosHouse.pastRestreams` : la race restreamée sur la même chaîne Twitch à la même heure (à 1 h près), quel que soit le tournoi qui la porte. C'est ce qui rattache une saison Speedrace à son tournoi, sans table de correspondance. La VOD Speedrace est ajoutée au restream qui n'en a pas encore, si Twitch l'a toujours ; une VOD déjà trouvée par `sync-schedule-sites.js` est gardée (elle pointe sur le départ de la race). Un restream dont la race n'est pas en base (Tournoi Francophone, phases hors start.gg) est ignoré.

### Restreams SpeedGaming

SpeedGaming restreame des tournois de beaucoup de jeux sur ses propres chaînes Twitch (speedgaming à speedgaming8, speedgamingclassic, speedgamingdeutsch, speedgamingfrancais, speedgamingespanol…), surtout pendant SpeedGaming Live. Sa page [speedgaming.org/events](https://speedgaming.org/events/) associe le bracket de chaque événement (start.gg, Challonge) à son planning (`speedgaming.org/<slug>`), et son API publique donne ce planning : chaque match restreamé, le nom affiché des joueurs, l'heure prévue et les chaînes qui le restreament (`/api/schedule/?event=<slug>&from=…&to=…`, lue par `services/speedgaming.js`).

`sync-speedgaming.js` retrouve le tournoi de chaque événement par son lien de bracket, et range chaque match joué dans `midosHouse.pastRestreams` du tournoi, avec ses chaînes et sa langue :
- le set start.gg des deux mêmes joueurs (un nom contient l'autre, sur au moins 4 caractères), terminé dans les heures qui suivent l'heure prévue ; c'est ce qui le relie au match, même joué sur place sans room racetime.gg ;
- sinon (bracket Challonge, dont les matchs ne sont pas dans le tournoi) la race racetime.gg 1v1 de ces deux joueurs qui démarre autour de l'heure prévue (sa room).

Un tournoi sans bracket start.gg ni Challonge nomme son planning dans `speedgamingEvent` (`sync-sheet-swiss.js` : `smz3_2025`), lu même quand la page events ne le liste pas. Ses matchs n'ont pas de set : chaque entrée va à la room du tournoi qui démarre à l'heure prévue, avec ses deux joueurs ou, quand SpeedGaming n'en inscrit qu'un ou sous un autre nom, avec au moins l'un d'eux (la première manche quand une série enchaîne plusieurs rooms des deux mêmes joueurs). L'API rend au plus 100 matchs par requête : `services/speedgaming.js` les lit page par page. Les pseudo-chaînes (« No Stream », « undecided-not-sg ») ne sont pas des restreams.

Un match déjà listé par Mido's House sur la même chaîne est laissé tel quel. `sync-schedule-sites.js` cherche ensuite la rediffusion Twitch de chacun, comme pour Mido's House. Par défaut, seuls les tournois en cours ou terminés depuis moins de 60 jours sont lus (`--all` : tous ceux de la page, `--event <slug>` : un seul).

### Restreams localhorst

[alttp.localhorst.tv](https://alttp.localhorst.tv) planifie des races ALTTPR, Super Metroid Rando et SMZ3 avec leurs chaînes de restream (beaucoup de chaînes allemandes). Son API JSON est publique (`services/localhorst.js`) : `/api/events`, puis `/api/episodes?event[]=<id>&after=<date>`, 100 races à la fois ; elle refuse plus d'une requête par seconde environ (429).

Beaucoup de ses événements recopient un autre planning : SpeedGaming (`external_schedule` « sg:… »), que le site ne lit pas par ailleurs, ou Hyrule Town Hall (« hth:… », races dont l'`ext_id` commence par « hth: »). Ces derniers sont ignorés : `sync-schedule-sites.js` les lit à la source. Pour les autres, `sync-localhorst.js` range les chaînes de chaque race dans `race.restreams` de la course de sa room racetime.gg (langue de la chaîne), avec la rediffusion Twitch qui couvre le départ tant que Twitch la garde. Rien ne dépend de start.gg : la race n'a pas besoin d'être rattachée à un tournoi. Aucune donnée de joueur ni d'équipe n'est gardée.

Par défaut : événements en cours, races des 3 derniers jours (`--days N` pour remonter) ; `--archive` reprend tout une fois.

### Restreams des calendriers iCal

Certaines équipes de restream publient leur planning en calendrier public, un événement par match : « ALttPR Tournoi francophone 9e Édition: Ronde 2 - A vs B », la chaîne dans la description. C'est le cas des chaînes française et allemande de ZeldaSpeedRuns ([zsr.gg/schedule](https://zsr.gg/schedule), Google Calendar), qui restreament des tournois absents de Mido's House et de start.gg (Tournoi francophone et Micro-Tournoi ALTTPR, Deutsches Turnier, Rival Cup, Crosskeys…). `sync-ical-restreams.js` lit les flux de sa liste `FEEDS` (adresse `.ics`, chaîne et langue par défaut) avec `services/ical.js`, qui vaut pour tout calendrier iCal (Google Calendar, Horaro…). Le calendrier n'est pas toujours complet : les rediffusions Twitch de la chaîne du flux, dont les titres suivent le même format, sont lues de la même façon.

Aucun des deux ne donne la room racetime.gg. Un match est rattaché aux races :

- du jeu que nomme le titre avant les joueurs (`helpers/find-game-for-tournament.js`, puis les catégories racetime.gg du jeu) : un tournoi speedrun (BotW…) n'a pas de race rando et ne trouve rien ;
- parties entre 30 min avant et 3 h après l'heure prévue (pendant la rediffusion, pour une rediffusion Twitch) : toutes sont prises, un stream pouvant enchaîner plusieurs manches ;
- dont deux participants différents correspondent aux deux côtés de « A vs B » (`parseMatchup`, `sideNamesPlayer` de `helpers/restream-titles.js`) : un nom contient l'autre, sur au moins 4 caractères (« Tyrant » pour « Tyrant242 », « Mr. Navigator » pour « mr__navigator »).

Les matchs d'équipes (noms d'équipe), les courses hebdomadaires (sans « vs ») et les titres sans nom d'événement sont laissés de côté. La chaîne va dans `race.restreams`, avec la langue du flux et la rediffusion Twitch qui couvre le départ tant que Twitch la garde (ZeldaSpeedRuns met surtout ses VOD sur YouTube : `sync-race-restreams.js` les y retrouve pour les races rattachées à un tournoi). Comme pour localhorst, la race n'a pas besoin d'être rattachée à un tournoi.

Par défaut : matchs des 3 derniers jours (`--days N` pour remonter) ; `--archive` reprend tous les événements des calendriers une fois ; `--feed <nom>` limite à un flux. Pour ajouter un calendrier, ajouter son adresse `.ics` à `FEEDS` et vérifier les rattachements avec `--dry-run --archive`, qui affiche chaque titre et la race trouvée.

### Asyncs ALTTPR

[ALttPR Asyncs](https://alttprasyncs.com) regroupe des seeds async en séries : entraînements d'un tournoi, qualifs live du Main (la room racetime.gg, puis des asyncs sur la même seed), ligues, séries hebdomadaires. Pas d'API : `services/alttpr-asyncs.js` lit les pages `/series`, `/series/<id>` et `/results/<id>`.

`sync-alttpr-asyncs.js` (tâche `tournaments-discover`) rattache chaque série au tournoi ALTTPR dont elle parle, par le nom : même genre de tournoi (main, crosskeys, co-op, spoiler, enemizer…) et même année, ou même numéro de saison ou d'édition. Une série ambiguë est signalée, pas rattachée ; `--link <série> <tournoi>` en rattache une à la main (gardée ensuite), `--unlink` la retire. Le résultat va dans `tournament.alttprAsyncs` :
- série d'entraînement : titre, lien et nombre de seeds, en bouton sur la page du tournoi ;
- série de qualifs (titre contenant « qualif ») : chaque seed avec sa room et ses résultats (arrivées live et asyncs ensemble, abandons, VOD), relus pendant 30 jours, affichés dans l'onglet Qualifications (masqués en mode anti-spoiler).

[SMZ3 Asyncs](https://www.smz3asyncs.com) tourne sur le même logiciel (dates en UTC, hash en tableau) : le service prend l'adresse du site en dernier argument. Ses séries ne suivent pas les noms de tournois ALTTPR ; `sync-sheet-swiss.js` les rattache depuis sa config (`asyncs` : série d'entraînement, et seed de qualif hors série, lue sur sa page `/async/<id>`).

### ALTTPR League

L'[ALTTPR League](https://alttprleague.com) oppose des équipes de trois joueurs, une fois par semaine dans leur division, puis en playoffs ; chaque match d'équipes compte deux races (1 contre 1, co-op, ou « pilot » : un joueur de chaque équipe joue, l'autre guide). La ligue Open a son propre site, [open.alttprleague.com](https://open.alttprleague.com), avec le même logiciel. Pas d'API : `services/alttpr-league.js` lit la page de chaque équipe d'une saison (`/season_<n>/teams/<équipe>/`), qui contient un onglet par saison de l'équipe : ligue, division, effectif, puis chaque match (semaine ou tour de playoffs, adversaire, joueurs et temps de fin de chaque race).

`sync-alttpr-league.js` crée un tournoi par saison et par ligue (`source.type: 'alttpr-league'`, `source.externalId: '<invitational|open>/<saison>'`) : une phase « Saison régulière » (un groupe par division, le tour est la semaine) et une phase « Playoffs », un match par match d'équipes, au score des races gagnées, avec les joueurs de chaque équipe qui l'ont couru. Le site ne donne pas les rooms racetime.gg ; chaque race est retrouvée :

1. **par ses temps de fin**, que la League donne à la seconde, parmi les rooms ALTTPR de 2 à 4 participants dont l'objectif ou l'info parle d'une ligue : deux temps suffisent, un seul s'il s'accompagne des noms des joueurs. Certaines races n'ont que `finishTime` (« P0DT01H38M52S ») sans `finishTimeMs` : les deux sont lus ;
2. **par les noms des joueurs**, dans la semaine de la race (datée par les races trouvées par leurs temps ; une semaine sans aucune est placée entre ses voisines) : une room dont l'info nomme la League (« ALTTPR League S8 Invitational - A vs. B », abandons compris), ou toute room ALTTPR de la période dont les temps sont à moins d'une minute de ceux de la League (en 2020, les rooms SRL n'ont que le mode en objectif, et leurs temps diffèrent de quelques secondes des temps officiels).

Un nom de joueur correspond à un participant quand l'un contient l'autre (`sideNamesPlayer`) ; une room « pilot » n'a qu'un participant par équipe. Les races déjà rattachées à un autre tournoi y restent. Les participants du tournoi reçoivent le compte racetime.gg qui a couru leurs races. Environ 90 % des races sont retrouvées ; la saison 2 (2020, sur SRL) l'est aux deux tiers.

`--current` ne reprend que la dernière saison de chaque ligue ; `--site <invitational|open>` et `--season <n>` en choisissent une ; `--dry-run` affiche les races non retrouvées.

### Runs des marathons GDQ

Les marathons Games Done Quick (AGDQ, SGDQ, Frost et Flame Fatales…) accueillent régulièrement des runs et des races randomizer. L'API publique du tracker GDQ (`services/gdq.js`) donne chaque marathon, ses runs, leurs joueurs et leurs vidéos (VOD YouTube, ajoutées quelques semaines après le marathon). `sync-gdq-runs.js` garde les runs dont la catégorie ou le nom parle de randomizer (« Random Seed » des roguelikes ne compte pas) et les range dans `marathonruns`, rattachés au jeu du site :

- par la catégorie Twitch du run, quand elle est donnée, parmi celles des jeux (si plusieurs jeux la partagent : celui que le nom du run désigne, sinon celui dont le nom officiel est la catégorie, alttp plutôt que ses hacks) ;
- sinon par le nom du run, sans « Randomizer » ni « BONUS GAME n - » ;
- `GAME_HINTS` pour les noms qu'aucun des deux ne trouve (randomizer combo SMZ3).

Ce rattachement est dans `helpers/marathon-games.js`, commun avec les runs ESA.

Un run d'un jeu absent du site est signalé et laissé de côté. En routine, les marathons des 400 derniers jours sont relus (pour les VOD ajoutées après coup) ; `--all` les reprend tous. `GET /api/games/:id/marathon-runs` donne les runs d'un jeu ; l'onglet Streams de la page du jeu les liste sous les streams en direct (marathon, catégorie, joueurs, VOD) ; un joueur dont le nom ou un alias est celui d'un seul profil du site renvoie vers sa page, et la section reste masquée pour un jeu qui n'en a pas.

### Runs des marathons ESA

L'European Speedrunner Assembly publie le planning de chaque marathon sur Horaro (`services/horaro.js`, horaro.net : l'API de horaro.org, devenu une archive, est fermée ; si l'API répond par une erreur 5xx, la page publique de l'événement et l'export JSON de chaque planning prennent le relais) : deux plannings par marathon (un par stream) et des événements annexes (Movember, DreamHack, Jingle Jam…), depuis 2013. `sync-esa-runs.js` garde les lignes dont le jeu ou la catégorie parle de randomizer et les rattache au jeu du site comme les runs GDQ, avec ses propres `GAME_HINTS` (« Pokemon Crystal Randomizer », « Kingdom Hearts II »…). Les deux plannings d'un marathon donnent le même événement (« ESA Summer 2026 », `ESASummer26`) ; un run est identifié par son planning, son jeu et sa catégorie, qui ne bougent pas quand le planning est réordonné, et un planning relu efface les runs qu'il n'a plus. Les runs multi-jeux (multiworld Archipelago à plusieurs jeux) n'ont pas de fiche et sont laissés de côté.

VOD : ESA met ses runs sur sa chaîne YouTube, des semaines ou des mois après le marathon, sous le titre « Jeu [Catégorie] by Runner - #ESASummer26 ». Un run prend la vidéo portant le tag de son marathon qui nomme son jeu (« Randomizer » mis à part), et sa catégorie quand plusieurs le font. À défaut, le lien du planning s'il s'agit d'une vidéo d'ESA (certaines ne sont pas répertoriées) : les VOD Twitch des anciens marathons ont disparu, et les liens des vieux plannings peuvent être la vidéo personnelle d'un joueur. 2 unités de quota pour 50 vidéos. En routine, les plannings des 400 derniers jours sont relus ; `--all` les reprend tous.

### Streams en direct

Twitch n'a pas de catégorie pour les randomizers. Chaque passe de `routes/streams.js` lit donc tous les streams des catégories des jeux du site (`helpers/twitch-categories.js`) et garde ceux d'un randomizer (`helpers/stream-detection.js`) :

- **Une preuve dans le titre suffit** : « randomizer », « rando », « Archipelago », « multiworld »…, les mots propres à un jeu (modes, tournois, outils), et le sigle de n'importe quel randomizer : la catégorie suit le jeu, le titre parle parfois encore du précédent. Un randomizer annoncé pour plus tard, ou nié, ne compte pas.
- **Les indices se cumulent** : un tag, une commande alignée en fin de titre, un mot de course (« race », « seed », « tournament »…). Tags et commandes restent d'un stream à l'autre, et on court aussi le jeu d'origine. Un seul indice suffit pour un jeu surtout streamé en randomizer (`SCENES`), ou quand la personne en a couru le randomizer au moins 10 fois ; il en faut deux ailleurs. Ils ne valent rien si le titre parle du jeu d'origine ou d'un autre (« any% », « first playthrough », « remake »…).
- **D'autres sources désignent une chaîne** : les joueurs des courses racetime.gg en cours, les restreams qui nomment ces joueurs, les chaînes citées (`@…`) par le titre d'un stream reconnu, et celles d'un marathon pendant un run randomizer.
- **Tout Twitch** est parcouru toutes les 30 min, en production seulement : environ 900 requêtes, faites quand le quota est libre. Hors des catégories du site, seuls comptent les mots sans autre sens. Les passes suivent ensuite les chaînes trouvées.

Twitch oublie environ un stream sur vingt dans la liste d'une catégorie, et jamais les mêmes. Chaque passe redemande donc par leur nom les chaînes de la dernière liste et celles trouvées en parcourant Twitch.

Quand plusieurs jeux partagent une catégorie (combo, hack, édition), le stream va à celui que nomme le titre (`NAMES_IN_TITLES`), sinon au jeu dont les autres dérivent. Une rediffusion (« rerun »), que Twitch donne comme un direct, passe en fin de liste et n'est pas comptée.

Un mot ajouté à ces listes se vérifie d'abord sur de vrais titres : « AP », « racing » ou « randomized » ont un autre sens dans certains jeux.

### VOD des joueurs

Les joueurs streament leurs races. `sync-race-vods.js` prend les races racetime.gg terminées, lit sur racetime.gg la chaîne Twitch de chaque joueur (`/data` de la race) et cherche la rediffusion en cours au départ de la race, avec un lien sur ce moment de la vidéo. Le résultat est rangé dans `race.vods` (`userId`, `userName`, `twitchName`, `vodUrl`), à part de `entrants`, que la synchronisation racetime.gg réécrit. Une race est cherchée jusqu'à 12 h après sa fin (`vodSearchedAt`), puis laissée de côté. Il faut un appel racetime.gg par race et un appel Twitch par joueur (les rediffusions d'une chaîne servent pour toutes ses races de l'exécution) ; en cas de limite de débit Twitch, le script attend puis réessaie.

À chaque exécution, les VOD trouvées sont vérifiées : une VOD que Twitch a supprimée perd son lien et reçoit `vodGoneAt`, la chaîne reste. La page d'une race affiche un bouton VOD à côté de chaque joueur, et les cartes de match de la page d'un tournoi un bouton par joueur à côté du lien racetime.gg.

### Restreams trouvés sur Twitch

Mido's House ne connaît que les restreams qu'il planifie : une race montée à la main (tie-break…) n'y figure pas, et beaucoup de tournois (Challonge, start.gg) n'y sont pas du tout. `sync-race-restreams.js` les cherche sur Twitch pour les races rattachées à un tournoi, sur les chaînes qui restreament ce tournoi d'après Mido's House, sur les chaînes communautaires de `COMMUNITY_RESTREAMERS` (Randomizer Brasil, qui restreame en portugais des tournois où Mido's House ne la liste pas ; langue lue sur Twitch), sur celle de la personne qui a ouvert la room racetime.gg, sur les chaînes déjà trouvées pour une autre race du même tournoi, et dans la catégorie Twitch du jeu (`integrations.twitch.categoryId`), les chaînes des joueurs exceptées. Un stream compte quand son titre nomme les joueurs (nom racetime.gg ou chaîne Twitch : les deux d'un 1v1, la moitié d'une room plus grande ; dans un 1v1, un nom abrégé suffit si chaque côté de « A vs B » désigne un joueur différent, comme pour les calendriers iCal : « Sombre » pour « SombreV »), ne parle pas d'entraînement et ne désigne pas un autre événement (mêmes mots-clés de série que pour les temps forts Mido's House) :
- race en cours : la chaîne en live, sur la page de la race ; en plus des chaînes ci-dessus, toutes celles en direct dans la catégorie du jeu et dans celles où streament ses joueurs (un randomizer est souvent streamé sous le jeu d'origine), 300 streams par catégorie au plus ;
- race terminée : la rediffusion qui couvre le départ, liée à ce moment, cherchée jusqu'à 12 h après la fin (`restreamSearchedAt`) ; `--recheck` repasse les races déjà cherchées, après l'ajout d'une chaîne. Sans VOD de restream, les rediffusions de la semaine de la catégorie du jeu (`/videos?game_id=…&type=archive`, 500 au plus, lues une fois par catégorie et par exécution) rattrapent une chaîne inconnue que personne n'a vue en direct ;
- `--highlights` (rattrapage) : les temps forts et uploads, quand le titre ne correspond qu'à une seule race du tournoi dans les 14 jours précédents.

Le résultat va dans `race.restreams` (`language`, `url` de la chaîne, `vodUrl`, `title`), fusionné à l'affichage avec les restreams de Mido's House (un par chaîne). Les VOD supprimées par Twitch perdent leur lien, comme pour les joueurs.

### Restreams archivés sur YouTube

Twitch efface les rediffusions en 60 jours au plus ; beaucoup de restreamers les remettent sur YouTube. Avec `YOUTUBE_API_KEY` (Google Cloud, « YouTube Data API v3 »), `sync-race-restreams.js` lit ensuite les vidéos mises en ligne (`services/youtube.js`) des chaînes gardées dans `youtubechannels`, pour les races de tournoi des 30 derniers jours (ou de `--days` ; `--youtube-only` ne fait que cette étape). Les races sont écrites chaîne par chaîne : un quota épuisé en route garde ce qui est trouvé.

Une vidéo compte (`helpers/youtube-restreams.js`) quand son titre nomme les joueurs et ne désigne pas un autre événement, comme sur Twitch, hors chaîne d'un joueur et hors vidéo déjà liée : un direct archivé qui couvre le départ de la race (lien à ce moment, `&t=`), sinon une vidéo mise en ligne dans les 30 jours qui ne correspond qu’à une seule race. Entre plusieurs races des mêmes joueurs, la date du titre (« (03/27/2025) », mois en premier), un tie-break ou le numéro de partie de la série (« G2 », « Game 2 ») départage. Elle va dans `race.restreams` avec `url` de la chaîne (`youtube.com/channel/<id>`), `channel` (son nom), `vodUrl` et la langue de la chaîne (sinon la langue audio de la vidéo).

Certains restreamers (SpeedGaming) remettent leurs restreams en ligne des mois plus tard, une vidéo par partie, titrée avec les pseudos de leur planning. Ces vidéos, trop tardives pour la règle des 30 jours, sont reliées aux entrées du planning (`midosHouse.pastRestreams`, avec leur room) dans la langue de la chaîne : le titre doit nommer les deux joueurs et le tournoi. C'est le tournoi dont le titre reprend le plus de mots du nom qui l'emporte, aucun en cas d'égalité, et jamais un tournoi d'une autre année. Les vidéos d'une même paire vont à ses races dans l'ordre, dans les 6 mois. « Game N » ou « Match N » désigne la N-ième race de la série, une vidéo remise en ligne (même durée à 10 s près) est ignorée, et seule la « Part 1 » d'une vidéo en plusieurs parties est gardée.

Les chaînes des restreamers ne sont listées nulle part, et la chaîne YouTube qui porte le nom d'un restreamer Twitch est souvent celle de quelqu'un d'autre. `discover-youtube-restreamers.js` réunit des candidates :
- les chaînes vérifiées à la main (`MANUAL_CHANNELS`) et celles des vidéos que Mido's House lie ;
- la chaîne YouTube du même nom que chaque restreamer Twitch de Mido's House, Hyrule Town Hall et SpeedGaming, ou trouvé sur une race (titres Twitch, iCal) ;
- les chaînes des vidéos trouvées par une recherche YouTube par tournoi, tous jeux confondus, ceux qui ont le plus de races sans VOD de restream d'abord : son nom (« Ocarina of Time Randomizer <tournoi> » pour OoTR, YouTube lisant « OoTR » comme « root »), puis par langue (français, deutsch, español, português), quand l'une de ces vidéos est le restream d'une race en base. Une recherche coûte 100 unités, et YouTube en limite le nombre à part (100 par jour, réponse 429) : 40 par jour au plus, chacune faite une seule fois (`youtubesearches`, gardé même en `--dry-run`).

Une candidate est gardée (`status: accepted`) quand au moins 2 de ses vidéos sont les restreams de races différentes (mises en ligne peu après la race, ou plus tard d'après un planning), sinon écartée ; chaque chaîne est revue au bout de 90 jours (`--revalidate` : toutes, `--rejected` : les écartées). Sa langue est celle de son restreamer Twitch sur Mido's House, sinon la langue audio de ses restreams.

Hors découverte, tout passe par `playlistItems` et `videos` (1 unité par lot de 50, sur 10 000 par jour). Les vidéos YouTube liées aux races sont vérifiées une fois par jour, réparties sur les 48 passages de `race-vods` (les vérifier toutes à chaque passage épuisait le quota) ; une panne ou un quota épuisé n'arrête pas la recherche sur Twitch. Les liens de Mido's House sont vérifiés à chaque exécution de `sync-schedule-sites.js`, et reçoivent au passage leur chaîne (`url`, `channel`).

L'affichage donne la priorité à Twitch : les liens Twitch d'abord ; une vidéo YouTube n'apparaît que si aucune VOD Twitch de sa langue ne reste, et remplace alors le simple lien vers la chaîne Twitch. Les liens YouTube sont rouges, avec le logo YouTube, comme les liens Twitch le sont en violet.

## Modèle de données

Les schémas sont dans [`models/index.js`](../models/index.js).

| Collection | Contenu |
|------------|---------|
| `games` | Un jeu randomizer, ses ressources et ses intégrations externes |
| `races` | Une course (racetime.gg ou SpeedRunsLive, URL `/srl/<id>`) |
| `tournaments` | Un tournoi start.gg ou Challonge, ses phases, ses participants et, pour OoTR, ses races planifiées sur Mido's House |
| `matches` | Un match de tournoi et les courses qui y sont liées |
| `players` | Un joueur = un compte racetime.gg (`userId`), avec ses alias (pseudos utilisés ailleurs) |
| `marathonruns` | Un run randomizer d'un marathon (GDQ) : marathon, jeu, catégorie, joueurs, vidéos |
| `youtubechannels` | Une chaîne YouTube candidate pour les restreams : gardée ou écartée, avec sa langue |
| `youtubesearches` | Les recherches YouTube déjà faites par la découverte des chaînes, et leurs vidéos |
| `discoveryskips` | Liens Challonge écartés par la découverte speedgaming.org (pas un randomizer, bracket privé…), revus après 30 jours, et tournois start.gg doublons d'un tournoi en base (`permanent`) |
| `rando_list_cache` | Copie brute de rando-list et métadonnées de la dernière synchronisation |
| `pageviews`, `outboundclicks` | Audience sans cookie, gardée 13 mois : pages vues et liens suivis vers d'autres sites (`services/audience.js`) |

### Joueurs et participants

racetime.gg est la source de vérité : un joueur est un compte racetime (`userId`), affiché sous son nom racetime actuel (celui de son profil, ou de sa dernière course si elle est plus récente que la dernière lecture du profil), quels que soient les pseudos de ses anciennes courses. Un compte que racetime ne connaît plus est marqué supprimé (`racetimeDeletedAt`) : il quitte la liste des joueurs et la recherche, ses courses restent ; il revient s'il répond de nouveau. Les joueurs SpeedRunsLive, sans compte, sont reconnus à leur nom. Les noms de tournoi ne créent pas de joueur.

Chaque participant de tournoi garde le compte racetime qui a couru ses matchs (`racetimeUserId`, `racetimeName`, [`helpers/participant-accounts.js`](../helpers/participant-accounts.js)), trouvé dans cet ordre :

1. les races 1v1 liées à ses matchs, y compris sous le nom start.gg « Préfixe | Gamertag » des sets ;
2. pour une équipe, les comptes qui l'ont courue contre plusieurs adversaires, appariés aux noms des membres ;
3. le compte qu'a eu le même nom, ou le même compte start.gg, dans un autre tournoi (si ce nom n'a jamais eu qu'un compte) ;
4. le compte racetime de ce nom exact dans les catégories du jeu du tournoi ;
5. le seul compte des races du tournoi encore libre qui ressemble au nom.

La page d'un ancien pseudo ou d'un nom de bracket qui mène à un seul compte redirige vers la page du compte.

Toutes les pages tranchent qui est qui avec la même règle ([`helpers/player-identity.js`](../helpers/player-identity.js)) : liste des joueurs, page joueur, comparaison, recherche, aperçu SEO. Deux comptes racetime du même nom (discriminants différents) sont deux joueurs ; la liste et la recherche affichent alors le discriminant (`pseudo#1234`). Une course sans compte (SpeedRunsLive, import manuel) ou un participant de tournoi sans `racetimeUserId` va au joueur qui a ce nom en alias, sinon au seul compte qui porte ce nom ; un nom porté par plusieurs comptes ne va à aucun et reste un joueur connu par son nom. Une page `/players/name/<nom>` d'un compte redirige vers `/players/<userId>` ; si plusieurs comptes portent ce nom, c'est celui écrit exactement ainsi, sinon celui qui a le plus de courses.

### Jeux (`games`)

```
id                 identifiant interne, unique et immuable (ex. "alttp")
name               nom court du jeu
official           { name, releaseDate, releaseYear, website }   — le jeu d'origine
randomizer         { displayName, shortName, tinyName, name, opensource, addedDate, updatedDate }
resources          { officialSite, sites[], trackers[], guides[], other[] }
platforms[], series, logo, image, categories[]
integrations       { randoList, racetime, speedrun, twitch, startgg, challonge, archipelago, multiworld, apworld }
source             { origin: seed | csv-import | rando-list | manual | archipelago | apworld, importedAt }
enabled
```

Deux règles protègent les données saisies à la main :

- **L'`id` interne fait foi.** Les identifiants externes (slug racetime, id speedrun.com…) sont rangés dans `integrations.*` et ne le remplacent jamais.
- **`confidence: 'manual'` n'est jamais écrasé.** Chaque intégration porte un champ `confidence` : `auto` (trouvé par un script, peut être mis à jour) ou `manual` (fixé par un admin, laissé tel quel par les scripts).

**Lien avec rando-list.** `sync-rando-list.js` retrouve les randomizers d'un jeu par ses noms : `name`, `official.name`, `randomizer.name`, `randomizer.shortName` et surtout `integrations.randoList.gameName` et `gameNames`, les noms exacts de rando-list. Chaque nom de rando-list trouvé y est enregistré, pour que le lien survive à un changement de nom ou d'id. Le préfixe de génération de `Pokémon.yml` (« (III) Pokémon Emerald ») est ignoré.

**Lien avec Archipelago et Multiworld.** `sync-archipelago-games.js` lit la page `/games` des deux sites (`services/archipelago.js`) et rattache chaque monde à un jeu : d'abord par `integrations.archipelago.gameName` / `integrations.multiworld.gameName` (enregistré à chaque synchronisation ; avec `confidence: 'manual'`, fixé à la main), puis par la table `OVERRIDES` du script, le monde archipelago.gg du même nom, les liens archipelago.gg / multiworld.gg que le jeu a déjà (rando-list) et enfin ses noms (sans accents, « and »/« & », chiffres romains, parenthèses, sous-titre). Un monde sans jeu devient un jeu (`source.origin: archipelago`, id fait des initiales de son nom) ; un nom qui désigne plusieurs jeux est signalé et laissé de côté. Les liens ajoutés portent `source: 'archipelago'` : la synchronisation les remplace à chaque passage, et `sync-rando-list.js` les conserve. Quand un jeu a sa page sur un de ces sites, l'API masque le lien générique de rando-list vers ce site.

**APWorlds communautaires.** Un lien marqué Archipelago ou Multiworld qui n'est pas sur archipelago.gg / multiworld.gg (dépôt GitHub d'un monde distribué à part) s'affiche comme « APWorld communautaire (non officiel) », après les pages des deux sites, avec un ⚠️ quand le tableur le dit cassé (« Broken on Main »).

`sync-community-apworlds.js` lit le tableur communautaire des APWorlds (`services/community-apworlds.js`, export xlsx, le seul qui garde les liens) et rattache chaque ligne à un jeu : par `integrations.apworld.gameNames`, puis la table `OVERRIDES` du script, puis les noms du jeu **à l'identique** (noms du site, rando-list, Twitch, mondes archipelago.gg / multiworld.gg). Une ligne qu'une forme approchée seulement rattache (sous-titre, sans parenthèses…) n'est ni liée ni créée : elle est signalée « à vérifier » et se règle dans `OVERRIDES`. Une ligne renommée dans le tableur (« Nom » devenu « Nom (Auteur) », deux forks d'un même monde, nouveau nom pour le même dépôt) revient d'elle-même au jeu dont elle remplace le nom. Une ligne sans aucun jeu proche devient un jeu (`source.origin: apworld`) ; un tel jeu dont les lignes ont quitté le tableur depuis 7 jours (`integrations.apworld.leftAt`) et à qui plus rien n'est rattaché (autre intégration que Twitch, lien, tournoi, run de marathon, course multiworld) est supprimé, avec sa jaquette et son histoire (au-delà de 30 d'un coup, rien n'est supprimé : le tableur est plus probablement cassé). Chaque jeu reçoit, en `source: 'apworld'` : l'APWorld (téléchargement, à défaut guide ou Discord) avec sa stabilité (`apworldStatus`), le tracker, le guide d'installation et, dans l'onglet Discord, l'invitation au serveur du fil de support (Archipelago, ou AP After Dark pour les jeux 18+ : un fil ne s'ouvre qu'aux membres) ; `integrations.apworld.mature` garde la mention 18+ / non classé du tableur. La ligne du monde core (« Core ») ou du monde de la page archipelago.gg / multiworld.gg du jeu ne donne pas d'APWorld, cette page en tient lieu ; une variante (« Ship of Harkinian », « Fabric »…) garde le sien. Pour les APWorlds venus d'ailleurs (rando-list, ajout à la main), l'API les masque, sans les supprimer, dès que le jeu a sa page sur un des deux sites.

**Fusion de jeux.** Un même jeu peut figurer plusieurs fois dans rando-list (une entrée par plateforme ou par édition) ; sur le site, il n'en fait qu'un. La fusion (panneau admin, ou `node scripts/merge-games.js <cible> <source>... [--rename <id>] [--short-name "<libellé>"]`, code dans `services/game-merge.js`) garde le jeu cible et supprime les sources : leurs ressources s'ajoutent sans doublon d'URL, ce qui manque à la cible (logo, plateformes, intégrations, catégories) est repris, leurs catégories racetime.gg deviennent des catégories supplémentaires de la cible (les courses ne sont pas modifiées) et leurs noms rando-list passent dans `gameNames`. La synchronisation suivante retrouve donc les sites de toutes les versions et ne les signale plus comme nouveaux jeux.

À l'affichage, la page d'un jeu prend `randomizer.displayName` comme titre et `official.name` comme sous-titre. Le serveur l'écrit complète dans le HTML (`services/seo-pages.js`), le navigateur la met à jour ensuite (`public/js/game-detail.js`) :

- **Pas de description** dans l'en-tête, par choix : l'intro de l'histoire est en haut de l'onglet « Histoire » et sert à la description lue par les moteurs de recherche.
- **Bouton principal** : `resources.officialSite`, ou le seul site connu s'il n'y en a qu'un, mais jamais un lien Discord, fil d'entraide ou fichier joint (`helpers/official-site.js`). Son libellé dit où il mène et ce qu'on y fait : « Visiter example.com », « Télécharger sur GitHub », « Voir sur GitLab » (`helpers/official-link.js`). « Débuter » s'y ajoute quand l'onglet Ressources contient autre chose et n'est pas déjà ouvert.
- **Onglets** (`helpers/game-tabs.js`) : les onglets vides sont masqués, et la page s'ouvre sur les classements, sinon sur les ressources si elles contiennent plus que le lien du bouton, sinon sur l'histoire. Le navigateur corrige ce que le serveur ne savait pas encore (classements racetime.gg, streams en direct).
- **Dans la même série** (`helpers/game-series.js`) : jusqu'à douze jeux de la même `series`, les plus proches d'abord. La série porte le nom que lui donne rando-list ; un jeu de deux séries les porte toutes les deux, séparées par « ; ». Un nouveau jeu reçoit la sienne à sa création : celle de rando-list, sinon la série d'au moins trois jeux du site dont le nom commence son titre. Une série saisie dans l'admin n'est jamais remplacée.

L'ancien champ `randomizer.website` a été supprimé le 2026-10-31 : le site officiel ne vit plus que dans `resources`.

### Histoires des jeux

`public/data/history/<id>.json` : intro, événements et sources, en français et en anglais ; règles d'écriture et de mise à jour dans [HISTORIES.md](HISTORIES.md).

- **Dernière version** : `services/project-releases.js` lit les versions des projets des liens propres de chaque fiche (site officiel et sites, pas les trackers) dans la collection `projectreleases`, et garde la dernière de chaque projet dans `Game.latestReleases`, dernière ligne de la frise (3 projets au plus). GitHub sans jeton : le flux `releases.atom`, hors quota de l'API, dit seulement qu'un dépôt a bougé (sa date est celle de la dernière modification, pas de la publication) ; l'API donne ensuite les vraies dates des seuls dépôts changés. Un dépôt partagé par plusieurs jeux (fork d'Archipelago) ne donne que les versions qui nomment le jeu.
- **Histoires à revoir** : `helpers/history-signals.js` compare ces versions, les liens, les tournois et le texte de l'histoire à sa dernière relecture (`data/history-reviews.json`). Seul ce qui peut être un jalon compte ; une version mineure attend 3 à 6 mois.
- **Garde-fous** : `scripts/check-histories.js` refuse, sur les histoires touchées, plus de 2 événements par an, plus d'un événement ajouté à la fois et les textes qui se périment.

## Scripts

Les scripts qui écrivent en base proposent un mode `--dry-run` (ou n'écrivent qu'avec `--apply`) : lire l'en-tête de chaque fichier pour les options.

### Synchronisation (récurrents)

| Script | Commande npm | Rôle |
|--------|--------------|------|
| `sync-racetime-global.js` | `sync:racetime` | Nouvelles courses racetime.gg (tâche `racetime`) |
| `sync-racetime-game.js` | — | Toutes les courses d'un jeu (à la main, admin) |
| `sync-rando-list.js` | `sync-rando-list` (+ `:dry-run`) | Cache rando-list, ressources, nouveaux jeux |
| `check-rando-list-changes.js` | — | Indique à la tâche `rando-list` si rando-list a changé |
| `sync-archipelago-games.js` | `sync:archipelago` (+ `:dry`) | Jeux d'archipelago.gg et multiworld.gg : liens, nouveaux jeux (tâche `archipelago` ; `--no-create`, `--site`, `--verbose`) |
| `sync-community-apworlds.js` | `sync:apworlds` (+ `:dry`) | APWorlds du tableur communautaire : liens, stabilité, nouveaux jeux (tâche `archipelago`, après la précédente ; `--no-create`, `--verbose`) |
| `discover-tournaments.js` | `discover:tournaments` (+ `:dry`, `:startgg`), `--source organizers` | Découverte de tournois |
| `sync-tournaments.js` | `sync:tournaments` (+ `:dry`, `:update`) | Mise à jour des tournois actifs |
| `auto-link-tournaments.js` | `link:tournaments:active` | Rattache les courses aux matchs, et les tie-breaks à leur poule (`--all --tiebreaks-only` pour le rattrapage des anciens tournois) |
| `sync-players-from-races.js` | `sync:players` (+ `:dry`) | Recalcule la collection des joueurs |
| `sync-racetime-profiles.js` | | Nom racetime actuel et comptes supprimés (404, ou profil anonymisé « --Deleted Account-- »), depuis le profil de chaque joueur (`--dry-run`, `--limit N`, `--stale-days N`, `--user ID`) |
| `sync-race-vods.js` | `sync:race-vods` (+ `:dry`) | VOD Twitch des joueurs de chaque race (tâche `race-vods`) |
| `sync-race-restreams.js` | `sync:race-restreams` (+ `:dry`) | Restreams trouvés par le titre Twitch ou YouTube (tâche `race-vods`, après la précédente) |
| `sync-speedgaming.js` | `sync:speedgaming` (+ `:dry`) | Matchs restreamés par SpeedGaming (tâche `schedule-sites`) |
| `sync-schedule-sites.js` | `sync:schedule-sites` (+ `:dry`) | Horaires, restreams et VOD Mido's House et Hyrule Town Hall (tâche `schedule-sites`) |
| `sync-midos-qualifiers.js` | `sync:midos-qualifiers` (+ `:dry`) | Qualifications et classement officiel des tournois de Mido's House avant leur bracket (tâche `schedule-sites`) |
| `sync-midos-league.js` | `sync:midos-league` (+ `:dry`) | Saisons de l'OoTR League en tournois (tâche `schedule-sites`, avec `--current`) |
| `sync-midos-events.js` | `sync:midos-events` (+ `:dry`) | Tournois de Mido's House sans bracket start.gg ni Challonge (tâche `schedule-sites`, avec `--active`) |
| `sync-speedrace.js` | `sync:speedrace` (+ `:dry`) | VOD Speedrace des restreams Mido's House (tâche `schedule-sites`) |
| `sync-localhorst.js` | `sync:localhorst` (+ `:dry`) | Restreams planifiés sur alttp.localhorst.tv (tâche `schedule-sites`) |
| `sync-ical-restreams.js` | `sync:ical-restreams` (+ `:dry`) | Restreams des calendriers iCal des chaînes de restream (tâche `schedule-sites`) |
| `sync-alttpr-asyncs.js` | `sync:alttpr-asyncs` (+ `:dry`) | Séries async ALTTPR et résultats des qualifs (tâche `tournaments-discover`) |
| `sync-alttpr-league.js` | `sync:alttpr-league` (+ `:dry`) | Saisons de l'ALTTPR League (Invitational et Open) en tournois (tâche `tournaments-discover`, avec `--current`) |
| `sync-gdq-runs.js` | `sync:gdq-runs` (+ `:dry`) | Runs randomizer des marathons GDQ (tâche `tournaments-discover`) |
| `sync-esa-runs.js` | `sync:esa-runs` (+ `:dry`) | Runs randomizer des marathons ESA, plannings Horaro et VOD YouTube (tâche `tournaments-discover`) |
| `sync-marathon-restreams.js` | — | Restreams des marathons dans une autre langue, archivés sur YouTube (tâche `tournaments-discover`) |
| `discover-youtube-restreamers.js` | `discover:youtube-restreamers` (+ `:dry`) | Chaînes YouTube qui archivent des restreams (tâche `tournaments-discover`) |

`npm run sync` enchaîne racetime, joueurs et rando-list.

### Import et enrichissement (à la demande)

| Script | Commande npm | Rôle |
|--------|--------------|------|
| `import-startgg.js` | `import:startgg <url>` | Importe un tournoi start.gg |
| `import-challonge.js` | `import:challonge <id>` | Importe un tournoi Challonge |
| `link-startgg-races.js` | `link:startgg-races <id>` | Lie les courses aux sets start.gg |
| `link-challonge-races.js` | `link:challonge-races <id>` | Lie les courses aux matchs Challonge |
| `link-qualifier-races.js` | `link:qualifiers` | Rattache les courses de qualification |
| `sync-speedrunslive.js` | `sync:speedrunslive` | Historique SpeedRunsLive |
| `enrich-games.js` | `enrich-games` | Complète les jeux via speedrun.com et racetime.gg |
| `enrich-twitch.js` | — | Associe les jeux à leurs catégories Twitch |
| `sync-hash-icons.js` | `sync:hash-icons` | Icônes du hash des seeds (`public/assets/hash/`), depuis les emotes racetime.gg et `data/hash-sets/` |
| `enrich-release-years.js` | — | Renseigne l'année de sortie des jeux depuis IGDB (via leur catégorie Twitch) |
| `fetch-covers.js` | — | Jaquettes (`public/assets/covers/<id>.webp`, WebP sans perte, 528 × 720 au plus) : box art IGDB, verticale, de la fiche de la catégorie Twitch ou trouvée par nom, retenue seulement si elle porte un nom du jeu et sa même année (année exigée hors catégorie Twitch). Par défaut les jaquettes manquantes ; `--replace-non-vertical` remplace aussi les carrées et horizontales, jamais les montages faits à la main (`HAND_MADE`) ; `--speedrun` en secours (lent) |
| `import-games-csv.js` | `import-games <fichier.csv>` | Import de jeux depuis un CSV (modèle : [`data/games-template.csv`](../data/games-template.csv)) |

### Maintenance

| Script | Commande npm | Rôle |
|--------|--------------|------|
| `unlink-race.js` | — | Détache une course de son match (aussi depuis l'admin) |
| `merge-games.js` | — | Fusionne plusieurs jeux en un (aussi depuis l'admin), avec renommage de l'id |
| `migrations/*.js` | — | Migrations ponctuelles, idempotentes |
| `import-audience-logs.js` | — | Reprend l'audience des journaux Nginx, pour les jours d'avant la mesure (voir [DEPLOYMENT.md](DEPLOYMENT.md)) |
| `backup-db.js` | `db:backup` | Archive `mongodump` de la base dans `backups/` (`BACKUP_DIR`), les `BACKUP_KEEP` plus récentes gardées (7 par défaut) |
| `check-security.js` | `check-security` | Vérifications avant déploiement (lancé par `predeploy`) |
| `cron/run-job.sh` | — | Lance une tâche planifiée avec verrou, durée maximale et journal |

### Format du CSV de jeux

Une ligne par jeu, avec les colonnes de [`data/games-template.csv`](../data/games-template.csv) :

| Colonne | Champ |
|---------|-------|
| `my id` | `id` |
| `game name` | `name` |
| `full game name` | `official.name` |
| `shortname rando` | `randomizer.shortName` |
| `official rando name` | `randomizer.displayName` |
| `full rando name` | `randomizer.name` |
| `id game speedrun.com` | `integrations.speedrun.gameId` |
| `id rando racetime.gg` | `integrations.racetime.gameSlug` |
| `very shortname rando racetime.gg` | `integrations.racetime.gameName` |
| `année de sortie du jeu` | `official.releaseDate` (1er janvier de l'année) |
| `série` | `series` |
| `plateforme` | `platforms` (séparées par des virgules) |

```bash
node scripts/import-games-csv.js data/games.csv --dry-run    # aperçu
node scripts/import-games-csv.js data/games.csv --link-only  # ajoute les intégrations sans rien écraser
node scripts/import-games-csv.js data/games.csv --full       # import complet (écrase)
```

## Courses multiworld (racetime.gg/archipelago)

La catégorie racetime `archipelago` regroupe des courses multi-jeux. Ce n'est pas un jeu du site : elle n'a pas de fiche. La synchro racetime importe ses courses (`multiworld: true`) et les rattache aux jeux joués (`games`), avec `helpers/multiworld-races.js`. Aucune devinette n'est faite sur le texte libre :

1. le goal racetime, quand il nomme ses jeux (table `GOAL_GAMES`, par exemple « Kill Ganon (A Link to the Past) » → `alttp`) ;
2. les rooms archipelago.gg liées dans l'info de la course (`/room/…`, ou `/new_room/…`, qui redirige vers la room) : l'API `api/room_status` donne le jeu de chaque slot. Ce nom est relié à une fiche par son nom exact (`integrations.archipelago.gameName`, `multiworld.gameName`, `apworld.gameNames`), seulement s'il ne désigne qu'une fiche. Les rooms lues sont gardées sur la course (`archipelagoRooms`) et ne sont pas relues ;
3. à la main, dans l'onglet Multiworld de l'admin (`gamesSource: 'manual'`). La synchro ne touche plus ces courses, sauf après « Rendre à la synchro ».

Une course sans indice ne reste rattachée à aucun jeu. Les courses rattachées apparaissent sur la fiche de leurs jeux (liste, nombre de courses), dans l'historique des joueurs et dans la recherche, avec un badge « Multiworld ». Comme elles se jouent en équipe, elles sont exclues du face-à-face de la comparaison de joueurs, des catégories et des classements. Dans les jeux les plus joués de la liste des joueurs et de la recherche, une course compte une seule fois, pour son premier jeu (les totaux restent justes) ; sur la page d’un joueur, elle compte pour chacun de ses jeux.

