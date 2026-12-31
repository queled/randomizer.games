# Histoires des jeux

Chaque fiche jeu a un onglet « Histoire », lu depuis `public/data/history/<id>.json` ; l'intro présente le randomizer tout en haut de la fiche et dans les moteurs de recherche. Une tâche planifiée Claude dans le cloud l'entretient chaque lundi : elle écrit l'histoire des nouvelles fiches et met à jour celles des jeux qui ont vraiment bougé. Ce document est sa consigne ; il vaut aussi pour une histoire écrite à la main.

## Comment une histoire reste à jour

| Quoi | Qui | Quand |
|---|---|---|
| La ligne « Dernière version » qui termine la frise | le serveur (`project-releases`), sans IA : versions GitHub, GitLab, GameBanana et Nexus Mods des liens de la fiche | tous les jours |
| La liste des histoires à revoir, avec la raison | le serveur (`history-dossiers`) | tous les jours |
| Le texte : ajouter un jalon, regrouper, retirer | la tâche planifiée | le lundi |

Une histoire est à revoir quand, depuis sa dernière relecture (`data/history-reviews.json`), il se passe quelque chose qui peut être un jalon (`helpers/history-signals.js`), du plus fort au plus faible :

| Signal | Raison |
|---|---|
| `major-version` | nouvelle version majeure d'un des projets (0.x → 1.0, 3.x → 4.0) |
| `new-randomizer` | la fiche mène à un randomizer absent de l'histoire, et rando-list a changé depuis |
| `first-release` | première version d'un projet qui n'en avait pas |
| `first-tournament` | premier tournoi du jeu |
| `minor-versions` | versions mineures, seulement après 3 mois si leurs notes sont longues, 6 mois sinon |
| `uncited-randomizer` | la fiche mène à un randomizer absent de l'histoire, sans date connue |
| `stale-text` | texte qui se périme (« la plus récente au… ») |
| `crowded-year` | trop d'événements sur une même année |

Un correctif ou une version mineure ne déclenche donc rien : la ligne « Dernière version » suffit.

## Mettre à jour une histoire

`node scripts/history-candidates.js --updates --limit 15` donne les histoires à revoir : `signals` (pourquoi), `projects` (versions, notes, README), `links`. Au-delà de 20 versions, `olderReleases` liste les autres (date, tag, titre) : y chercher la première version au nom du jeu. Avec `incomplete`, les plus anciennes manquent : ne pas parler de « première version ». Pour chacune :

1. Lire l'histoire actuelle, puis ce que disent les sources du dossier. Un signal est une piste, pas un fait : lire les notes de version avant de conclure.
2. Décider si c'est un jalon. **Ne rien changer est un résultat normal** : une « 2.0 » qui ne fait que suivre une mise à jour d'Archipelago, ou un simple changement de numérotation, n'en est pas un.
3. Si c'en est un, réécrire la frise pour qu'elle se lise d'un trait, sans empiler :
   - un événement de plus au maximum par mise à jour ;
   - 2 événements au plus pour une même année (4 dans une longue histoire, à partir de 8 événements) ; au-delà, regrouper ;
   - une grosse version absorbe les petites : les versions intermédiaires de la même année tiennent en une proposition dans son événement, ou disparaissent ;
   - un événement mineur (création du dépôt juste avant la première version, version sans nouveauté notable) se fond dans son voisin quand la place manque ;
   - ne jamais retirer un jalon : origine du jeu, première version, 1.0, entrée dans Archipelago, premier tournoi, changement d'auteur, abandon ;
   - ne pas réécrire ce qui est juste et n'est pas concerné : une histoire validée garde ses phrases.
4. Un randomizer absent de l'histoire (`new-randomizer`, `uncited-randomizer`) mérite un événement s'il a une date sûre ; plusieurs petits outils tiennent dans un seul événement. Sans date sûre, le laisser de côté.
5. Revoir l'intro si elle ne dit plus vrai (nouveau randomizer, nouvel auteur, projet arrêté) et compléter les sources.
6. Retirer les textes signalés par `stale-text` : la dernière version est affichée par le site, l'histoire ne la dit jamais. Si la version citée était un vrai jalon, garder l'événement avec sa date, sans « la plus récente ».
7. Marquer la relecture, **que l'histoire ait changé ou non** : `node scripts/history-candidates.js --reviewed <id>…`. Ne pas marquer une histoire dont une source était illisible : elle reviendra la semaine suivante.

Exemple : `public/data/history/pt.json`. Entre octobre et décembre 2026, cinq versions et un nouveau randomizer y tiennent en deux événements, et la note « équivalent d'une 1.4.0 » évite de présenter la 4.0.0 pour ce qu'elle n'est pas.

## Écrire une nouvelle histoire

`node scripts/history-candidates.js --limit 10` donne les fiches sans histoire, avec un champ `repos` (ce que GitHub ou GitLab disent de leurs dépôts). Modèles de ton et de format : `smlw.json`, `aitd.json`, `s12hd.json`.

- Une fiche d'origine « apworld » ou « archipelago » est un monde Archipelago (randomizer multiworld) : son dépôt est en général le lien de la fiche.
- Intro du type « <Jeu> a son randomizer, réalisé par <auteur>. » (APWorld : « <Jeu> a son APWorld pour Archipelago, réalisé par <auteur>. »).
- Si les sources ne donnent pas au moins un événement daté et sûr, ne pas écrire de fichier et ajouter la fiche à `data/history-skipped.json`, sous `games`, dans l'ordre alphabétique : `"<id>": { "name": "<nom>", "checked": "<AAAA-MM>", "reason": "<raison courte en français>" }`.

## Règles d'écriture

L'exactitude prime sur tout.

- Uniquement des faits présents dans une source citée. Aucune date, aucun auteur, aucune version devinés. Un pseudo n'est pas un nom réel, et deux pseudos différents ne sont jamais assimilés. L'auteur d'un dépôt est son propriétaire, sauf si le README dit autre chose.
- Lire les sources elles-mêmes, jamais un résumé de recherche web.
- Pour un fork d'Archipelago (dépôt nommé « Archipelago »), ne retenir que les versions et passages au nom du jeu, et pas la date de création du fork.
- L'intro se lit sans la frise : en une ou deux phrases, ce qu'est le randomizer et depuis quand il existe.
- Seulement des jalons, jamais le détail des versions mineures.
- Année en cours : aucun chiffre exact (versions, téléchargements, courses). Rien, ou un ordre de grandeur (« une dizaine »). Les dates restent permises.
- Jamais « la plus récente », « à ce jour », « au 12 mars » : une phrase doit rester vraie dans un an.
- Français et anglais pour l'intro, chaque titre et chaque texte. Date : année (`"2025"`), ou mois et année dans les deux langues (`{ "fr": "Juin 2025", "en": "June 2025" }`). Phrases courtes et factuelles, au présent de narration.
- Sources : « GitHub — <dépôt> », « GitLab — <dépôt> », « GitHub — versions », « GameBanana — <mod> »…, URL en https.

## Sources et réseau

La session cloud ne peut pas joindre api.github.com : tout ce qu'il faut est dans les dossiers. raw.githubusercontent.com et gitlab.com sont permis pour lire un fichier précis. GameBanana : `https://gamebanana.com/apiv11/Mod/<id>/ProfilePage` (réponse vide par moments : réessayer) ; Nexus Mods : `https://api.nexusmods.com/v2/graphql` ; Steam Workshop : `GetPublishedFileDetails` ; Reddit : `https://api.pullpush.io`.

Un hôte refusé par le réseau (403 du proxy, ENOTFOUND, connexion refusée) ou un dossier en erreur n'est **pas** un manque de sources : laisser la fiche pour la semaine suivante, sans l'écarter ni la marquer relue, et le dire dans le rapport.

## Vérifier et publier

- `node scripts/check-histories.js <id>…` sur chaque fichier touché : langues, sources, densité, textes périssables, un événement de plus au maximum.
- Relire chaque phrase contre sa source ; supprimer ce qui n'est pas sourcé.
- `NODE_ENV=development npm test`.
- Ne commiter que `public/data/history/*.json`, `data/history-skipped.json` et `data/history-reviews.json`, directement sur `main`. Le serveur récupère seul ces commits (`publish-assets`, tous les jours à 6h45 UTC).
