// Configuration ESLint : règles recommandées seulement, sans règles de style.
// Lancer avec `npm run lint` (ou `npm run lint:fix` pour les corrections automatiques).
import js from '@eslint/js';
import globals from 'globals';

const unusedVars = {
  // Un `catch (e)` qui ignore l'erreur est voulu ; un nom préfixé par `_` aussi
  caughtErrors: 'none',
  argsIgnorePattern: '^_',
  varsIgnorePattern: '^_',
  // `const { _id, ...rest } = doc` sert à retirer des champs
  ignoreRestSiblings: true,
};

export default [
  {
    ignores: ['node_modules/**', 'scripts/tmp/**', 'backups/**', 'reports/**', '**/*.min.js'],
  },

  js.configs.recommended,

  {
    rules: {
      // Un `catch {}` vide sert aux actions facultatives (défilement, curseur…)
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Serveur, scripts et tests : Node.js en CommonJS
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', unusedVars],
    },
  },

  // Navigateur : scripts classiques chargés par les pages, qui partagent la portée globale
  {
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        // Exposés sur window par ui-events.js, card-list.js, i18n.js, game-label.js, tab-history.js
        escHtml: 'readonly',
        avatarUrl: 'readonly',
        createCardList: 'readonly',
        i18n: 'readonly',
        gameLabel: 'readonly',
        raceGameLabel: 'readonly',
        multiworldBadge: 'readonly',
        tabHistory: 'readonly',
        // Déclarés en haut de api.js
        API: 'readonly',
        getTournamentStatus: 'readonly',
        getTournamentWinnerName: 'readonly',
        findTournamentWinner: 'readonly',
        // Dictionnaires des fichiers i18n/*.js, lus par i18n.js
        en: 'readonly',
        fr: 'readonly',
        es: 'readonly',
        de: 'readonly',
        it: 'readonly',
        pt: 'readonly',
      },
    },
    rules: {
      // Une déclaration de premier niveau peut servir à un autre script de la page
      'no-unused-vars': ['error', { ...unusedVars, vars: 'local' }],
      // Les dictionnaires et API ci-dessus sont déclarés par leur propre fichier
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
];
