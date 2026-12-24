# Prismatic 2.5.1

## Automatic song details

- A missing artist, album or cover is completed in the background from Apple Music and NetEase Cloud Music. A result is used only when title, artist and length identify the release.
- Titles taken from file names or video sites, such as “Artist《Title》lyrics video”, are replaced by the title of the release. If no release is found, only the additions of the video site are removed.
- Details stored in the audio file and edited details are kept, and audio files are not changed. A message offers to undo the result. The lookup can be turned off in Settings. Backups include the details.

## Lyrics

- Lyrics are found for songs whose title still contains the artist or additions of a video site.
- Staff credits in two languages and placeholder lines are no longer shown as lyrics.
- Lyrics of newly added songs are fetched in advance instead of at the first playback.

# Prismatic 2.5.0

## Lyrics

- Now Playing shows lyrics that follow the song. Missing lyrics are looked up on LRCLIB and NetEase Cloud Music when a song starts and are stored for offline use.
- Words light up as they are sung where word timing exists. Translation and pronunciation lines can be shown or hidden.
- Selecting a line moves playback to it. Scrolling pauses the automatic movement for five seconds. The timing can be corrected in steps of 0.1 s.
- A search window lists other versions with a preview and opens LRC or text files. LRC files beside a song and lyrics inside the audio file take precedence.
- The L key and a button in the player show or hide lyrics. Automatic lookup can be turned off in Settings. Backups include lyrics.

## Interface

- Labels in the speed and sleep timer menu no longer overflow their buttons.
- Column headings align with the song list, and equalizer values align with their sliders.
- Settings uses the full width in two columns. Page titles, spacing and small window layouts are consistent.
- Chinese, Japanese and Korean text uses one matching font.
- Alt+3, Alt+4 and Alt+5 open Now Playing, Sound and Studio, in the order of the navigation.

## Corrections

- The live spectrum no longer stops permanently after an animation timing error.
- Restoring a removed song from a watched folder keeps its edited details and cover.
- Keyboard shortcuts work after a switch was used.

---

# Prismatic 2.4.0

## Playback and sound processing

- The Sound view includes automatic Windows output detection, headphone correction, AutoEQ import, tone presets, ten equalizer bands and optional crossfeed. The default Balanced profile applies 75% correction on a recognized Sony WH-1000XM5.
- Loudness matching uses the measured library median. A look-ahead limiter controls peaks. Holding C compares the original at a matched level. E toggles the enhancer.
- The volume slider uses a cubic curve. Migration preserves the previous playback gain. Existing songs are measured again in the background.

## Library and playlists

- Artist groups include individual collaborators. Album and artist views support search and sorting. Playback follows the displayed list, and manually queued entries can repeat.
- Imports preserve playback. Files opened through the operating system can play without being copied. A persistent index tracks file moves.
- Song details support album edits, multiple selections and optional file tagging. Removal requires confirmation. Managed Windows files move to the Recycle Bin. On macOS, removed files are kept in a hidden `.prismatic-trash` folder beside the originals.
- Playlist navigation retains the open playlist. Long lists render visible rows and a small margin. Undo restores individual removed entries.

## Visualization and export

- Now Playing includes a live spectrum. The player stays available across views.
- Studio produces stereo WebM exports at 48 kHz. Desktop exports are written to the output directory.

---

# Prismatic 2.3.0

## Measured audio quality, sound enhancement, and artwork editing

- **True quality score** — the Quality column now shows a 0–100 score measured from the decoded audio instead of the bitrate stored in the file. Lossy encoders delete all content above a fixed frequency, and that cut survives re-encoding, so a 128 kbps source saved as "320 kbps" now scores as a 128 kbps source. Scores are colour-graded (Excellent, High, Good, Fair, Low); hovering explains the measured bandwidth and the equivalent MP3 bitrate. Tracks are analysed once in the background (about 0.3 s each) and the result is cached.
- **Volume normalization (on by default)** — each track plays at a similar loudness (−18 LUFS, ITU-R BS.1770 measurement) through one constant gain. There is no compression or limiting; quiet tracks are raised only as far as their peaks allow, so nothing clips. In a test library the loudness spread between tracks fell from 18.4 dB to about 3 dB.
- **Headphone correction** — equalizes headphones toward the Harman reference response using AutoEQ measurements, with presets for ten models including the Sony WH-1000XM5. Off by default; Settings → Headphone correction.
- **Headphone crossfeed** — optional Bauer-style crossfeed that reduces fatigue from hard-panned mixes.
- **Album artwork** — right-click any cover (library rows, playlist rows, the player, Now Playing) to fetch artwork from Apple Music and NetEase, choose an image file, crop the current cover, or restore the original. Every image passes through a square crop step before saving. Custom covers are stored by Prismatic (audio files are not modified) and are included in backups.
- **Rename** — right-click a track in the library or a playlist and choose Rename to change its title and artist.
- **Settings** — audio settings come first; the import area is a compact panel instead of a large drop zone.

## Fixes

- The "resume at the last position" choice is now kept after a restart (preferences were saved with an outdated schema version).

## Upgrade

Install 2.3.0. Library under `Music/Prismatic` is preserved. The library sort "Bitrate" becomes "Quality". The first launch measures every track in the background.

---

# Prismatic 2.2.1

## Cleaner, denser lists

- **Playlist hover fixed** — hovering a playlist no longer stretches the card to the full height of the window or lifts it with a glow.
- **Playlists as a table** — the playlist index is now a compact list (cover, name, track count, length) with Play and Shuffle revealed on hover, replacing the large tiles.
- **Compact playlist page** — a single-row header (cover, name, Play, Shuffle, tools) replaces the full-height banner; track rows are 34 px with separate Title, Artist, Album and Length columns, a flat now-playing marker, and sticky column headers.
- **Denser library** — song rows are 36 px with higher-contrast artist, album and length text, and bitrate values align with their column header.
- **Flat, high-contrast surfaces** — square-cornered controls, solid primary buttons in place of gradients, no tinted backdrops, glows or hover lifts; queue drawer, context menu, dialogs and the playlist editor follow the same dense style.
- Playlist actions in the sidebar appear on hover only.

## Upgrade

Install 2.2.1. Library under `Music/Prismatic` is preserved. No data or settings changes.

---

# Prismatic 2.2.0

## Full-library backup, a calmer player, and a nicer look

- **Full backup and restore** — Settings → Backup & restore writes one zip with every audio file, playlists, title/artist edits and settings. Restoring merges into your library, skips audio you already have (matched by content, not file name), verifies checksums, can be cancelled, and never leaves a half-written archive. Also exports CSV and M3U8 lists.
- **Resume where you stopped** — the last track and position come back after a restart (toggle in Settings).
- **Speed and sleep timer** — 0.5×–2× with pitch preserved; sleep after 15/30/60 minutes (with a gentle fade) or at the end of the track.
- **Keyboard** — N/P next/previous, ↑/↓ volume, S shuffle, R repeat, [ ] speed, Shift+←/→ 30 s, 0–9 jump, Q queue, / search, **?** for the full cheat-sheet. Ctrl+Q no longer hijacks the OS quit shortcut.
- **Open with and drag-and-drop** — double-click audio files (associations registered by the installer), or drop files and folders anywhere in the window. A second launch hands its files to the running window.
- **Library tools** — right-click menu (play next, add to queue, favorite, add to playlist, show in folder, remove), Ctrl/Shift multi-select with a bulk bar, Favorites and Recent filters, drag-to-reorder queue, toasts with Undo.
- **Playlists, redesigned** — accent-tinted tiles, hero header with Play/Shuffle, now-playing equalizer, drag-to-reorder rows, remove with Undo, sticky search/sort bar.
- **Placeholder artwork** — tracks without artwork get a generated gradient tile instead of a plain icon.

## Performance

- Playback position no longer re-renders the app 4 times a second; only the seek bar, clock and visualizer read it.
- The library watcher poll pauses while the window is hidden; media-session position updates only on state changes.
- Config files are written atomically (temp file + rename).

## Upgrade

Install 2.2.0. Library under `Music/Prismatic` is preserved. Saved preferences migrate automatically.

---

# Prismatic 2.1.15

## Now Playing, renewed

- **Audio-reactive stage** — the visible Now Playing view samples a small analyser and renders its low-resolution background at 12 fps while music plays. Paused playback holds a single frame, and the canvas stays idle outside that view.
- **Full-face record** — album art fills the spinning disc, with engraved grooves, a glassy highlight, and a larger center spindle hole.
- **Playlist controls** — search playlist tracks by title, artist, or album; sort by playlist order, title, artist, album, or duration in either direction.
- **Full-bleed missing art** — replaced the undersized note with a custom Prismatic cover tile across track and collection artwork.

## Upgrade

Install 2.1.15. Library under `Music/Prismatic` is preserved.

---

# Prismatic 2.1.14

## Library controls and queue fidelity

- **Compact sortable library table** — reclaim vertical space with column headers for song name, author, album, quality, and length. Click a header again to reverse its order; quality sorting handles both bits/s and kbps metadata.
- **Low-quality warning** — known bitrates below 320 kbps are highlighted in orange.
- **Reliable playlist menus** — Add to Playlist opens in a viewport-layered menu that flips above bottom rows and stays above the player.
- **Live upcoming queue** — the queue follows playlist edits, rename/reorder changes, repeat-all cycles, and repeat-one self-loops without showing stale past items. Manual queue edits remain stable across refreshes.
- **Safety and performance hardening** — guarded media paths against symlink escapes, made duplicate cleanup content-aware, serialized browser-library writes around deletes/clears, invalidated native waveform caches when files change, and avoided repeated empty-library scans.

## Upgrade

Install 2.1.14. Library under `Music/Prismatic` is preserved.

---

# Prismatic 2.1.13

## Quiet listening

Much lighter on CPU and RAM while music plays.

- **Frozen Now Playing backdrop during playback** — the visualizer draws a single static frame when a track starts and only animates while paused; Studio exports keep the full animation
- **No WebAudio graph while listening** — the analyser/recording graph is only built when Studio export needs it, so the WebRTC audio thread stays off during normal playback
- **Calmer UI clock** — time sync rides the native ~4 Hz event instead of re-rendering the whole app 60×/s
- Waveform memory cache capped (LRU) so long listening sessions stop accumulating

CPU while playing drops from ~8% to ~1%; RAM no longer grows with the waveform cache.

## Upgrade

Install 2.1.13. Library under `Music/Prismatic` is preserved.

---

# Prismatic 2.1.12

## Playlists, redesigned

The Playlists page is now a browsable collection instead of a dense list.

- **Tile grid** — each playlist is a big mosaic-artwork card (albums-style) with Play and Shuffle buttons that appear on the cover
- **Open a playlist** — click a card to see the songs inside; click any song to start playing it. **View all playlists** takes you back
- **Sidebar quick play** — every playlist in the left sidebar now has its own Play and Shuffle buttons
- Zip export, video export, edit, and delete moved into the playlist's song view

## Upgrade

Install 2.1.12. Library under `Music/Prismatic` is preserved.

---

# Prismatic 2.1.11

## Playlist zip transfer (replaces cloud share)

**No server required** for playlist transfer — no Railway, no share codes.

- **Archive (zip) icon** on a playlist → packs its audio into `{playlist name}.zip` (save dialog)
- **Import zip** → pick a zip; audio is added to your library and a playlist is forged from the **zip file name**

## Removed

- 4-digit cloud share / redeem code
- Share host uploads and related UI

## Upgrade

Install 2.1.11. Library under `Music/Prismatic` is preserved.
