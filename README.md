# Prismatic

Prismatic is a desktop music player for Windows and macOS with a local library, headphone correction, playlist transfer and video export.

<p align="center">
  <img src="docs/screenshots/library.jpg" alt="Prismatic library" width="900" />
</p>

## Highlights

- **Fast library** — songs, albums, artists, search, sort, favorites, recent, virtualized rows, right-click menu and multi-select
- **Audio analysis** — estimated bandwidth score, integrated loudness, peak level and spectral distribution
- **Sound enhancement** — library-relative loudness matching, automatic headphone selection on Windows, AutoEQ import, ten-band EQ, optional crossfeed and a look-ahead limiter. Holding `C` compares the original at a matched level. The `E` key toggles processing.
- **Automatic song details** — missing artists, albums and covers are completed and untidy titles corrected from Apple Music and NetEase Cloud Music, without changing audio files
- **Synchronized lyrics** — automatic lookup on LRCLIB and NetEase Cloud Music, word-by-word highlighting where available, translation and pronunciation lines, seeking by line, timing correction, LRC import and offline storage
- **Library editing** — individual or batch title, artist and album edits, optional file tagging, artwork search and cropping
- **Backup and restore** — a ZIP archive of audio files, playlists, metadata edits, lyrics and settings
- **Persistent player** — continues during navigation and while the window is minimized; resumes the last track and position after a restart
- **Queue you control** — shuffle, repeat, drag to reorder, play next
- **Speed & sleep timer** — 0.5×–2× with pitch preserved; fade out after 15/30/60 minutes or at the end of the track
- **Keyboard first** — press `?` for every shortcut
- **Open with & drag-and-drop** — double-click audio files, or drop files and folders anywhere in the window
- **Now Playing** — audio-reactive visuals without a heavy desktop runtime
- **Offline Studio** — export visuals on-device
- **Playlists** — compact table index, one-row header with Play/Shuffle, dense track rows with now-playing marker, drag-to-reorder, remove with Undo
- **Playlist zip** — export a set as a zip of audio files; import a zip to create a playlist
- **Desktop shell** — Tauri 2 on Windows/macOS (~2.5 MiB installer on Windows)
- **Auto-update** — signed updates from GitHub Releases (2.1.2+)

<p align="center">
  <img src="docs/screenshots/now-playing.jpg" alt="Prismatic Now Playing" width="900" />
</p>

## Download

Latest builds: **[GitHub Releases](https://github.com/Panther114/Prismatic/releases)**

| Platform | Package |
|---|---|
| Windows 10/11 x64 | `Prismatic_*_x64-setup.exe` |
| macOS 11+ (Apple Silicon) | `Prismatic_*_aarch64.dmg` |

Installers are **Authenticode-unsigned** for now — Windows may show SmartScreen. Prefer the `.sha256` checksums on the release.

**Auto-update (desktop 2.1.2+):** Settings → Software updates (or a quiet startup check). Builds older than 2.1.2 must install 2.1.2 once manually.

Your library lives at `Music/Prismatic` (plus a `.prismatic` state folder). Uninstalling the app does not wipe your music.

## Screenshots

| Library | Playlists |
|:---:|:---:|
| ![Library](docs/screenshots/library.jpg) | ![Playlists](docs/screenshots/playlists.jpg) |

| Playlist | Now Playing |
|:---:|:---:|
| ![Playlist](docs/screenshots/playlist-detail.jpg) | ![Now Playing](docs/screenshots/now-playing.jpg) |

| Settings: backup & restore | Studio |
|:---:|:---:|
| ![Settings](docs/screenshots/settings.jpg) | ![Studio](docs/screenshots/studio.jpg) |

## Develop

```bash
pnpm install
pnpm dev          # http://localhost:4100
pnpm test
pnpm tauri:dev    # desktop shell
pnpm dist:win     # Windows NSIS + verify
```

Tag `v*` to run the [release workflow](.github/workflows/release.yml) (Windows + macOS + GitHub Release).

More detail: [ARCHITECTURE.md](ARCHITECTURE.md) · [RELEASE_NOTES.md](RELEASE_NOTES.md)

## License

Private project.
