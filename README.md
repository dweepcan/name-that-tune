# Name that tune

A Bollywood name-that-tune game for a Christmas party. One laptop on a TV, a host who clicks, and two to four teams who shout.

Play it at https://dweepcan.github.io/name-that-tune/

## How to play

1. Pick 1, 2, 4, 6 or 8 rounds. A round is 9 songs: three easy, three medium, then three hard.
2. The host scans the code on the screen with a phone. The phone shows the answers, so everyone else looks away.
3. The host presses play. The room hears half a second.
4. A team shouts a guess. The host presses Correct or Wrong on that team's card.
5. If nobody knows it, the host plays 1, 3, 6, 12, then 24 seconds. If nobody knows it after 24, the host shows the answer and nobody scores.

An easy song wins 10, 8, 6, 4, 2 or 1 points, depending on how much was played. Medium songs are worth double and hard songs triple, so a hard song named after half a second wins 30.

Each wrong guess lowers what that team can win on that song. It costs 2 points on an easy song, 4 on a medium one and 6 on a hard one. However many wrong guesses a team makes, it can still win 1 point on an easy song, 2 on a medium one and 3 on a hard one.

If a clip does not load, the host can swap the song for another of the same era and level. The answers on the phone are then out of date, so the code opens again.

End game shows the final scores at any point. Undo takes back one click, including that one.

The game also runs on a phone or tablet, upright or sideways. `phone.css` holds that layout, and the browser applies it only to small screens.

Space plays or replays. The right arrow plays more, or moves to the next song.

## Songs

Most clips sing the song's name within the 12 second step, and some need the 24 second step. The name is never sung in 24 of the clips, all of them big favourites such as Chaiyya Chaiyya and Kajra Re. Where the recording allows it, a clip opens with music only and the singing starts near the end of the 3 second step.

`songs.js` holds 240 songs from three eras: 1950s to 1970s, 1980s and 1990s, and 2000s to now. Each era has 24 medium songs, 24 hard ones and at least 24 easy ones. Each group of three songs in a round has one from each era. Songs from earlier games are left out until an era and level runs out of new ones.

The song list, linked from the first screen, lets the host switch songs off, move where a clip starts, and check that every clip plays. Those choices are saved in that browser only.

Audio is streamed from Apple's 30 second iTunes previews. No audio is stored here. The game loads this round and the next one ahead of time, so a short wifi drop does no harm.

## Run and check

```
python3 -m http.server 8000      # then open http://localhost:8000
node --test                      # game rules and the answer code
node tools/check-songs.mjs       # every song against Apple's catalogue
```

A phone cannot open a localhost address, so the answer code only works from the published site.

`vendor/qrcode-generator.js` is version 2.0.4 of [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase, under the MIT licence.
