import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeAnswers, encodeAnswers } from './answers.js';

const songs = Array.from({ length: 216 }, (_, i) => ({ id: 1000000000 + i * 7919, title: `Song ${i}` }));
const slotsFor = (places) => places.map((place) => ({ id: songs[place].id }));
const eightRounds = Array.from({ length: 72 }, (_, i) => (i * 37 + 215) % 216);
const titles = (rounds) => rounds.map((round) => round.map((song) => song.title));

test('the longest game comes back in playing order, nine songs to a round, at the round being played', () => {
  const code = encodeAnswers({ songs, slots: slotsFor(eightRounds), round: 4 });
  const { rounds, round } = decodeAnswers(code, songs);
  assert.equal(round, 4);
  assert.deepEqual(rounds.map((nine) => nine.length), Array(8).fill(9));
  assert.deepEqual(titles(rounds).flat(), eightRounds.map((place) => `Song ${place}`));
});

test('the code is short and uses only characters a QR code packs tightly', () => {
  const code = encodeAnswers({ songs, slots: slotsFor(eightRounds), round: 7 });
  assert.match(code, /^[0-9A-Z]{152}$/);
});

test('swapping a song changes only that answer', () => {
  const places = [0, 1, 2, 3, 4, 5, 6, 7, 215];
  const swapped = places.with(4, 100);
  const code = encodeAnswers({ songs, slots: slotsFor(swapped), round: 0 });
  assert.deepEqual(titles(decodeAnswers(code, songs).rounds), [swapped.map((place) => `Song ${place}`)]);
});

test('a phone with a different song list is told so, and never shown wrong answers', () => {
  const code = encodeAnswers({ songs, slots: slotsFor(eightRounds), round: 0 });
  const moved = [songs[1], songs[0], ...songs.slice(2)];
  const replaced = songs.with(50, { id: 5, title: 'New' });
  for (const other of [moved, replaced, songs.slice(1), songs.slice(0, 72), [...songs, { id: 5 }]]) {
    assert.deepEqual(decodeAnswers(code, other), { problem: 'outdated' });
  }
  const retitled = songs.map((song) => ({ ...song, title: `${song.title}!` }));
  assert.equal(decodeAnswers(code, retitled).problem, undefined);
});

test('a missing or damaged code is reported, without throwing', () => {
  const code = encodeAnswers({ songs, slots: slotsFor(eightRounds), round: 0 });
  const oneRound = code.slice(0, 26);
  for (const bad of ['', '#', 'hello', code.slice(0, 7), code.slice(0, -1), `${code}A`, code.toLowerCase(), `${code}%`]) {
    assert.deepEqual(decodeAnswers(bad, songs), { problem: 'unreadable' }, bad);
  }
  assert.equal(decodeAnswers(oneRound, songs).rounds.length, 1);
  assert.deepEqual(decodeAnswers(`${oneRound.slice(0, -2)}ZZ`, songs), { problem: 'unreadable' });
  assert.deepEqual(decodeAnswers(`${oneRound.slice(0, 7)}1${oneRound.slice(8)}`, songs), { problem: 'unreadable' });
});
