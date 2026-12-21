/**
 * document-wording.js — the Wording card on Settings → Document notifications
 * (6.228.0).
 *
 * - A fill-in button adds {{name}} where the cursor is, in the box of that
 *   notice that last had focus (its first box if none has).
 * - The preview refreshes a moment after typing stops, and when a notice is
 *   opened, by pressing that notice's Preview button for the person. The
 *   Preview buttons work on their own without this file.
 */

const card = document.querySelector('[data-document-wording]');

if (card) {
  const form = card.closest('form');
  const lastBox = new WeakMap();
  const timers = new WeakMap();

  const refresh = (section) => {
    const button = section.querySelector('[data-preview-button]');
    if (form && button && typeof form.requestSubmit === 'function') form.requestSubmit(button);
  };
  // One timer per notice, so requests close together (typing, or the open
  // notice's toggle event and the first look on load) merge into one
  const refreshSoon = (section, delay = 600) => {
    clearTimeout(timers.get(section));
    timers.set(section, setTimeout(() => refresh(section), delay));
  };

  card.querySelectorAll('details[data-notice]').forEach((section) => {
    section.addEventListener('focusin', (e) => {
      if (e.target.matches('[data-wording-box]')) lastBox.set(section, e.target);
    });
    section.addEventListener('input', (e) => {
      if (e.target.matches('[data-wording-box]')) refreshSoon(section);
    });
    section.addEventListener('change', (e) => {
      if (e.target.matches('select')) refresh(section);
    });
    section.addEventListener('toggle', () => {
      if (section.open) refreshSoon(section, 50);
    });

    section.querySelectorAll('[data-fill-in]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const box = lastBox.get(section) || section.querySelector('[data-wording-box]');
        if (!box) return;
        const text = `{{${chip.dataset.fillIn}}}`;
        const start = box.selectionStart ?? box.value.length;
        const end = box.selectionEnd ?? start;
        box.setRangeText(text, start, end, 'end');
        box.focus();
        lastBox.set(section, box);
        refreshSoon(section);
      });
    });
  });

  // First look: preview the notice that starts open
  const first = card.querySelector('details[data-notice][open]');
  if (first) refreshSoon(first, 50);
}
