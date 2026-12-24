import {Music2} from "lucide-react";
import {memo, useEffect, useState} from "react";
import type {LyricsApi} from "../hooks/useLyrics";
import {formatTime} from "../lib/format";
import {useCurrentTime} from "../lib/timeStore";
import {useTrackActions} from "../lib/trackActions";
import type {LyricsPrefs, Track} from "../types";
import {CoverImage} from "./CoverImage";
import {LyricsPanel} from "./LyricsPanel";
import {VisualizerCanvas} from "./VisualizerCanvas";

function StageProgress({duration}: {duration: number}) {
  const time = useCurrentTime();
  const progress = duration ? Math.min(1, time / duration) : 0;
  return (
    <div className="stage-progress" aria-hidden="true">
      <time>{formatTime(time)}</time>
      <div><i style={{width: `${progress * 100}%`}} /></div>
      <time>-{formatTime(Math.max(0, duration - time))}</time>
    </div>
  );
}

type Props = {
  track?: Track;
  playing: boolean;
  analyser: AnalyserNode | null;
  quality: "high" | "low";
  lyrics: LyricsApi;
  lyricsPrefs: LyricsPrefs;
  onLyricsPrefs: (change: Partial<LyricsPrefs>) => void;
  onChooseLyrics: () => void;
  position: () => number;
  onSeek: (seconds: number) => void;
};

export const NowPlayingView = memo(function NowPlayingView(props: Props) {
  const {track, playing, analyser, quality, lyrics, lyricsPrefs} = props;
  const actions = useTrackActions();
  const hasText = Boolean(lyrics.record?.lyrics?.lines.length);
  // The layout waits for the lookup, so that it does not jump between two songs with lyrics.
  const [wide, setWide] = useState(hasText);
  useEffect(() => {
    if (lyrics.status !== "loading") setWide(hasText);
  }, [lyrics.status, hasText]);
  const layout = !track || !lyricsPrefs.shown ? "" : wide ? "with-lyrics" : "lyrics-quiet";
  return (
    <div className={`stage ${layout}`}>
      <VisualizerCanvas analyser={analyser} playing={playing} quality={quality} />
      {track ? (
        <div className="disc-player" aria-label={`${track.title} by ${track.artist}`}>
          <div className={`vinyl-shell ${playing ? "playing" : ""}`} key={track.id}>
            <div
              className="vinyl-face"
              onContextMenu={actions?.canEditCovers && !track.external ? (event) => {
                event.preventDefault();
                actions.openCoverMenu(track, event);
              } : undefined}
            >
              <CoverImage className="vinyl-art" src={track.coverUrl} seed={track.id} />
              <div className="vinyl-grooves" />
              <div className="vinyl-gloss" />
            </div>
            <i className="spindle" />
          </div>
          <div className="now-playing-copy">
            <span>{playing ? "Now playing" : "Paused"}</span>
            <h1>{track.title}</h1>
            <p>{track.artist}{track.album ? ` · ${track.album}` : ""}</p>
          </div>
          <StageProgress duration={track.duration} />
        </div>
      ) : (
        <div className="stage-empty"><Music2 size={42} /><h1>No song selected</h1></div>
      )}
      {track && lyricsPrefs.shown ? (
        <LyricsPanel
          track={track}
          playing={playing}
          lyrics={lyrics}
          prefs={lyricsPrefs}
          onPrefs={props.onLyricsPrefs}
          position={props.position}
          onSeek={props.onSeek}
          onChoose={props.onChooseLyrics}
        />
      ) : null}
    </div>
  );
});
