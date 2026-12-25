import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createGame,
  currentSlot,
  offer,
  poolProblems,
  reduce,
  restoreGame,
  scores,
} from './game.js';

const ERAS = ['gold', 'retro', 'modern'];
const songs = ERAS.flatMap((era, e) =>
  Array.from({ length: 24 }, (_, i) => ({ id: e * 100 + i + 1, era })),
);
const eraOf = (id) => songs.find((song) => song.id === id).era;
const idsIn = (era) => songs.filter((song) => song.era === era).map((song) => song.id);

function seeded(seed) {
  let n = seed;
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const draw = (options = {}) =>
  createGame({
    songs,
    teams: ['Gabbar', 'Basanti', 'Mogambo'],
    length: 10,
    vetoed: new Set(),
    played: new Set(),
    random: seeded(1),
    ...options,
  });
const newGame = (options) => draw(options).game;
const act = (game, ...actions) => actions.reduce(reduce, game);
const songIds = (game) => game.slots.map((slot) => slot.id);
const countEras = (game) =>
  ERAS.map((era) => songIds(game).filter((id) => eraOf(id) === era).length);

const more = { type: 'more' };
const giveUp = { type: 'giveUp' };
const next = { type: 'next' };
const swap = { type: 'swap' };
const undo = { type: 'undo' };
const wrong = (team) => ({ type: 'wrong', team });
const correct = (team) => ({ type: 'correct', team });

test('every game length is drawn evenly from the eras with no repeats', () => {
  for (const [length, expected] of [
    [10, [3, 3, 4]],
    [15, [5, 5, 5]],
    [21, [7, 7, 7]],
  ]) {
    for (let seed = 1; seed <= 50; seed++) {
      const game = newGame({ length, random: seeded(seed) });
      assert.equal(new Set(songIds(game)).size, length);
      assert.deepEqual(countEras(game).sort(), expected);
    }
  }
});

test('the leftover song of a 10-song game can come from any era', () => {
  const largest = new Set();
  for (let seed = 1; seed <= 50; seed++) {
    largest.add(countEras(newGame({ random: seeded(seed) })).indexOf(4));
  }
  assert.deepEqual([...largest].sort(), [0, 1, 2]);
});

test('eras are mixed through the game instead of played in blocks', () => {
  const order = songIds(newGame({ length: 21 })).map(eraOf);
  const changes = order.filter((era, i) => i > 0 && era !== order[i - 1]).length;
  assert.ok(changes > 2, `only ${changes} era changes`);
});

test('each reveal step lowers the points on offer and stops at the last step', () => {
  let game = newGame();
  const offers = [offer(game, 0)];
  for (let i = 0; i < 5; i++) {
    game = act(game, more);
    offers.push(offer(game, 0));
  }
  assert.deepEqual(offers, [10, 8, 6, 4, 3, 2]);
  assert.equal(act(game, more), game);
});

test('a wrong guess costs only that team 2 points on this song, and never goes below 1', () => {
  let game = act(newGame(), more, wrong(1));
  assert.deepEqual([0, 1, 2].map((team) => offer(game, team)), [8, 6, 8]);
  game = act(game, wrong(1), wrong(1), wrong(1), wrong(1));
  assert.equal(offer(game, 1), 1);
  assert.deepEqual(scores(game), [0, 0, 0]);
});

test('a correct guess reveals the song and awards what was on offer', () => {
  const game = act(newGame(), more, wrong(2), correct(2));
  assert.equal(game.phase, 'revealed');
  assert.deepEqual(scores(game), [0, 0, 6]);
});

test('wrong guesses never lower a score already won, and reset for the next song', () => {
  const game = act(newGame(), correct(0), next, wrong(0), wrong(0));
  assert.deepEqual(scores(game), [10, 0, 0]);
  assert.equal(offer(act(game, giveUp, next), 0), 10);
});

test('giving up reveals the song and awards nobody', () => {
  const game = act(newGame(), giveUp);
  assert.equal(game.phase, 'revealed');
  assert.deepEqual(scores(game), [0, 0, 0]);
});

test('moves that do not fit the phase change nothing', () => {
  const playing = newGame();
  assert.equal(act(playing, next), playing);
  const revealed = act(playing, correct(0));
  for (const action of [correct(1), wrong(1), more, giveUp, swap]) {
    assert.equal(act(revealed, action), revealed);
  }
});

test('swapping replaces only the current song, from the same era, and never repeats a song', () => {
  let game = act(newGame(), correct(0), next, more, wrong(1));
  const before = songIds(game);
  const { era } = currentSlot(game);
  const seen = new Set(before);
  const spares = 24 - before.filter((id) => eraOf(id) === era).length;

  for (let i = 0; i < spares; i++) {
    game = act(game, swap);
    const { id } = currentSlot(game);
    assert.equal(eraOf(id), era);
    assert.ok(!seen.has(id), 'a swapped-in song had been used before');
    seen.add(id);
  }

  assert.deepEqual(songIds(game).toSpliced(1, 1), before.toSpliced(1, 1));
  assert.equal(offer(game, 1), 10);
  assert.deepEqual(scores(game), [10, 0, 0]);
  assert.equal(act(game, swap), game, 'an empty era leaves the game as it was');
});

test('undo takes back one move, and only one', () => {
  const start = newGame();
  const afterWrong = act(start, wrong(0));
  assert.equal(offer(act(afterWrong, undo), 0), 10);

  const wrongTeam = act(afterWrong, correct(1));
  const back = act(wrongTeam, undo);
  assert.equal(back.phase, 'playing');
  assert.equal(offer(back, 0), 8);
  assert.deepEqual(scores(back), [0, 0, 0]);
  assert.equal(act(back, undo), back);
  assert.equal(act(start, undo), start);
});

test('undo returns from the next song, and from the final scores', () => {
  const revealed = act(newGame(), correct(0));
  assert.deepEqual(currentSlot(act(revealed, next, undo)), currentSlot(revealed));

  let game = newGame();
  for (let i = 0; i < 10; i++) game = act(game, giveUp, next);
  assert.equal(game.phase, 'finished');
  assert.equal(act(game, undo).phase, 'revealed');
});

test('a full game with a swap plays 10 songs and then finishes', () => {
  let game = act(newGame(), swap);
  const heard = [];
  while (game.phase !== 'finished') {
    heard.push(currentSlot(game).id);
    game = act(game, heard.length % 2 ? correct(0) : giveUp, next);
  }
  assert.equal(heard.length, 10);
  assert.equal(new Set(heard).size, 10);
  assert.deepEqual(scores(game), [50, 0, 0]);
});

test('vetoed songs are never drawn and never swapped in', () => {
  const vetoed = new Set([...idsIn('gold').slice(0, 20), ...idsIn('retro').slice(0, 10)]);
  for (let seed = 1; seed <= 30; seed++) {
    let game = newGame({ vetoed, random: seeded(seed) });
    for (let i = 0; i < 24; i++) {
      assert.ok(songIds(game).every((id) => !vetoed.has(id)));
      game = act(game, swap);
    }
  }
});

test('songs from earlier games are avoided while an era has enough new ones', () => {
  const played = new Set([...idsIn('gold').slice(0, 19), ...idsIn('retro').slice(4, 20)]);
  for (let seed = 1; seed <= 30; seed++) {
    const { game, played: kept } = draw({ length: 15, played, random: seeded(seed) });
    assert.ok(songIds(game).every((id) => !played.has(id)));
    assert.deepEqual(new Set(kept), played);
  }
});

test('an era that runs out uses its last new songs, then starts over', () => {
  const played = new Set([...idsIn('gold').slice(0, 22), ...idsIn('retro').slice(0, 5)]);
  const { game, played: kept } = draw({ length: 15, played });
  const [lastA, lastB] = idsIn('gold').slice(22);
  assert.ok(songIds(game).includes(lastA) && songIds(game).includes(lastB));
  assert.deepEqual(countEras(game), [5, 5, 5]);
  assert.deepEqual(new Set(kept), new Set(idsIn('retro').slice(0, 5)));
});

test('too few songs is reported by era, or in total when only the leftover is missing', () => {
  const vetoAllBut = (keep) => new Set(ERAS.flatMap((era) => idsIn(era).slice(keep[era] ?? 24)));
  const problems = (length, keep) => poolProblems({ songs, length, vetoed: vetoAllBut(keep) });

  assert.deepEqual(problems(10, {}), []);
  assert.deepEqual(problems(15, { retro: 4 }), [{ kind: 'era', era: 'retro', have: 4, need: 5 }]);
  assert.deepEqual(problems(10, { gold: 3, retro: 3, modern: 3 }), [
    { kind: 'total', have: 9, need: 10 },
  ]);
  assert.deepEqual(problems(10, { gold: 3, retro: 3, modern: 4 }), []);
  assert.deepEqual(
    countEras(newGame({ vetoed: vetoAllBut({ gold: 3, retro: 3, modern: 4 }) })),
    [3, 3, 4],
  );
  assert.throws(() => newGame({ vetoed: vetoAllBut({ gold: 2 }) }), RangeError);
});

test('a saved game carries on where it stopped', () => {
  const game = act(newGame(), more, wrong(1), correct(1), next, more);
  const restored = restoreGame(JSON.parse(JSON.stringify(game)), songs);
  assert.deepEqual(restored, game);
  assert.deepEqual(scores(act(restored, correct(1))), [0, 14, 0]);
});

test('a saved game is dropped when it is unusable, and never offers a song that has left the list', () => {
  const game = newGame();
  const { era, id } = currentSlot(game);
  const spare = game.bench[era][0];
  assert.equal(restoreGame(null, songs), null);
  assert.equal(restoreGame({ phase: 'playing' }, songs), null);
  assert.equal(restoreGame(game, songs.filter((song) => song.id !== id)), null);

  const restored = restoreGame(game, songs.filter((song) => song.id !== spare));
  assert.notEqual(currentSlot(act(restored, swap)).id, spare);
});
