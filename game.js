export const ERAS = ['gold', 'retro', 'modern'];
export const LENGTHS = [10, 15, 21];
export const STEPS = [
  { seconds: 1, points: 10 },
  { seconds: 2, points: 8 },
  { seconds: 4, points: 6 },
  { seconds: 8, points: 4 },
  { seconds: 15, points: 3 },
  { seconds: 30, points: 2 },
];
const WRONG_GUESS_COST = 2;
const LEAST_POINTS = 1;

/**
 * @typedef {{ era: string, id: number }} Slot
 * @typedef {{ team: number | null, points: number }} Result
 * @typedef {object} Game
 * @property {'playing' | 'revealed' | 'finished'} phase
 * @property {string[]} teams
 * @property {Slot[]} slots one per song in the game, in playing order
 * @property {Record<string, number[]>} bench unused song ids per era, best swap first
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

const available = (songs, vetoed, era) =>
  songs.filter((song) => song.era === era && !vetoed.has(song.id));

/** Why a game of this length cannot be drawn. Empty when it can. */
export function poolProblems({ songs, length, vetoed }) {
  const need = Math.floor(length / ERAS.length);
  const counts = ERAS.map((era) => ({ era, have: available(songs, vetoed, era).length }));
  const short = counts.filter(({ have }) => have < need);
  if (short.length) return short.map(({ era, have }) => ({ kind: 'era', era, have, need }));

  const roomForExtra = counts.filter(({ have }) => have > need).length;
  if (roomForExtra >= length % ERAS.length) return [];
  return [{ kind: 'total', have: counts.reduce((sum, { have }) => sum + have, 0), need: length }];
}

/**
 * Returns the new game and the played list to keep. An era that had too few unplayed songs
 * starts over in that list.
 */
export function createGame({ songs, teams, length, vetoed, played, random }) {
  if (poolProblems({ songs, length, vetoed }).length) {
    throw new RangeError('Too few songs for this game length');
  }

  const base = Math.floor(length / ERAS.length);
  const withRoom = ERAS.filter((era) => available(songs, vetoed, era).length > base);
  const extra = new Set(shuffle(withRoom, random).slice(0, length % ERAS.length));

  const slots = [];
  const bench = {};
  const startedOver = new Set();
  for (const era of ERAS) {
    const count = base + (extra.has(era) ? 1 : 0);
    const pool = available(songs, vetoed, era);
    const fresh = pool.filter((song) => !played.has(song.id));
    const heard = pool.filter((song) => played.has(song.id));
    const ids = [...shuffle(fresh, random), ...shuffle(heard, random)].map((song) => song.id);
    if (fresh.length < count) startedOver.add(era);
    slots.push(...ids.slice(0, count).map((id) => ({ era, id })));
    bench[era] = ids.slice(count);
  }

  const forget = new Set(songs.filter((song) => startedOver.has(song.era)).map((song) => song.id));
  return {
    played: [...played].filter((id) => !forget.has(id)),
    game: {
      phase: 'playing',
      teams: [...teams],
      slots: shuffle(slots, random),
      bench,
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

export const scores = (game) =>
  game.teams.map((_, team) =>
    game.results.reduce((sum, result) => sum + (result.team === team ? result.points : 0), 0),
  );

/** Points this team would win by naming the song now. */
export const offer = (game, team) =>
  Math.max(LEAST_POINTS, STEPS[game.step].points - WRONG_GUESS_COST * game.wrongs[team]);

export const canSwap = (game) => game.bench[currentSlot(game).era].length > 0;

const freshSong = (game) => ({ step: 0, wrongs: game.teams.map(() => 0) });

const reveal = (game, result) => ({ phase: 'revealed', results: [...game.results, result] });

const MOVES = {
  playing: {
    more: (game) => game.step < STEPS.length - 1 && { step: game.step + 1 },
    wrong: (game, { team }) => ({
      wrongs: game.wrongs.map((count, i) => (i === team ? count + 1 : count)),
    }),
    correct: (game, { team }) => reveal(game, { team, points: offer(game, team) }),
    giveUp: (game) => reveal(game, { team: null, points: 0 }),
    swap: (game) => {
      if (!canSwap(game)) return null;
      const index = currentIndex(game);
      const { era } = game.slots[index];
      const [id, ...rest] = game.bench[era];
      return {
        ...freshSong(game),
        slots: game.slots.map((slot, i) => (i === index ? { era, id } : slot)),
        bench: { ...game.bench, [era]: rest },
      };
    },
  },
  revealed: {
    next: (game) =>
      game.results.length === game.slots.length
        ? { phase: 'finished' }
        : { phase: 'playing', ...freshSong(game) },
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

/** Parses a saved game. Returns null when it is not one, or when the song list has since lost a song in it. */
export function restoreGame(saved, songs) {
  if (!MOVES[saved?.phase] || !Array.isArray(saved.slots)) return null;
  const known = new Set(songs.map((song) => song.id));
  const isIntact = (game) => game.slots.every((slot) => known.has(slot.id));
  if (!isIntact(saved) || (saved.previous && !isIntact(saved.previous))) return null;

  const dropLostSongs = (game) => ({
    ...game,
    bench: Object.fromEntries(
      ERAS.map((era) => [era, game.bench[era].filter((id) => known.has(id))]),
    ),
  });
  return {
    ...dropLostSongs(saved),
    previous: saved.previous && dropLostSongs(saved.previous),
  };
}
