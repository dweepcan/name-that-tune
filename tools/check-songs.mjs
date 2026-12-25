// Checks songs.js against Apple's live catalogue. Run: node tools/check-songs.mjs
import { SONGS } from '../songs.js';
import { ERAS, LEVELS } from '../game.js';

const NOT_ORIGINAL = /remix|lo-?fi|slowed|reverb|jhankar|cover|unplugged|reprise|karaoke|mashup|recreat|trap|with dialogues/i;
const ERA_YEARS = { gold: [1950, 1979], retro: [1980, 1999], modern: [2000, 2099] };
const CLIP_SECONDS = 30;
// The 12 and 24 second steps may back up from a late start, but the shorter ones must fit after it.
const LONGEST_STEP_FROM_START = 6;
const IDS_PER_LOOKUP = 100;

const problems = [];
const ids = SONGS.map((s) => s.id);
if (new Set(ids).size !== ids.length) problems.push('duplicate track ids');
const titles = SONGS.map((s) => s.title);
if (new Set(titles).size !== titles.length) problems.push('duplicate titles');
const counts = Object.fromEntries(
  ERAS.flatMap((era) => LEVELS.map(({ id }) => [`${era} ${id}`, SONGS.filter((s) => s.era === era && s.level === id).length])),
);
const perPair = SONGS.length / Object.keys(counts).length;
if (Object.values(counts).some((n) => n !== perPair)) problems.push(`eras and levels are unequal: ${JSON.stringify(counts)}`);

const tracks = new Map();
for (let i = 0; i < ids.length; i += IDS_PER_LOOKUP) {
  const lookup = await fetch(`https://itunes.apple.com/lookup?id=${ids.slice(i, i + IDS_PER_LOOKUP).join(',')}&country=IN`);
  if (!lookup.ok) throw new Error(`Apple lookup failed: HTTP ${lookup.status}`);
  for (const track of (await lookup.json()).results) tracks.set(track.trackId, track);
}

async function check(song) {
  const issues = [];
  const [from, to] = ERA_YEARS[song.era];
  if (song.year < from || song.year > to) issues.push(`${song.year} is outside ${song.era}`);
  if (song.start < 0 || song.start + LONGEST_STEP_FROM_START > CLIP_SECONDS) issues.push(`start ${song.start}s runs past the clip`);
  const track = tracks.get(song.id);
  if (!track) issues.push('track not in the Apple catalogue');
  else if (NOT_ORIGINAL.test(`${track.trackName} ${track.collectionName.replace(/\[.*\]/, '')}`)) issues.push(`not the original: ${track.trackName}`);
  for (const [name, url, type] of [['clip', song.previewUrl, /^audio\//], ['artwork', song.artworkUrl, /^image\//]]) {
    try {
      const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
      if (!r.ok || !type.test(r.headers.get('content-type') ?? '')) issues.push(`${name}: HTTP ${r.status}`);
    } catch (e) {
      issues.push(`${name}: ${e.message}`);
    }
  }
  return { song, track, issues };
}

const results = [];
for (let i = 0; i < SONGS.length; i += 8) results.push(...(await Promise.all(SONGS.slice(i, i + 8).map(check))));
for (const { song, track, issues } of results) {
  console.log(`${issues.length ? 'FAIL' : 'ok  '} ${song.year} ${song.title} (${song.film}) <- ${track?.trackName} / ${track?.collectionName}${issues.length ? ` :: ${issues.join('; ')}` : ''}`);
}
const failed = results.filter((r) => r.issues.length).length;
problems.forEach((p) => console.log(`FAIL ${p}`));
console.log(`\n${SONGS.length - failed} of ${SONGS.length} songs ok. Per era and level: ${JSON.stringify(counts)}`);
process.exitCode = failed || problems.length ? 1 : 0;
