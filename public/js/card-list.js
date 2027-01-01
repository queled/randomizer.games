// A long list of cards (games, players). Only the cards near the screen are drawn, the
// others as the page scrolls: drawing thousands at once froze the page for seconds on a
// phone. Until then, an empty block as tall as its cards will be stands for each batch,
// so the scrollbar, the footer and the End key work as if they were all there.
(function () {
  'use strict';

  const BATCH = 60;
  // Cards are drawn this many pixels before they come into view
  const MARGIN = 1500;

  /**
   * @param {HTMLElement} grid CSS grid holding the cards, with an id
   * @param {(item: object) => string} cardHtml HTML of a card: one element, whose first
   *   link is the page of the item (the rest of the card leads there too)
   * @returns {(items: object[], scrollY?: number) => void} replaces the cards of the grid.
   *   With `scrollY`, every card down to there is drawn: for a page about to scroll to it.
   */
  window.createCardList = function createCardList(grid, cardHtml) {
    const waiting = new Map(); // empty block -> its items
    let firstCards = 0; // cards drawn at once: they tell how tall a row is
    let rowHeight = 0; // gap included
    let gridWidth = 0;

    const draw = (items) => items.map(cardHtml).join('');
    const columnCount = () => getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const rowGap = () => parseFloat(getComputedStyle(grid).rowGap) || 0;

    const observer = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (isIntersecting) fill(target);
      }
    }, { rootMargin: `${MARGIN}px 0px` });

    function fill(block) {
      const items = waiting.get(block);
      if (!items) return;
      waiting.delete(block);
      observer.unobserve(block);
      block.outerHTML = draw(items);
    }

    function measureRows() {
      const top = grid.children[0].getBoundingClientRect().top;
      const { bottom } = grid.children[firstCards - 1].getBoundingClientRect();
      rowHeight = (bottom - top + rowGap()) / Math.ceil(firstCards / columnCount());
      gridWidth = grid.clientWidth;
    }

    function sizeBlocks() {
      const columns = columnCount();
      const gap = rowGap();
      for (const [block, items] of waiting) {
        block.style.height = `${Math.max(0, Math.ceil(items.length / columns) * rowHeight - gap)}px`;
      }
    }

    function show(items, scrollY) {
      observer.disconnect();
      waiting.clear();
      // Whole rows, so that no batch ends on a hole
      const columns = columnCount();
      const size = Math.ceil(BATCH / columns) * columns;
      for (let start = size; start < items.length; start += size) {
        const block = document.createElement('div');
        block.className = 'cards-to-come';
        waiting.set(block, items.slice(start, start + size));
      }
      firstCards = Math.min(size, items.length);
      // As tall as in the previous list: the page must not shrink, or it would scroll up
      sizeBlocks();
      grid.innerHTML = draw(items.slice(0, size));
      if (!waiting.size) return;
      grid.append(...waiting.keys());
      measureRows();
      sizeBlocks();

      // What the screen shows is drawn now, not at the observer's next turn
      const from = scrollY === undefined ? window.scrollY - MARGIN : 0;
      const to = (scrollY ?? window.scrollY) + window.innerHeight + MARGIN;
      for (const block of [...waiting.keys()]) {
        const { top, bottom } = block.getBoundingClientRect();
        if (top + window.scrollY > to) break;
        if (bottom + window.scrollY > from) fill(block);
      }
      for (const block of waiting.keys()) observer.observe(block);
    }

    // Another width: other columns, other heights
    window.addEventListener('resize', () => {
      if (!waiting.size || grid.clientWidth === gridWidth) return;
      measureRows();
      sizeBlocks();
    });

    grid.addEventListener('click', (event) => {
      if (event.target.closest('a')) return;
      event.target.closest(`#${grid.id} > *`)?.querySelector('a')?.click();
    });

    return show;
  };
})();
