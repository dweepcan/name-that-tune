import { SONGS } from './songs.js';
import { decodeAnswers } from './answers.js';
import { $, el, store } from './browser.js';

const PROBLEMS = {
  unreadable: 'Scan the code on the game screen.',
  outdated: 'Refresh this page and scan again.',
};

let sheet = null;
let shown = 0;

function readCode() {
  const code = location.hash.slice(1);
  sheet = decodeAnswers(code, SONGS);
  const saved = store.read('sheet');
  shown = saved?.code === code && sheet.rounds?.[saved.round] ? saved.round : sheet.round;
  paint();
}

function turnTo(round) {
  shown = round;
  store.write('sheet', { code: location.hash.slice(1), round });
  paint();
  scrollTo(0, 0);
}

function paint() {
  $('problem').hidden = !sheet.problem;
  $('rounds').hidden = Boolean(sheet.problem);
  if (sheet.problem) {
    $('problem').textContent = PROBLEMS[sheet.problem];
    $('songs').replaceChildren();
    return;
  }
  $('round').textContent = `Round ${shown + 1} of ${sheet.rounds.length}`;
  $('previous').disabled = shown === 0;
  $('next').disabled = shown === sheet.rounds.length - 1;
  $('songs').replaceChildren(
    ...sheet.rounds[shown].map(({ title, film, year, singers, level }, i) =>
      el(
        'li',
        { data: { level } },
        el('p', { className: 'sheet-number' }, el('strong', {}, String(i + 1)), el('span', {}, level)),
        el('div', {}, el('h2', {}, title), el('p', {}, `${film}, ${year}. ${singers}`)),
      ),
    ),
  );
}

$('previous').onclick = () => turnTo(shown - 1);
$('next').onclick = () => turnTo(shown + 1);
addEventListener('hashchange', readCode);
readCode();
