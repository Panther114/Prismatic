import {Music2} from "lucide-react";
import {memo} from "react";
import {formatTime} from "../lib/format";
import {useCurrentTime} from "../lib/timeStore";
import {useTrackActions} from "../lib/trackActions";
import type {Track} from "../types";
import {CoverImage} from "./CoverImage";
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
};

export const NowPlayingView = memo(function NowPlayingView({track, playing, analyser, quality}: Props) {
  const actions = useTrackActions();
  return (
    <div className="stage">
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
    </div>
  );
});
