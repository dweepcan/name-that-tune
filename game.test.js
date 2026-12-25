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
const LEVELS = ['easy', 'medium', 'hard'];
const PAIRS = LEVELS.flatMap((level) => ERAS.map((era) => ({ era, level })));
const songs = PAIRS.flatMap(({ era, level }, p) =>
  Array.from({ length: 24 }, (_, i) => ({ id: p * 100 + i + 1, era, level })),
);
const songOf = (id) => songs.find((song) => song.id === id);
const pairOf = (id) => `${songOf(id).level} ${songOf(id).era}`;
const idsIn = (era, level) =>
  songs.filter((song) => song.era === era && song.level === level).map((song) => song.id);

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
    rounds: 2,
    vetoed: new Set(),
    played: new Set(),
    random: seeded(1),
    ...options,
  });
const newGame = (options) => draw(options).game;
const act = (game, ...actions) => actions.reduce(reduce, game);
const songIds = (game) => game.slots.map((slot) => slot.id);
const drawnFrom = (game, era, level) =>
  songIds(game).filter((id) => idsIn(era, level).includes(id));

const more = { type: 'more' };
const giveUp = { type: 'giveUp' };
const next = { type: 'next' };
const swap = { type: 'swap' };
const finish = { type: 'finish' };
const undo = { type: 'undo' };
const wrong = (team) => ({ type: 'wrong', team });
const correct = (team) => ({ type: 'correct', team });

/** Gives up on songs until this one is being played. */
const skipTo = (game, index) =>
  act(game, ...Array.from({ length: index }, () => [giveUp, next]).flat());
const EASY = 0;
const MEDIUM = 3;
const HARD = 6;

test('every round is three easy, three medium, then three hard songs, with one from each era in each three', () => {
  for (const rounds of [1, 2, 4, 6, 8]) {
    for (let seed = 1; seed <= 20; seed++) {
      const ids = songIds(newGame({ rounds, random: seeded(seed) }));
      assert.equal(ids.length, rounds * 9);
      for (let i = 0; i < ids.length; i += 3) {
        const three = ids.slice(i, i + 3).map(songOf);
        assert.deepEqual(three.map((song) => song.level), Array(3).fill(LEVELS[(i / 3) % 3]));
        assert.deepEqual(three.map((song) => song.era).sort(), ['gold', 'modern', 'retro']);
      }
    }
  }
});

test('an 8-round game never repeats a song, and draws 8 from every era and level', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const game = newGame({ rounds: 8, random: seeded(seed) });
    assert.equal(new Set(songIds(game)).size, 72);
    for (const { era, level } of PAIRS) assert.equal(drawnFrom(game, era, level).length, 8);
  }
});

test('any era can open a round', () => {
  const openers = new Set();
  for (let seed = 1; seed <= 50; seed++) {
    openers.add(songOf(songIds(newGame({ random: seeded(seed) }))[0]).era);
  }
  assert.deepEqual([...openers].sort(), ['gold', 'modern', 'retro']);
});

test('points fall with each step, count double for medium and triple for hard, and stop at the last step', () => {
  for (const [index, expected] of [
    [EASY, [10, 8, 6, 4, 2, 1]],
    [MEDIUM, [20, 16, 12, 8, 4, 2]],
    [HARD, [30, 24, 18, 12, 6, 3]],
    [9 + EASY, [10, 8, 6, 4, 2, 1]],
    [9 + HARD, [30, 24, 18, 12, 6, 3]],
  ]) {
    let game = skipTo(newGame(), index);
    const offers = [offer(game, 0)];
    for (let i = 0; i < 5; i++) {
      game = act(game, more);
      offers.push(offer(game, 0));
    }
    assert.deepEqual(offers, expected);
    assert.equal(act(game, more), game);
  }
});

test('a wrong guess costs only that team, by level, and leaves it something to win', () => {
  for (const [index, afterOne, others, least] of [
    [EASY, 6, 8, 1],
    [MEDIUM, 12, 16, 2],
    [HARD, 18, 24, 3],
  ]) {
    let game = act(skipTo(newGame(), index), more, wrong(1));
    assert.deepEqual([0, 1, 2].map((team) => offer(game, team)), [others, afterOne, others]);
    game = act(game, wrong(1), wrong(1), wrong(1), wrong(1));
    assert.equal(offer(game, 1), least);
    assert.deepEqual(scores(game), [0, 0, 0]);
  }
});

test('a correct guess reveals the song and awards what was on offer', () => {
  const easy = act(newGame(), more, wrong(2), correct(2));
  assert.equal(easy.phase, 'revealed');
  assert.deepEqual(scores(easy), [0, 0, 6]);
  assert.deepEqual(scores(act(skipTo(newGame(), HARD), correct(1))), [0, 30, 0]);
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

test('swapping replaces only the current song, keeps its era and level, and never repeats a song', () => {
  let game = act(skipTo(newGame(), MEDIUM), correct(0), next, more, wrong(1));
  const index = MEDIUM + 1;
  const before = songIds(game);
  const pair = pairOf(currentSlot(game).id);
  const seen = new Set(before);

  for (let i = 0; i < 22; i++) {
    game = act(game, swap);
    const { id } = currentSlot(game);
    assert.equal(pairOf(id), pair);
    assert.ok(!seen.has(id), 'a swapped-in song had been used before');
    seen.add(id);
  }

  assert.deepEqual(songIds(game).toSpliced(index, 1), before.toSpliced(index, 1));
  assert.equal(offer(game, 1), 20);
  assert.deepEqual(scores(game), [20, 0, 0]);
  assert.equal(act(game, swap), game, 'with no spare left the game stays as it was');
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

  const finished = skipTo(newGame(), 18);
  assert.equal(finished.phase, 'finished');
  assert.equal(act(finished, undo).phase, 'revealed');
});

test('a full 2-round game with a swap plays 18 songs and then finishes', () => {
  let game = act(newGame(), swap);
  const heard = [];
  while (game.phase !== 'finished') {
    heard.push(currentSlot(game).id);
    game = act(game, heard.length % 3 ? giveUp : correct(0), next);
  }
  assert.equal(heard.length, 18);
  assert.equal(new Set(heard).size, 18);
  assert.deepEqual(scores(game), [120, 0, 0]);
});

test('finishing early keeps the scores, and undo returns to the same point', () => {
  const playing = act(newGame(), correct(0), next, more, wrong(1));
  const early = act(playing, finish);
  assert.equal(early.phase, 'finished');
  assert.deepEqual(scores(early), [10, 0, 0]);
  const back = act(early, undo);
  assert.deepEqual([0, 1].map((team) => offer(back, team)), [8, 6]);
  assert.deepEqual(currentSlot(back), currentSlot(playing));

  const revealed = act(newGame(), correct(2));
  assert.deepEqual(scores(act(revealed, finish)), [0, 0, 10]);
  assert.equal(act(revealed, finish, undo).phase, 'revealed');
});

test('a game cannot be finished before a song has been answered', () => {
  const game = act(newGame(), more, wrong(0));
  assert.equal(act(game, finish), game);
});

test('vetoed songs are never drawn and never swapped in', () => {
  const vetoed = new Set([
    ...idsIn('gold', 'easy').slice(0, 20),
    ...idsIn('retro', 'easy').slice(0, 10),
    ...idsIn('modern', 'hard').slice(2),
  ]);
  for (let seed = 1; seed <= 30; seed++) {
    let game = newGame({ vetoed, random: seeded(seed) });
    for (let i = 0; i < 24; i++) {
      assert.ok(songIds(game).every((id) => !vetoed.has(id)));
      game = act(game, swap);
    }
  }
});

test('songs from earlier games are avoided while their era and level has enough new ones', () => {
  const played = new Set([
    ...idsIn('gold', 'easy').slice(0, 20),
    ...idsIn('gold', 'hard').slice(4),
    ...idsIn('retro', 'medium').slice(3, 20),
  ]);
  for (let seed = 1; seed <= 30; seed++) {
    const { game, played: kept } = draw({ rounds: 4, played, random: seeded(seed) });
    assert.ok(songIds(game).every((id) => !played.has(id)));
    assert.deepEqual(new Set(kept), played);
  }
});

test('an era and level that runs out uses its last new songs first, then starts over alone', () => {
  const heardEasy = idsIn('gold', 'easy').slice(0, 22);
  const others = [...idsIn('gold', 'hard').slice(0, 5), ...idsIn('retro', 'easy').slice(0, 5)];
  const { game, played: kept } = draw({ rounds: 4, played: new Set([...heardEasy, ...others]) });
  const goldEasy = drawnFrom(game, 'gold', 'easy');
  assert.equal(new Set(goldEasy).size, 4);
  assert.deepEqual(goldEasy.slice(0, 2).sort(), idsIn('gold', 'easy').slice(22));
  assert.deepEqual(new Set(kept), new Set(others));
});

test('too few songs is reported for each era and level that is short', () => {
  const vetoed = new Set([...idsIn('retro', 'hard').slice(3), ...idsIn('gold', 'easy')]);
  assert.deepEqual(poolProblems({ songs, rounds: 8, vetoed: new Set() }), []);
  assert.deepEqual(poolProblems({ songs, rounds: 4, vetoed }), [
    { era: 'gold', level: 'easy', have: 0, need: 4 },
    { era: 'retro', level: 'hard', have: 3, need: 4 },
  ]);
  assert.throws(() => newGame({ vetoed }), RangeError);

  const exactlyEnough = new Set(idsIn('retro', 'hard').slice(2));
  assert.deepEqual(poolProblems({ songs, rounds: 2, vetoed: exactlyEnough }), []);
  assert.equal(drawnFrom(newGame({ vetoed: exactlyEnough }), 'retro', 'hard').length, 2);
});

test('a saved game carries on where it stopped', () => {
  const game = act(skipTo(newGame(), HARD), more, wrong(1), correct(1), next, more);
  const restored = restoreGame(JSON.parse(JSON.stringify(game)), songs);
  assert.deepEqual(restored, game);
  assert.deepEqual(scores(act(restored, correct(1))), [0, 42, 0]);

  const early = act(game, finish);
  assert.equal(act(restoreGame(JSON.parse(JSON.stringify(early)), songs), undo).phase, 'playing');
});

test('a game saved by the version without levels is dropped', () => {
  const old = {
    phase: 'playing',
    teams: ['Gabbar', 'Basanti'],
    slots: songs.slice(0, 10).map(({ id, era }) => ({ era, id })),
    bench: { gold: [11, 12], retro: [111], modern: [211] },
    results: [{ team: 0, points: 10 }],
    step: 0,
    wrongs: [0, 0],
    previous: null,
  };
  assert.equal(restoreGame(old, songs), null);
  assert.equal(restoreGame({ ...newGame(), bench: old.bench }, songs), null);
  assert.equal(restoreGame({ ...newGame(), previous: old }, songs), null);
});

test('a malformed saved game is dropped without throwing', () => {
  const game = act(newGame(), correct(0), next);
  assert.notEqual(restoreGame(game, songs), null);

  for (const junk of [undefined, null, 0, 7, '', 'playing', true, [], [null], {}, { phase: 'playing' }]) {
    assert.equal(restoreGame(junk, songs), null, JSON.stringify(junk));
  }
  for (const damage of [
    { phase: undefined },
    { phase: 'toString' },
    { phase: 'revealed', results: [] },
    { teams: null },
    { teams: ['Gabbar', 'Basanti'] },
    { teams: [null, null, null] },
    { slots: 'none' },
    { slots: [] },
    { slots: Array(18).fill(null) },
    { slots: game.slots.slice(1) },
    { slots: game.slots.map((slot) => ({ ...slot, level: 'expert' })) },
    { bench: undefined },
    { bench: [null] },
    { bench: [{ id: 1 }] },
    { results: {} },
    { results: [null] },
    { results: [{ team: 3, points: 10 }] },
    { results: [{ team: 0, points: '10' }] },
    { results: Array(18).fill({ team: 0, points: 10 }) },
    { step: 6 },
    { step: 'length' },
    { wrongs: [0, 0] },
    { wrongs: [0, 0, null] },
    { previous: 'undo' },
  ]) {
    const label = JSON.stringify(damage).slice(0, 80);
    assert.equal(restoreGame({ ...game, ...damage }, songs), null, label);
    assert.equal(restoreGame({ ...game, previous: { ...game, ...damage } }, songs), null, label);
  }
});

test('a saved game is dropped when a song in it has left the list, and never offers a spare that has', () => {
  const game = newGame();
  const { id } = currentSlot(game);
  assert.equal(restoreGame(game, songs.filter((song) => song.id !== id)), null);

  const spare = currentSlot(act(game, swap)).id;
  const restored = restoreGame(game, songs.filter((song) => song.id !== spare));
  assert.notEqual(currentSlot(act(restored, swap)).id, spare);
  assert.notEqual(currentSlot(act(restored, swap)).id, id);
});
