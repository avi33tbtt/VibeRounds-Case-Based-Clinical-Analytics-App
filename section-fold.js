'use strict';
// Expand and collapse for the page's sections. Every section starts open. Nothing is stored or sent.
// A card with a heading hides what follows the heading (also content added later). A heading placed straight in a page hides up to the next such heading.
// The button is added inside the heading and has no text, so scripts that read the heading's text see no change.
(function () {
  const HEADS = '.card > h3, .card > h4, .needcase > h3, section.tab > h3, #llmPanel > h3';
  const inCard = h => !h.parentElement.matches('section.tab, #llmPanel');

  function set(h, open) {
    const btn = h.querySelector(':scope > .fold-btn'); if (!btn) return;
    btn.setAttribute('aria-expanded', String(open));
    if (inCard(h)) {   // fade in only when the person opens a section, not at page load or tab change
      const card = h.parentElement, was = card.classList.contains('is-collapsed');
      card.classList.toggle('is-collapsed', !open); card.classList.toggle('was-opened', open && was);
      if (open && was) setTimeout(() => card.classList.remove('was-opened'), 250);
    }
    else for (let n = h.nextElementSibling; n && !n.matches('h3'); n = n.nextElementSibling) n.classList.toggle('fold-hidden', !open);
  }
  const isOpen = h => h.querySelector(':scope > .fold-btn').getAttribute('aria-expanded') === 'true';

  function decorate() {
    for (const h of document.querySelectorAll(HEADS)) {
      if (h.querySelector(':scope > .fold-btn') || h.closest('#wsEmpty, #guideBox, .uiempty')) continue;
      if (inCard(h) && h !== h.parentElement.querySelector(':scope > h3, :scope > h4')) continue;   // one per card
      const first = [...h.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'fold-btn';
      btn.setAttribute('aria-label', 'Show or hide ' + (first ? first.textContent.trim() : 'section'));
      btn.setAttribute('aria-expanded', String(!(inCard(h) && h.parentElement.classList.contains('is-collapsed'))));
      h.classList.add('fold-head'); h.appendChild(btn);
    }
  }

  // "Collapse all" and "Expand all" under each page title, for the pages with two or more sections. Covers the <details> folds too (close only those this opened).
  function toolbars() {
    for (const page of document.querySelectorAll('section.tab')) {
      if (page.querySelector('.fold-all') || page.querySelectorAll('.fold-head, details').length < 2) continue;
      const bar = document.createElement('div'); bar.className = 'fold-all noprint';
      for (const [text, open] of [['Expand all', true], ['Collapse all', false]]) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
        b.addEventListener('click', () => {
          for (const h of page.querySelectorAll('.fold-head')) set(h, open);
          for (const d of page.querySelectorAll('details.card, details.wsfold')) d.open = open;
        });
        bar.appendChild(b);
      }
      const title = page.querySelector(':scope > .page-head, :scope > h2');
      if (title) title.after(bar); else page.prepend(bar);
    }
  }

  // The whole heading toggles, but not the controls inside it. A jump button (data-ws) opens the section it goes to.
  document.addEventListener('click', e => {
    const jump = e.target.closest('[data-ws]');
    if (jump) { const to = document.getElementById(jump.dataset.ws), h = to && (to.matches('.fold-head') ? to : to.querySelector('.fold-head')); if (h) set(h, true); return; }
    const h = e.target.closest('.fold-head'); if (!h) return;
    if (!e.target.closest('.fold-btn') && e.target.closest('button, a, input, select, label')) return;
    set(h, !isOpen(h));
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    decorate(); toolbars();
    let queued = false;
    new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; decorate(); }); })
      .observe(document.body, { childList: true, subtree: true });
  });
})();
