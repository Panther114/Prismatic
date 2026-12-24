# Prismatic 2.5 architecture

## Runtime boundary

React calls the typed `PlatformBackend` in `src/api.ts`. The browser backend retains the existing HTTP API and IndexedDB storage. The desktop backend invokes Tauri commands and converts only paths returned by the trusted Rust library scanner into scoped asset URLs.

The TypeScript server remains part of the web/Railway product. It is not bundled into the Windows installer.

## Desktop data

The Rust backend uses `%USERPROFILE%\Music\Prismatic` and preserves:

- `.prismatic/settings.json`
- `.prismatic/library.json`
- `.prismatic/playlists.json`
- `.prismatic/player.json`
- cached cover files
- `.prismatic/lyrics/{id}.json`
- `.prismatic/details.json`
- A persistent metadata and fingerprint index in `.prismatic/index.json` retains identifiers across file moves. Initial identifiers are derived as `sha1(sourceId:normalizedRelativePath).slice(0, 14)`

The default library source ID remains `music`; watched-folder IDs retain the previous SHA-1 path derivation.

## Playback lifecycle

The single `<audio>` element is owned by the root application and never unmounts during navigation. `visibilitychange` pauses only animation, canvas rendering, polling, and high-frequency time updates. Foregrounding resynchronizes UI state from `audio.currentTime`.

The playback hook owns the queue, the media session and the audio graph. A Web Audio media source feeds a processed path and a level-matched comparison path. The processed path applies headphone correction, tone controls, optional crossfeed and volume-dependent shelves. A stereo AudioWorklet uses a 5 ms look-ahead and fourfold peak interpolation. Holding C switches to the comparison path. The Now Playing spectrum uses a 4,096-point FFT.

Studio decodes the original source, resamples to 48 kHz stereo and encodes Opus and video through WebCodecs. Desktop exports are written in chunks to the output directory.

## Measured quality and loudness

`src-tauri/src/analysis.rs` decodes each track with Symphonia on a background thread and caches the result in `.prismatic/analysis.json`, keyed by track id, file size and modification time. The quality score is a deterministic function of the encoder low-pass frequency found in the averaged spectrum (12 points per kHz above 13 kHz, 100 when no low-pass exists). The score estimates bandwidth and cannot establish the original bitrate. Loudness follows ITU-R BS.1770-4. The player uses the median of at least five measured tracks, bounded between −16 and −8 LUFS, with −10 LUFS as the fallback. Boosts are capped at 12 dB and further constrained by the measured peak. The EQ gain estimate uses 30 spectral bands.

## Lyrics

`src-tauri/src/lyrics.rs` reads an LRC file beside the song and the lyrics field of its tag, sends searches to LRCLIB and NetEase Cloud Music, and stores one JSON record per song. Parsing (LRC, NetEase word timing, LRCLIB documents) and matching are pure functions in `src/lib/lyrics.ts`. A candidate is scored on title, artist, length and version markers such as “live” or “remix”; results below 0.8 are not used automatically. A recording of the same song with a different length supplies text without timing.

The order of precedence is: a choice made by the listener, timed text stored with the song, a stored or new online result, plain text stored with the song. Songs without a result are looked up again after 14 days, or after one hour when a service did not answer. The Now Playing page follows the audible position, which is the element time minus the output latency reported for the playback device. The browser version uses LRCLIB only.

## Song details

Songs without an artist, album or cover, and songs with a title from a file name or video site, are completed in the background. `src/lib/songNames.ts` splits the name into possible titles and artists, which serve only as search terms. `src/lib/songDetails.ts` compares the results of the Apple iTunes Search API and NetEase Cloud Music by title, artist, length and version markers. A title without an artist requires a length within one second and either agreement of both services or a distinctive title that nobody else uses.

`src-tauri/src/details.rs` stores the result in `.prismatic/details.json`. The order of precedence is: an edit by the listener, the tag of the file, a found value. A corrected title replaces the title in the file only while that title is unchanged. A lookup is repeated after 60 days when details are still missing, after 14 days without a match, and after one hour when a service did not answer. Searches are at least three seconds apart.

## Artwork

Custom covers are stored as `.prismatic/covers/custom/{id}-{hash}.{ext}` and take precedence over embedded art; audio files are never rewritten. Online search (`src-tauri/src/covers.rs`) queries the Apple iTunes Search API and NetEase Cloud Music, downloads only from their artwork CDNs, and returns thumbnails as data URLs because the webview CSP blocks remote images. Cropping happens in a canvas in the webview; the result is sent back as JPEG.

The audio element uses `preload="metadata"` so the player does not buffer or decode two tracks at once. Media Session handlers map OS/browser actions to the same queue.

## Browser persistence

IndexedDB version 2 separates `track-meta`, `track-audio`, and `track-cover`. Migration copies legacy inline records in one upgrade transaction, verifies the copied count, and only then clears legacy inline data. Startup reads metadata only; selected media and artwork are materialized lazily.

## Security

Tauri's asset protocol starts with the built-in library scope and adds watched folders and individual files opened through the operating system. Symlink traversal is disabled during scanning. User-supplied track IDs resolve through the scanned library rather than being interpreted as paths.
