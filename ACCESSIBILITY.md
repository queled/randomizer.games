# Accessibility

Everyone in the randomizer community should be able to use [randomizer.games](https://randomizer.games), including people who browse with a keyboard, a screen reader or a strong zoom. The site is not there yet: this page says what works, what does not, and how to report a barrier.

The reference is [WCAG 2.2](https://www.w3.org/TR/WCAG22/), level AA. **The site does not conform to it today.**

## What works

- **Keyboard**: the menu, the search, the filters, the tabs and the lists of games, races, tournaments, players and live streams are made of standard links, buttons and fields, and the focused one is outlined.
- **Zoom**: pages can be zoomed freely. They fit a window 320 pixels wide, with the two exceptions listed below; wide contents, such as a bracket, scroll in their own frame.
- **Structure**: every page has a main heading and landmarks (header, menu, content, footer), and declares its language in each of the six translations.
- **Images**: covers, logos and seed hash icons have a text alternative.
- **No spoilers**: the switch tells whether it is on, and the results it hides are hidden from screen readers too.

## Known barriers

### With a keyboard

- **Matches of a tournament**: in the bracket and the pools, a match opens with the mouse only. In the bracket, the detail of its games only shows on mouse hover. In the Matches tab, the race of a match opens with the mouse only. *Instead*: the Matches tab lists the matches with their scores, its links to the players and to racetime.gg work, and Enter opens a match from the Calendar tab.
- **Player comparison**: the suggested names can only be picked with the mouse. *Instead*: type the full name of both players, then press Enter.
- **Live streams**: the game name on a stream opens the page of the game with the mouse only. *Instead*: find the game in the list of games.
- **Menu**: no link skips it. The content of a page comes after eight presses of Tab.

### With a screen reader

- The open tab, on the pages of games and tournaments, is not announced. Neither is the state of the mobile menu, open or closed.
- The language menu in the footer and the game filter of the races, tournaments and live pages have no label. The search field of the header only has a placeholder.
- When a search or a filter changes a list, the new number of results is not announced.
- Some information is only an emoji or a letter: the counters on the game cards (races, tournaments, live streams), and the wins and losses in the participants of a tournament.

### With low vision

- Small texts lack contrast on most pages. Where 4.5:1 is expected, the dates and numbers of participants on the cards are at 3:1, the captions of the information tiles at 4:1, badges such as "Ongoing" or "Live" at 2.5:1 and 3.8:1, and the words highlighted in the search results at 2.9:1.
- The list of tournaments and the participants of a tournament scroll sideways in a window narrower than 370 pixels.
- Some links are smaller than the 24 pixels expected: the games on the list of players, and the streams in the calendar of a tournament.

### With motion sensitivity

- The dot of the "Live" badges keeps pulsing when the system asks for less motion.

## Reporting a barrier

[Fill in the accessibility form](https://github.com/queled/randomizer.games/issues/new?template=3-accessibility.yml): the page, and what got in the way. You do not have to mention a disability or to add a screenshot. Without a GitHub account, or to keep it private, send a message on the [Randomizer Discord server](https://discord.gg/AyaZTFUAGe). You can write in English or in French.

The site is maintained by one enthusiast, so there is no set delay for an answer or a fix. Reports in progress are in the [issues labelled `accessibility`](https://github.com/queled/randomizer.games/issues?q=is%3Aissue%20state%3Aopen%20label%3Aaccessibility).

## For contributors

A change to the interface follows these rules:

- anything that reacts to a click is a real link (`<a href>`) or `<button>`, never a `<div>` or a `<span>`;
- every field has a label, every image an `alt`, and every button a name;
- a text has a contrast of at least 4.5:1 with its background;
- no information is given by a color, an emoji or a mouse hover alone;
- with the keyboard only, Tab reaches everything, Enter or Space activates it, and the focus stays visible;
- the page still works in a window 320 pixels wide.

A pull request that removes a barrier listed above, or adds one, updates this page.

## How this was checked

On January 2, 2027, one page of each type, with its tabs, was checked on the production site in Chromium: with [axe-core](https://github.com/dequelabs/axe-core) 4.14 (WCAG 2.2 rules, levels A and AA), with keyboard navigation, and in a window 320 pixels wide. The admin panel was left out.

Nothing was tested with a screen reader, on a phone, or by people with disabilities, so other barriers surely exist. This is a first survey, not a conformance evaluation.
