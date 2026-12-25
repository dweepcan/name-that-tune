# Name that tune

A Bollywood name-that-tune game for a Christmas party. One laptop on a TV, a host who clicks, and two to four teams who shout.

Play it at https://dweepcan.github.io/name-that-tune/

## How to play

1. The host presses play. The room hears 1 second.
2. A team shouts a guess. The host presses Correct or Wrong on that team's card.
3. If nobody knows it, the host plays 2, 4, 8, 15, then 30 seconds.

A correct guess wins 10, 8, 6, 4, 3 or 2 points, depending on how much was played. Each wrong guess takes 2 points off what that team can win on that song, down to a minimum of 1.

Space plays or replays. The right arrow plays more, or moves to the next song. Undo takes back one click.

## Songs

`songs.js` holds 72 songs, 24 from each era: 1950s to 1970s, 1980s and 1990s, and 2000s to now. A 15 or 21 song game draws equally from each era. A 10 song game draws 3 from each era and 1 from a random era.

The song list, linked from the first screen, lets the host switch songs off, move where a clip starts, and check that every clip plays. Those choices are saved in that browser only.

Audio is streamed from Apple's 30 second iTunes previews. No audio is stored here.

## Run and check

```
python3 -m http.server 8000      # then open http://localhost:8000
node --test                      # game rules
node tools/check-songs.mjs       # every song against Apple's catalogue
```
