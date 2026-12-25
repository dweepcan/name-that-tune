export const ERAS = ['gold', 'retro', 'modern'];
export const LEVELS = [
  { id: 'easy', times: 1 },
  { id: 'medium', times: 2 },
  { id: 'hard', times: 3 },
];
export const ROUND_SONGS = LEVELS.length * ERAS.length;
export const ROUND_CHOICES = [1, 2, 4, 6, 8];
export const STEPS = [
  { seconds: 0.5, points: 10 },
  { seconds: 1, points: 8 },
  { seconds: 3, points: 6 },
  { seconds: 6, points: 4 },
  { seconds: 12, points: 2 },
  { seconds: 24, points: 1 },
];
const WRONG_GUESS_COST = 2;
const LEAST_POINTS = 1;

/**
 * @typedef {{ era: string, level: string }} Pair
 * @typedef {{ era: string, level: string, id: number }} Slot
 * @typedef {{ team: number | null, points: number }} Result
 * @typedef {object} Game
 * @property {'playing' | 'revealed' | 'finished'} phase
 * @property {string[]} teams
 * @property {Slot[]} slots one per song in the game, in playing order
 * @property {Slot[]} bench unused songs, best swap first
 * @property {Result[]} results one per answered song, so the current song follows from its length
 * @property {number} step index into STEPS
 * @property {number[]} wrongs wrong guesses on this song, per team
 * @property {Game | null} previous the state one move ago
 */

function shuffle(items, random) {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/** Finds songs and slots of one era and level. */
const isIn = (pair) => (item) => item.era === pair.era && item.level === pair.level;

const available = (songs, vetoed, pair) =>
  songs.filter(isIn(pair)).filter((song) => !vetoed.has(song.id));

/** The era and level pairs with too few songs for this many rounds. */
export function poolProblems({ songs, rounds, vetoed }) {
  return LEVELS.flatMap(({ id: level }) =>
    ERAS.map((era) => ({
      era,
      level,
      have: available(songs, vetoed, { era, level }).length,
      need: rounds,
    })),
  ).filter(({ have, need }) => have < need);
}

/**
 * Returns the new game and the played list to keep. An era and level pair that had too few
 * unplayed songs starts over in that list.
 */
export function createGame({ songs, teams, rounds, vetoed, played, random }) {
  if (poolProblems({ songs, rounds, vetoed }).length) {
    throw new RangeError('Too few songs for this many rounds');
  }

  const forget = new Set();
  const drawQueue = (pair) => {
    const pool = available(songs, vetoed, pair);
    const fresh = pool.filter((song) => !played.has(song.id));
    const heard = pool.filter((song) => played.has(song.id));
    if (fresh.length < rounds) songs.filter(isIn(pair)).forEach((song) => forget.add(song.id));
    return [...shuffle(fresh, random), ...shuffle(heard, random)].map(({ id }) => ({ ...pair, id }));
  };
  const queues = LEVELS.map(({ id: level }) => ERAS.map((era) => drawQueue({ era, level })));
  const drawRound = (round) =>
    queues.flatMap((eras) => shuffle(eras.map((queue) => queue[round]), random));

  return {
    played: [...played].filter((id) => !forget.has(id)),
    game: {
      phase: 'playing',
      teams: [...teams],
      slots: Array.from({ length: rounds }, (_, round) => drawRound(round)).flat(),
      bench: queues.flat().flatMap((queue) => queue.slice(rounds)),
      results: [],
      step: 0,
      wrongs: teams.map(() => 0),
      previous: null,
    },
  };
}

export const currentIndex = (game) =>
  game.phase === 'playing' ? game.results.length : game.results.length - 1;

export const currentSlot = (game) => game.slots[currentIndex(game)];

/** Counts from 0. */
export const currentRound = (game) => Math.floor(currentIndex(game) / ROUND_SONGS);

export const roundCount = (game) => game.slots.length / ROUND_SONGS;

export const scores = (game) =>
  game.teams.map((_, team) =>
    game.results.reduce((sum, result) => sum + (result.team === team ? result.points : 0), 0),
  );

/** Points for naming the current song at this step. */
export function worth(game, step, wrongs = 0) {
  const { times } = LEVELS.find(({ id }) => id === currentSlot(game).level);
  return times * Math.max(LEAST_POINTS, STEPS[step].points - WRONG_GUESS_COST * wrongs);
}

/** Points this team would win by naming the song now. */
export const offer = (game, team) => worth(game, game.step, game.wrongs[team]);

/** The song a swap would bring in for this slot, if there is one. */
export const spareFor = (game, slot) => game.bench.find(isIn(slot));

const freshSong = (game) => ({ step: 0, wrongs: game.teams.map(() => 0) });

const reveal = (game, result) => ({ phase: 'revealed', results: [...game.results, result] });

const finish = (game) => game.results.length > 0 && { phase: 'finished' };

const MOVES = {
  playing: {
    more: (game) => game.step < STEPS.length - 1 && { step: game.step + 1 },
    wrong: (game, { team }) => ({
      wrongs: game.wrongs.map((count, i) => (i === team ? count + 1 : count)),
    }),
    correct: (game, { team }) => reveal(game, { team, points: offer(game, team) }),
    giveUp: (game) => reveal(game, { team: null, points: 0 }),
    swap: (game) => {
      const spare = spareFor(game, currentSlot(game));
      if (!spare) return null;
      return {
        ...freshSong(game),
        slots: game.slots.with(currentIndex(game), spare),
        bench: game.bench.filter((slot) => slot !== spare),
      };
    },
    finish,
  },
  revealed: {
    next: (game) =>
      game.results.length === game.slots.length
        ? { phase: 'finished' }
        : { phase: 'playing', ...freshSong(game) },
    finish,
  },
  finished: {},
};

/** A move the current phase does not allow returns the same game object. */
export function reduce(game, action) {
  if (action.type === 'undo') return game.previous ?? game;
  const change = MOVES[game.phase][action.type]?.(game, action);
  if (!change) return game;
  return { ...game, ...change, previous: { ...game, previous: null } };
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

const isSlot = (slot) =>
  ERAS.includes(slot?.era) && LEVELS.some(({ id }) => id === slot.level) && isCount(slot.id);

function isGame(saved) {
  if (!Object.keys(MOVES).includes(saved?.phase)) return false;
  const { phase, teams, slots, bench, results, step, wrongs } = saved;
  if (![teams, slots, bench, results, wrongs].every(Array.isArray)) return false;
  const isTeam = (team) => isCount(team) && team < teams.length;
  const [fewest, most] = phase === 'playing' ? [0, slots.length - 1] : [1, slots.length];
  return (
    teams.every((name) => typeof name === 'string') &&
    slots.length % ROUND_SONGS === 0 &&
    [...slots, ...bench].every(isSlot) &&
    results.length >= fewest &&
    results.length <= most &&
    results.every((result) => isCount(result?.points) && (result.team === null || isTeam(result.team))) &&
    isCount(step) &&
    step < STEPS.length &&
    wrongs.length === teams.length &&
    wrongs.every(isCount)
  );
}

/** Parses a saved game. Returns null when it is not one, or when the song list has since lost a song in it. */
export function restoreGame(saved, songs) {
  const known = new Set(songs.map((song) => song.id));
  if (!isGame(saved) || !saved.slots.every((slot) => known.has(slot.id))) return null;

  const hasPrevious = saved.previous != null;
  const previous = hasPrevious ? restoreGame(saved.previous, songs) : null;
  if (hasPrevious && !previous) return null;
  return { ...saved, bench: saved.bench.filter((slot) => known.has(slot.id)), previous };
}
