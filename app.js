import { SONGS } from './songs.js';
import {
  ERAS,
  LEVELS,
  ROUND_CHOICES,
  ROUND_SONGS,
  STEPS,
  createGame,
  currentIndex,
  currentRound,
  currentSlot,
  offer,
  poolProblems,
  reduce,
  restoreGame,
  roundCount,
  scores,
  spareFor,
  worth,
} from './game.js';
import { encodeAnswers } from './answers.js';
import { $, el, store } from './browser.js';

const TEAMS = [
  { name: 'Team Gabbar', motif: 'star' },
  { name: 'Team Basanti', motif: 'flower' },
  { name: 'Team Mogambo', motif: 'bell' },
  { name: 'Team Anarkali', motif: 'diya' },
];
const ERA_NAMES = { gold: '1950s to 1970s', retro: '1980s and 1990s', modern: '2000s to now' };
const LEVEL_NAMES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
const LEVEL_STAKES = { easy: 'Easy', medium: 'Medium, double points', hard: 'Hard, triple points' };
const DEFAULT_ROUNDS = 2;
const MAX_FETCHES = 6;
const FETCH_TIMEOUT_MS = 20000;
const DECODE_TIMEOUT_MS = 8000;
const OFFER_SWAP_AFTER_MS = 6000;
const NUDGE_SECONDS = 0.5;
const LATEST_START = 28;
const CLIP_SECONDS = 30;
const OPENING_SECONDS = 3;
const PLAYBACK_RMS = 0.12;
const QUIET_RMS = 0.02;

const songsById = new Map(SONGS.map((song) => [song.id, song]));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/* Small helpers */

function icon(name) {
  const template = document.createElement('template');
  template.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return template.content.firstChild;
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const listNames = (names) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/* State */

function readSetup() {
  const saved = store.read('setup');
  return {
    teamCount: [2, 3, 4].includes(saved?.teamCount) ? saved.teamCount : 2,
    names: TEAMS.map((team, i) => saved?.names?.[i] || team.name),
    rounds: ROUND_CHOICES.includes(saved?.rounds) ? saved.rounds : DEFAULT_ROUNDS,
  };
}

const setup = readSetup();
const vetoed = new Set(store.read('vetoed') ?? []);
const nudges = store.read('starts') ?? {};
let played = new Set(store.read('played') ?? []);
let game = restoreGame(store.read('game'), SONGS);
let listOpen = false;
/** False once the host skips the answers, so that a swap does not offer them again. */
let hostHasAnswers = store.read('hostHasAnswers') ?? true;
/** The current song's clip. @type {{ status: 'loading' | 'ready' | 'failed', buffer: Promise<AudioBuffer> } | null} */
let clip = null;
/** The sound now playing or about to. @type {{ key: string, startedAt: number, seconds: number, halt?: () => void } | null} */
let sound = null;

const currentSong = () => songsById.get(currentSlot(game).id);
const startOf = (song) => nudges[song.id] ?? song.start;

/* Loading */

function limitTo(max) {
  const waiting = [];
  let active = 0;
  const pump = () => {
    if (active === max || !waiting.length) return;
    active++;
    waiting.shift()();
  };
  return (job) =>
    new Promise((resolve, reject) => {
      waiting.push(() =>
        job()
          .then(resolve, reject)
          .finally(() => {
            active--;
            pump();
          }),
      );
      pump();
    });
}

function withTimeout(promise, ms) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

const fetchSlot = limitTo(MAX_FETCHES);
const clipData = new Map();
const covers = new Map();
const decoder = new OfflineAudioContext(2, 1, 44100);

const requestClip = (song) =>
  fetchSlot(async () => {
    const response = await fetch(song.previewUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Clip request failed with ${response.status}`);
    return response.arrayBuffer();
  });

function fetchClip(song) {
  if (!clipData.has(song.id)) {
    const data = requestClip(song);
    data.catch(() => clipData.delete(song.id));
    clipData.set(song.id, data);
  }
  return clipData.get(song.id);
}

const decode = (data) =>
  withTimeout(decoder.decodeAudioData(data.slice(0)), DECODE_TIMEOUT_MS);

async function decodeClip(song) {
  const data = await fetchClip(song);
  try {
    return await decode(data);
  } catch (error) {
    clipData.delete(song.id);
    throw error;
  }
}

function fetchCover(song) {
  if (!covers.has(song.id)) {
    const cover = new Image();
    cover.onerror = () => {
      covers.delete(song.id);
      cover.remove();
    };
    cover.src = song.artworkUrl;
    covers.set(song.id, cover);
  }
  return covers.get(song.id);
}

/** Loads the rest of this round, the next round, and a spare for every kind of song in this round. */
function preload() {
  const roundStart = currentRound(game) * ROUND_SONGS;
  const upcoming = game.slots.slice(currentIndex(game), roundStart + 2 * ROUND_SONGS);
  const spares = game.slots
    .slice(roundStart, roundStart + ROUND_SONGS)
    .map((slot) => spareFor(game, slot))
    .filter(Boolean);
  for (const { id } of [...upcoming.slice(0, 2), ...spares, ...upcoming.slice(2)]) {
    const song = songsById.get(id);
    fetchClip(song).catch(() => {});
    fetchCover(song);
  }
}

/** Gets the current song's clip ready. A slow clip counts as failed, but still recovers if it arrives. */
function cueClip() {
  const cued = { status: 'loading', buffer: decodeClip(currentSong()) };
  clip = cued;
  const settle = (status) => {
    cued.status = status;
    if (clip === cued) render();
  };
  const slow = setTimeout(settle, OFFER_SWAP_AFTER_MS, 'failed');
  cued.buffer
    .then(
      () => settle('ready'),
      () => settle('failed'),
    )
    .finally(() => clearTimeout(slow));
}

/* Sound */

let audio = null;

// Without this, an iPhone's silent switch mutes the game.
if (navigator.audioSession) navigator.audioSession.type = 'playback';

async function wakeAudio() {
  if (!audio) {
    audio = new AudioContext();
    // HDMI and Bluetooth speakers sleep in silence and swallow the start of the next sound,
    // which could be all of a 1 second clip. An inaudible tone keeps them awake.
    const tone = new OscillatorNode(audio, { frequency: 30 });
    tone.connect(new GainNode(audio, { gain: 0.0002 })).connect(audio.destination);
    tone.start();
  }
  if (audio.state !== 'running') await audio.resume();
}

function measure(buffer, from, seconds) {
  const first = Math.floor(from * buffer.sampleRate);
  const samples = buffer.getChannelData(0).subarray(first, first + seconds * buffer.sampleRate);
  let power = 0;
  let peak = 0;
  for (const sample of samples) {
    power += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  return { rms: Math.sqrt(power / samples.length), peak };
}

/** Volume that brings clips to one loudness, as new songs are mastered far louder than old ones. Never high enough to distort. */
function levelFor(buffer) {
  const { rms, peak } = measure(buffer, 0, buffer.duration);
  return peak ? Math.min(PLAYBACK_RMS / rms, 1 / peak) : 1;
}

function startSource(buffer, from, seconds, onEnd) {
  const level = levelFor(buffer);
  const length = Math.min(seconds, buffer.duration);
  const offset = Math.max(0, Math.min(from, buffer.duration - length));
  const at = audio.currentTime + 0.02;
  const source = new AudioBufferSourceNode(audio, { buffer });
  const fade = new GainNode(audio, { gain: 0 });
  fade.gain.setValueAtTime(0, at);
  fade.gain.linearRampToValueAtTime(level, at + 0.008);
  fade.gain.setValueAtTime(level, at + length - 0.02);
  fade.gain.linearRampToValueAtTime(0, at + length);
  source.connect(fade).connect(audio.destination);
  source.onended = onEnd;
  source.start(at, offset, length);

  const halt = () => {
    fade.gain.cancelScheduledValues(0);
    fade.gain.setTargetAtTime(0, audio.currentTime, 0.01);
    source.stop(audio.currentTime + 0.06);
  };
  return { startedAt: at, seconds: length, halt };
}

/** Plays part of a clip. Resolves to false when the clip could not be loaded. */
async function play(key, buffer, from, seconds) {
  stop();
  const mine = { key, startedAt: Infinity, seconds };
  sound = mine;
  paintSound();
  try {
    const [loaded] = await Promise.all([buffer, wakeAudio()]);
    if (sound !== mine) return true;
    const onEnd = () => {
      if (sound !== mine) return;
      sound = null;
      paintSound();
    };
    Object.assign(mine, startSource(loaded, from, seconds, onEnd));
    trackProgress();
    return true;
  } catch {
    if (sound === mine) {
      sound = null;
      paintSound();
    }
    return false;
  }
}

function stop() {
  const stopping = sound;
  sound = null;
  stopping?.halt?.();
  paintSound();
}

function markPlayed(song) {
  played.add(song.id);
  store.write('played', [...played]);
}

function playStep() {
  if (clip.status !== 'ready') return;
  const song = currentSong();
  play('step', clip.buffer, startOf(song), STEPS[game.step].seconds);
  markPlayed(song);
}

const playWholeClip = () => play('whole', clip.buffer, 0, Infinity);
const toggleWholeClip = () => (sound?.key === 'whole' ? stop() : playWholeClip());

/* Game flow */

function dispatch(action) {
  const before = game;
  game = reduce(game, action);
  if (game === before) return false;
  store.write('game', game);

  const songChanged = currentSong() !== songsById.get(currentSlot(before).id);
  if (songChanged || game.phase !== before.phase) stop();
  if (songChanged) {
    preload();
    cueClip();
  }
  render();
  if (hostHasAnswers && playingOrder(game) !== playingOrder(before)) openAnswers('changed');
  return true;
}

function startGame(teams, rounds) {
  if (poolProblems({ songs: SONGS, rounds, vetoed }).length) return leaveGame();
  const drawn = createGame({ songs: SONGS, teams, rounds, vetoed, played, random: Math.random });
  ({ game } = drawn);
  played = new Set(drawn.played);
  store.write('game', game);
  store.write('played', drawn.played);
  wakeAudio();
  enterGame();
  openAnswers('start');
}

function enterGame() {
  buildTeams();
  preload();
  cueClip();
  render();
}

function leaveGame() {
  stop();
  game = null;
  clip = null;
  store.write('game', null);
  render();
}

function revealMore() {
  if (clip.status === 'ready' && dispatch({ type: 'more' })) playStep();
}

function reveal(action) {
  if (!dispatch(action)) return;
  markPlayed(currentSong());
  playWholeClip();
}

/* The host's answers */

const ANSWER_WORDS = {
  start: {
    title: 'Answers for the host',
    note: 'Host: scan this for the answers. Everyone else, look away.',
    go: 'Start playing',
  },
  asked: {
    title: 'Answers for the host',
    note: 'Host: scan this for the answers. Everyone else, look away.',
    go: 'Keep playing',
  },
  changed: {
    title: 'The songs changed',
    note: 'Host: the answers on your phone are out of date. Scan this again.',
    go: 'Keep playing',
  },
};

const playingOrder = (game) => game.slots.map((slot) => slot.id).join();

function rememberAnswers(has) {
  hostHasAnswers = has;
  store.write('hostHasAnswers', has);
}

function openAnswers(reason) {
  const { title, note, go } = ANSWER_WORDS[reason];
  $('answers-title').textContent = title;
  $('answers-note').textContent = note;
  $('answers-go').textContent = go;
  $('answers-skip').hidden = reason !== 'start';

  const page = new URL('host.html', location.href).href;
  const code = encodeAnswers({ songs: SONGS, slots: game.slots, round: currentRound(game) });
  $('answers-link').href = `${page}#${code}`;
  drawCode(`${page}#`, code);
  rememberAnswers(true);
  $('answers').returnValue = '';
  $('answers').showModal();
}

async function drawCode(address, code) {
  $('qr').replaceChildren();
  try {
    const { qrcode } = await import('./vendor/qrcode-generator.js');
    const qr = qrcode(0, 'M');
    qr.addData(address, 'Byte');
    qr.addData(code, 'Alphanumeric');
    qr.make();
    $('qr').innerHTML = qr.createSvgTag({ cellSize: 1, margin: 4, scalable: true });
  } catch {
    $('qr').textContent = "The code didn't load. Close this and press Answers to try again.";
  }
}

/* Painting */

function render() {
  const screen = listOpen ? 'list' : !game ? 'setup' : game.phase === 'finished' ? 'finish' : 'game';
  for (const id of ['setup', 'game', 'finish', 'list']) $(id).hidden = id !== screen;
  $('lights').toggleAttribute('hidden', screen === 'list');
  ({ setup: paintSetup, game: paintGame, finish: paintFinish, list: () => {} })[screen]();
  if (screen !== 'game') $('answer').replaceChildren();
  if (screen !== 'finish') $('podium').replaceChildren();
  paintLights();
  paintSound();
}

function paintSetup() {
  $('team-names').querySelectorAll('label').forEach((label, i) => {
    label.hidden = i >= setup.teamCount;
  });
  $('game-size').textContent =
    `${count(setup.rounds * ROUND_SONGS, 'song')}. Each round starts easy and gets harder.`;

  const problems = poolProblems({ songs: SONGS, rounds: setup.rounds, vetoed });
  const shown = problems
    .slice(0, 2)
    .map(({ era, level, have, need }) => `${LEVEL_NAMES[level]} ${ERA_NAMES[era]} has ${have} and needs ${need}.`);
  const hiddenCount = problems.length - shown.length;
  if (hiddenCount) shown.push(`${count(hiddenCount, 'other group')} ${hiddenCount === 1 ? 'is' : 'are'} short too.`);
  $('pool-problem').hidden = !problems.length;
  $('rules').hidden = problems.length > 0;
  $('pool-problem').textContent = problems.length
    ? `Too few songs. ${shown.join(' ')} Switch some on in the song list.`
    : '';
  $('start').disabled = problems.length > 0;
}

function paintGame() {
  const isPlaying = game.phase === 'playing';
  const step = STEPS[game.step];
  const next = STEPS[game.step + 1];

  $('game').dataset.phase = game.phase;
  $('game').toggleAttribute('data-round-over', !isPlaying && isRoundOver());
  $('bauble').dataset.clip = clip.status;
  $('undo').disabled = !game.previous;
  $('round-label').textContent = placeInGame();
  paintLevel(currentSlot(game).level);
  $('offer-points').textContent = worth(game, game.step);
  $('play-step').textContent = clip.status === 'loading' ? 'Loading' : count(step.seconds, 'second');
  $('play').hidden = clip.status === 'failed';
  $('play').disabled = clip.status !== 'ready';
  $('failed').hidden = clip.status !== 'failed';
  $('swap').hidden = !spareFor(game, currentSlot(game));
  $('more').hidden = !next;
  $('more').disabled = clip.status !== 'ready';
  if (next) {
    $('more-label').textContent = `Hear ${count(next.seconds, 'second')}`;
    $('more-cost').textContent = `Then it is worth ${count(worth(game, game.step + 1), 'point')}`;
  }
  $('give-up').textContent = next ? 'Give up, show the answer' : 'Nobody got it, show the answer';
  $('give-up').classList.toggle('button-gold', !next);
  $('give-up').classList.toggle('button-quiet', Boolean(next));

  paintTeams();
  if (isPlaying) {
    $('answer').replaceChildren();
  } else {
    if (!$('answer').hasChildNodes()) $('answer').append(...buildAnswer());
    fitText($('answer').querySelector('h2'));
  }
}

const placeInGame = () =>
  `Round ${currentRound(game) + 1} of ${roundCount(game)}, song ${(currentIndex(game) % ROUND_SONGS) + 1} of ${ROUND_SONGS}`;

/** A new tag plays its entrance, so the room sees the level change. */
function paintLevel(level) {
  if ($('level').dataset.level === level) return;
  $('level').replaceWith(el('span', { id: 'level', className: 'level', data: { level } }, LEVEL_STAKES[level]));
}

const isRoundOver = () => game.results.length % ROUND_SONGS === 0;

let teamCards = [];

function buildTeams() {
  teamCards = game.teams.map((name, team) => {
    const card = {
      score: el('span', { className: 'team-score' }),
      tries: el('p', { className: 'team-tries' }),
      worth: el('small'),
    };
    card.correct = el(
      'button',
      { type: 'button', className: 'button team-correct', onclick: () => reveal({ type: 'correct', team }) },
      icon('check'),
      el('span', {}, 'Correct', card.worth),
    );
    card.wrong = el(
      'button',
      { type: 'button', className: 'button team-wrong', onclick: () => dispatch({ type: 'wrong', team }) },
      icon('cross'),
      el('span', {}, 'Wrong'),
    );
    card.wrong.setAttribute('aria-label', `${name} guessed wrong`);
    card.root = el(
      'li',
      { className: 'team', data: { team } },
      el('div', { className: 'team-head' }, icon(TEAMS[team].motif), el('span', { className: 'team-name' }, name), card.score),
      card.tries,
      el('div', { className: 'team-buttons' }, card.correct, card.wrong),
    );
    return card;
  });
  $('teams').replaceChildren(...teamCards.map((card) => card.root));
}

function paintTeams() {
  const totals = scores(game);
  $('teams').style.setProperty('--digits', String(Math.max(...totals)).length);
  const result = game.phase === 'revealed' ? game.results.at(-1) : null;
  teamCards.forEach((card, team) => {
    const total = String(totals[team]);
    const shown = card.score.textContent;
    card.score.textContent = total;
    if (shown && shown !== total && !reducedMotion.matches) {
      card.score.animate([{ transform: 'scale(1.5)' }, { transform: 'none' }], { duration: 500, easing: 'ease-out' });
    }
    const points = count(offer(game, team), 'point');
    const tries = game.wrongs[team];
    card.worth.textContent = points;
    card.correct.setAttribute('aria-label', `${game.teams[team]} guessed correctly, ${points}`);
    card.tries.replaceChildren(
      ...Array.from({ length: Math.min(tries, 5) }, () => icon('cross')),
      tries ? `${tries} wrong ${tries === 1 ? 'guess' : 'guesses'}` : '',
    );
    card.root.classList.toggle('is-winner', result?.team === team);
  });
}

/** Shrinks a headline from its size in the stylesheet until it fits its box and is no taller than --tallest, in rem. */
function fitText(node) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  node.style.fontSize = '';
  const style = getComputedStyle(node);
  const tallest = parseFloat(style.getPropertyValue('--tallest'));
  let size = parseFloat(style.fontSize) / rem;
  do {
    node.style.fontSize = `${size}rem`;
    size -= 0.3;
  } while (size > 1.4 && (node.scrollWidth > node.clientWidth || node.offsetHeight > tallest * rem));
}

function buildAnswer() {
  const song = currentSong();
  const { team, points } = game.results.at(-1);
  const nextLabel =
    game.results.length === game.slots.length
      ? 'See the final scores'
      : isRoundOver()
        ? `Start round ${currentRound(game) + 2}`
        : 'Next song';
  const cover = fetchCover(song);
  cover.alt = `Cover of ${song.film}`;
  return [
    el('div', { className: 'answer-cover' }, icon('star'), cover),
    el(
      'div',
      { className: 'answer-words' },
      el('h2', { className: 'answer-title' }, song.title),
      el('p', { className: 'answer-film' }, `${song.film}, ${song.year}`),
      el('p', { className: 'answer-singers' }, song.singers),
      team === null
        ? el('p', { className: 'answer-winner' }, 'Nobody got this one')
        : el('p', { className: 'answer-winner', data: { team } }, icon(TEAMS[team].motif), `${count(points, 'point')} for ${game.teams[team]}`),
      el(
        'div',
        { className: 'answer-buttons' },
        el('button', { type: 'button', className: 'button button-gold', onclick: () => dispatch({ type: 'next' }) }, nextLabel),
        el('button', { type: 'button', className: 'button button-quiet', id: 'sing-along', onclick: toggleWholeClip }),
      ),
    ),
  ];
}

function paintFinish() {
  const totals = scores(game);
  const top = Math.max(...totals);
  const winners = game.teams.filter((_, team) => totals[team] === top);
  const isTie = winners.length > 1;
  $('finish-title').textContent = isTie ? "It's a tie" : winners[0];
  $('finish-line').textContent = isTie
    ? `${listNames(winners)} finish on ${count(top, 'point')}`
    : `Winners with ${count(top, 'point')}`;

  const standings = totals
    .map((total, team) => ({ team, total, place: totals.filter((other) => other > total).length + 1 }))
    .sort((a, b) => a.place - b.place);
  $('podium').replaceChildren(
    ...standings.map(({ team, total, place }) =>
      el(
        'li',
        { data: { team, place }, style: `--digits: ${String(total).length}` },
        el('div', { className: 'thread' }),
        el('div', { className: 'ornament' }, el('strong', {}, String(total))),
        el('p', {}, icon(TEAMS[team].motif), game.teams[team]),
      ),
    ),
  );
  fitText($('finish-title'));
}

const LIGHTS_HEIGHT = 116;
const BULBS_PER_SWAG = 3;
const PARTY_BULBS = 15;

const isInRound = () => game && game.phase !== 'finished';

function bulbStates() {
  if (!isInRound()) return Array.from({ length: PARTY_BULBS }, () => ({ state: 'warm' }));
  const roundStart = currentRound(game) * ROUND_SONGS;
  return Array.from({ length: ROUND_SONGS }, (_, bulb) => {
    const i = roundStart + bulb;
    const result = game.results[i];
    if (result) return result.team === null ? { state: 'missed' } : { state: 'won', team: result.team };
    return { state: i === currentIndex(game) ? 'current' : 'unlit' };
  });
}

let paintedLights = '';

function paintLights() {
  const svg = $('lights');
  const { width, height } = svg.getBoundingClientRect();
  if (!height) return;
  const span = (width / height) * LIGHTS_HEIGHT;
  const bulbs = bulbStates();
  const key = JSON.stringify([Math.round(span), bulbs]);
  if (key === paintedLights) return;
  paintedLights = key;

  const swags = bulbs.length / BULBS_PER_SWAG;
  const swag = span / swags;
  const wireY = (x) => {
    const t = (x % swag) / swag;
    return 10 + 104 * t * (1 - t);
  };
  const wire = Array.from({ length: swags }, (_, i) => `Q${(i + 0.5) * swag} 62 ${(i + 1) * swag} 10`);
  const drawBulb = ({ state, team }, i) => {
    const x = ((i + 0.5) * span) / bulbs.length;
    const motif = state === 'won' ? `<use href="#i-${TEAMS[team].motif}" x="-10" y="19" width="20" height="20"/>` : '';
    const dash = state === 'missed' ? '<path class="bulb-dash" d="M-6 30H6"/>' : '';
    return `<g class="bulb" data-state="${state}" ${team === undefined ? '' : `data-team="${team}"`} transform="translate(${x.toFixed(1)} ${wireY(x).toFixed(1)})" style="--i:${i}">
      <circle class="bulb-glow" cy="30" r="34"/>
      <rect class="bulb-cap" x="-7" y="-4" width="14" height="14" rx="3"/>
      <path class="bulb-glass" d="M-8 10H8C20 18 21 38 0 60-21 38-20 18-8 10z"/>${motif}${dash}</g>`;
  };
  svg.setAttribute('viewBox', `0 0 ${span} ${LIGHTS_HEIGHT}`);
  svg.setAttribute('aria-label', isInRound() ? placeInGame() : 'Fairy lights');
  svg.innerHTML = `<path class="wire" d="M0 10 ${wire.join(' ')}"/>${bulbs.map(drawBulb).join('')}`;
}

function paintSound() {
  const key = sound?.key;
  $('bauble').classList.toggle('is-playing', key === 'step');
  $('play').setAttribute('aria-label', game && !$('play').disabled ? `Play ${$('play-step').textContent}` : 'Loading');
  if (!sound) $('ring').style.strokeDashoffset = 1;

  const singAlong = $('sing-along');
  if (singAlong) {
    const isOn = key === 'whole';
    singAlong.hidden = clip.status === 'failed';
    singAlong.replaceChildren(icon(isOn ? 'stop' : 'play'), isOn ? 'Stop the music' : 'Play the clip');
  }
  if (listOpen) {
    for (const button of document.querySelectorAll('[data-sound]')) {
      const isOn = button.dataset.sound === key;
      button.classList.toggle('is-on', isOn);
      button.replaceChildren(icon(isOn ? 'stop' : 'play'), button.dataset.label);
    }
  }
}

function trackProgress() {
  if (!sound) return;
  const heard = Math.max(0, Math.min(1, (audio.currentTime - sound.startedAt) / sound.seconds));
  if (sound.key === 'step') $('ring').style.strokeDashoffset = 1 - heard;
  requestAnimationFrame(trackProgress);
}

/* Song list */

const checks = new Map();
const rows = new Map();

function openList() {
  listOpen = true;
  $('list-body').replaceChildren(...ERAS.map(buildEra));
  render();
  scrollTo(0, 0);
}

function closeList() {
  stop();
  listOpen = false;
  rows.clear();
  $('list-body').replaceChildren();
  render();
  scrollTo(0, 0);
}

function buildEra(era) {
  const groups = LEVELS.map(({ id: level }) => ({
    level,
    songs: SONGS.filter((song) => song.era === era && song.level === level),
  }));
  const tally = el('span', { className: 'era-tally' });
  const paintTally = () => {
    const counts = groups.map(
      ({ level, songs }) => `${songs.filter((song) => !vetoed.has(song.id)).length} ${level}`,
    );
    tally.textContent = `${listNames(counts)} in the game`;
  };
  paintTally();
  return el(
    'section',
    { className: 'era' },
    el('h3', {}, ERA_NAMES[era], tally),
    el('ul', {}, ...groups.flatMap(({ songs }) => songs.map((song) => buildRow(song, paintTally)))),
  );
}

function buildRow(song, onVeto) {
  const mark = el('span', { className: 'check' });
  const start = el('output', { className: 'nudge-value' });
  const row = el('li', { className: 'song' });
  const paint = () => {
    const check = checks.get(song.id);
    start.textContent = `Start ${startOf(song).toFixed(1)}s`;
    row.classList.toggle('is-vetoed', vetoed.has(song.id));
    mark.dataset.ok = check?.ok ?? '';
    mark.replaceChildren(...(check ? [icon(check.ok ? 'check' : 'cross'), check.note] : []));
  };
  rows.set(song.id, paint);

  const listen = async (key, from, seconds) => {
    if (sound?.key === key) return stop();
    if (!(await play(key, decodeClip(song), from, seconds))) setCheck(song, { ok: false, note: "Didn't load" });
  };
  const playFirst = () => listen(`first-${song.id}`, startOf(song), OPENING_SECONDS);
  const nudge = (by) => {
    const to = Math.max(0, Math.min(LATEST_START, startOf(song) + by));
    if (to === song.start) delete nudges[song.id];
    else nudges[song.id] = to;
    store.write('starts', nudges);
    paint();
    stop();
    playFirst();
    if (checks.has(song.id)) checkClip(song);
  };
  const soundButton = (kind, label, onclick) => {
    const button = el('button', { type: 'button', className: 'small-button', onclick, data: { sound: `${kind}-${song.id}`, label } }, icon('play'), label);
    button.setAttribute('aria-label', `${label} of ${song.title}`);
    return button;
  };
  const nudgeButton = (label, by, words) =>
    el('button', { type: 'button', className: 'small-button nudge', 'aria-label': `Start ${song.title} ${words}`, onclick: () => nudge(by) }, label);

  row.append(
    el(
      'label',
      { className: 'song-include' },
      el('input', {
        type: 'checkbox',
        checked: !vetoed.has(song.id),
        onchange: (event) => {
          if (event.target.checked) vetoed.delete(song.id);
          else vetoed.add(song.id);
          store.write('vetoed', [...vetoed]);
          paint();
          onVeto();
        },
      }),
      el('span', { className: 'song-level', data: { level: song.level } }, LEVEL_NAMES[song.level]),
      el('span', { className: 'song-words' }, el('strong', {}, song.title), el('span', {}, `${song.film}, ${song.year}. ${song.singers}`)),
    ),
    mark,
    soundButton('first', `First ${OPENING_SECONDS} seconds`, playFirst),
    soundButton('all', 'Play all', () => listen(`all-${song.id}`, 0, Infinity)),
    el(
      'span',
      { className: 'nudges' },
      nudgeButton('−', -NUDGE_SECONDS, 'half a second earlier'),
      start,
      nudgeButton('+', NUDGE_SECONDS, 'half a second later'),
    ),
  );
  paint();
  return row;
}

function setCheck(song, check) {
  checks.set(song.id, check);
  rows.get(song.id)?.();
}

/** Keeps no clip it loads, as the whole list is too much to hold in memory. */
async function inspect(song) {
  let buffer;
  try {
    buffer = await decode(await (clipData.get(song.id) ?? requestClip(song)));
  } catch {
    return { ok: false, note: "Didn't load" };
  }
  if (Math.abs(buffer.duration - CLIP_SECONDS) > 1.5) {
    return { ok: false, note: `${buffer.duration.toFixed(1)}s long` };
  }
  const opening = measure(buffer, startOf(song), 1).rms * levelFor(buffer);
  if (opening < QUIET_RMS) return { ok: false, note: 'Quiet start' };
  return { ok: true, note: 'Plays' };
}

const inspectSlot = limitTo(MAX_FETCHES);

async function checkClip(song) {
  setCheck(song, await inspectSlot(() => inspect(song)));
}

async function checkAllClips() {
  $('check-all').disabled = true;
  checks.clear();
  for (const paint of rows.values()) paint();
  let done = 0;
  await Promise.all(
    SONGS.map(async (song) => {
      await checkClip(song);
      $('check-summary').textContent = `Checked ${++done} of ${SONGS.length}`;
    }),
  );
  const passed = SONGS.filter((song) => checks.get(song.id).ok).length;
  $('check-summary').textContent = `${passed} of ${SONGS.length} clips play`;
  $('check-all').disabled = false;
}

/* Setup form */

function buildSetup() {
  const years = SONGS.map((song) => song.year);
  $('billing').textContent = `Bollywood songs from ${Math.min(...years)} to ${Math.max(...years)}`;

  const save = () => {
    store.write('setup', setup);
    render();
  };
  const choice = (key, value) =>
    el(
      'label',
      {},
      el('input', {
        type: 'radio',
        name: key,
        value,
        checked: setup[key] === value,
        onchange: () => {
          setup[key] = value;
          save();
        },
      }),
      el('span', {}, String(value)),
    );
  $('team-count').append(...[2, 3, 4].map((n) => choice('teamCount', n)));
  $('round-count').append(...ROUND_CHOICES.map((n) => choice('rounds', n)));
  $('team-names').append(
    ...TEAMS.map(({ name, motif }, team) =>
      el(
        'label',
        { data: { team } },
        icon(motif),
        el('input', {
          value: setup.names[team],
          maxLength: 18,
          placeholder: name,
          spellcheck: false,
          'aria-label': `Name of team ${team + 1}`,
          oninput: (event) => {
            setup.names[team] = event.target.value.trim() || name;
            save();
          },
        }),
      ),
    ),
  );
}

/* Snow */

function startSnow() {
  const canvas = $('snow');
  const pen = canvas.getContext('2d');
  const flakes = Array.from({ length: 70 }, () => ({
    x: Math.random(),
    y: Math.random(),
    size: 0.4 + Math.random(),
    drift: Math.random() * Math.PI * 2,
  }));
  let last = 0;
  let frame = 0;

  const fall = (now) => {
    const elapsed = Math.min(0.05, (now - last) / 1000);
    last = now;
    const { width, height } = canvas;
    pen.clearRect(0, 0, width, height);
    pen.fillStyle = '#fff6e3';
    for (const flake of flakes) {
      flake.y += elapsed * 0.035 * flake.size;
      if (flake.y > 1.02) {
        flake.y = -0.02;
        flake.x = Math.random();
      }
      const x = flake.x * width + Math.sin(now / 2600 + flake.drift) * width * 0.008;
      pen.globalAlpha = 0.14 + 0.22 * (flake.size - 0.4);
      pen.beginPath();
      pen.arc(x, flake.y * height, flake.size * height * 0.0032, 0, Math.PI * 2);
      pen.fill();
    }
    frame = requestAnimationFrame(fall);
  };
  const fit = () => {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
  };
  const applyPreference = () => {
    cancelAnimationFrame(frame);
    pen.clearRect(0, 0, canvas.width, canvas.height);
    if (!reducedMotion.matches) frame = requestAnimationFrame(fall);
  };
  addEventListener('resize', fit);
  reducedMotion.addEventListener('change', applyPreference);
  fit();
  applyPreference();
}

/* Wiring */

function drawMandala() {
  const petals = 28;
  $('mandala').innerHTML = Array.from({ length: petals }, (_, i) => {
    const turn = 360 / petals;
    return `<use href="#petal" transform="rotate(${turn * i} 200 240)"/><circle cx="200" cy="113" r="2.6" transform="rotate(${turn * (i + 0.5)} 200 240)"/>`;
  }).join('');
}

function onKey(event) {
  if (!game || game.phase === 'finished' || $('quit').open || $('answers').open) return;
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest('input, textarea, select')) return;

  const isPlaying = game.phase === 'playing';
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (isPlaying) revealMore();
    else dispatch({ type: 'next' });
  } else if (event.key === ' ' && !event.target.closest('button')) {
    event.preventDefault();
    if (isPlaying) playStep();
    else toggleWholeClip();
  }
}

// A button keeps focus after a mouse click, so the next Space would press it again instead of
// replaying the clip. Keyboard users keep their focus: their clicks have a detail of 0.
document.addEventListener('click', (event) => {
  if (event.detail > 0) event.target.closest('button')?.blur();
});
document.addEventListener('keydown', onKey);
// Turning a phone changes the layout, so headlines have to be fitted again.
addEventListener('resize', render);
// A headline fitted before its font arrived has to be fitted again.
document.fonts.addEventListener('loadingdone', render);

$('start').onclick = () => startGame(setup.names.slice(0, setup.teamCount), setup.rounds);
$('open-list').onclick = openList;
$('close-list').onclick = closeList;
$('check-all').onclick = checkAllClips;
$('play').onclick = playStep;
$('more').onclick = revealMore;
$('give-up').onclick = () => reveal({ type: 'giveUp' });
$('swap').onclick = () => dispatch({ type: 'swap' });
$('retry').onclick = () => {
  cueClip();
  render();
};
$('undo').onclick = () => dispatch({ type: 'undo' });
$('finish-undo').onclick = () => dispatch({ type: 'undo' });
$('again').onclick = () => startGame(game.teams, roundCount(game));
$('change-teams').onclick = leaveGame;
$('open-answers').onclick = () => openAnswers('asked');
$('answers').addEventListener('close', () => {
  if ($('answers').returnValue === 'skip') rememberAnswers(false);
});
$('end-game').onclick = () => {
  const hasScores = game.results.length > 0;
  $('quit-note').textContent = hasScores
    ? 'The scores so far will be the final scores.'
    : 'No song has been answered yet.';
  $('quit-end').textContent = hasScores ? 'See the final scores' : 'Back to setup';
  $('quit').returnValue = '';
  $('quit').showModal();
};
$('quit').addEventListener('close', () => {
  if ($('quit').returnValue === 'end' && !dispatch({ type: 'finish' })) leaveGame();
});

buildSetup();
drawMandala();
startSnow();
if (game) enterGame();
else render();
