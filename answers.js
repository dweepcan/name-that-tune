import { ROUND_SONGS } from './game.js';

/*
 * The answers for a game, short enough for a QR code. The code is a fingerprint of the song list,
 * the round now being played, then each song in playing order as its place in the song list.
 * Upper case letters and digits only, as a QR code packs those tighter.
 */
const PRINT_LENGTH = 7;
const PLACE_LENGTH = 2;
const FORMAT = new RegExp(
  `^([0-9A-Z]{${PRINT_LENGTH}})([0-9A-Z])((?:[0-9A-Z]{${PLACE_LENGTH * ROUND_SONGS}})+)$`,
);

const toBase36 = (number, length) => number.toString(36).toUpperCase().padStart(length, '0');
const fromBase36 = (text) => parseInt(text, 36);

/** A 32-bit FNV-1a hash of the song ids in order, as moving a song changes what a place means. */
function fingerprint(songs) {
  let hash = 0x811c9dc5;
  for (const char of songs.map((song) => song.id).join()) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return toBase36(hash >>> 0, PRINT_LENGTH);
}

export function encodeAnswers({ songs, slots, round }) {
  const places = new Map(songs.map((song, place) => [song.id, place]));
  const played = slots.map(({ id }) => toBase36(places.get(id), PLACE_LENGTH));
  return [fingerprint(songs), toBase36(round, 1), ...played].join('');
}

/**
 * Returns the songs of each round, or why the code cannot be used: it is not one, or it was made
 * from another version of the song list.
 * @returns {{ rounds: object[][], round: number } | { problem: 'unreadable' | 'outdated' }}
 */
export function decodeAnswers(code, songs) {
  const [, print, roundText, places] = FORMAT.exec(code) ?? [];
  if (!print) return { problem: 'unreadable' };
  if (print !== fingerprint(songs)) return { problem: 'outdated' };

  const played = places.match(/../g).map((place) => songs[fromBase36(place)]);
  const rounds = Array.from({ length: played.length / ROUND_SONGS }, (_, i) =>
    played.slice(i * ROUND_SONGS, (i + 1) * ROUND_SONGS),
  );
  const round = fromBase36(roundText);
  if (played.includes(undefined) || round >= rounds.length) return { problem: 'unreadable' };
  return { rounds, round };
}
