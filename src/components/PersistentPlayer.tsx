import {
  AudioLines, Heart, ListMusic, LoaderCircle, Maximize2, MicVocal, Minimize2, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume1,
  Volume2, VolumeX,
} from "lucide-react";
import {memo} from "react";
import {CoverImage} from "./CoverImage";
import {useTrackActions} from "../lib/trackActions";
import type {SleepMode} from "../hooks/useSleepTimer";
import {formatTime} from "../lib/format";
import {useCurrentTime} from "../lib/timeStore";
import type {RepeatMode, Track} from "../types";
import {PlayerOptions} from "./PlayerOptions";
import {RangeSlider} from "./RangeSlider";

type Props = {
  track?: Track;
  playing: boolean;
  /** Playback was requested, but no sound is ready yet. */
  busy: boolean;
  favorite: boolean;
  enhanced: boolean;
  queueOpen: boolean;
  lyricsOpen: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  compact: boolean;
  rate: number;
  sleep: SleepMode;
  onRate: (rate: number) => void;
  onSleep: (mode: SleepMode) => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  /** Position in seconds. */
  onSeek: (seconds: number) => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onOpenNowPlaying: () => void;
  onToggleFavorite: () => void;
  onOpenSound: () => void;
  onToggleQueue: () => void;
  onToggleLyrics: () => void;
  onToggleCompact: () => void;
};

const REPEAT_LABEL: Record<RepeatMode, string> = {off: "Repeat: off", all: "Repeat: all songs", one: "Repeat: this song"};

/** Only this leaf subscribes to the 4 Hz playback clock. */
const PlayerProgress = memo(function PlayerProgress({duration, onSeek}: {duration: number; onSeek: (seconds: number) => void}) {
  const currentTime = useCurrentTime();
  return (
    <div className="player-progress">
      <time>{formatTime(currentTime)}</time>
      <RangeSlider max={Math.max(1, duration)} step={0.1} value={Math.min(duration, currentTime)} onChange={onSeek} ariaLabel="Playback position" valueText={formatTime(currentTime)} />
      <time>{formatTime(duration)}</time>
    </div>
  );
});

export function PersistentPlayer(props: Props) {
  const actions = useTrackActions();
  const track = props.track;
  return (
    <footer className="persistent-player" aria-label="Music player">
      <div className="player-left">
      <button type="button" className="player-track" onClick={props.onOpenNowPlaying} disabled={!track} title="Now playing">
        {track ? (
          <span
            className="player-art"
            onContextMenu={actions?.canEditCovers && !track.external ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              actions.openCoverMenu(track, event);
            } : undefined}
          >
            <CoverImage src={track.coverUrl} seed={track.id} />
          </span>
        ) : <span className="player-art-empty" />}
        <span><strong>{track?.title || "Nothing playing"}</strong><small>{track?.artist || "The play button starts the library"}</small></span>
      </button>
      {track && !track.external ? (
        <button
          type="button"
          className={`player-favorite ${props.favorite ? "on" : ""}`}
          onClick={props.onToggleFavorite}
          aria-pressed={props.favorite}
          aria-label={props.favorite ? "Remove from favorites" : "Add to favorites"}
          title={props.favorite ? "Remove from favorites" : "Add to favorites"}
        >
          <Heart size={16} fill={props.favorite ? "currentColor" : "none"} />
        </button>
      ) : null}
      </div>
      <div className="player-center">
        <div className="player-controls">
          <button type="button" className={props.shuffle ? "active" : ""} onClick={props.onToggleShuffle} aria-pressed={props.shuffle} aria-label="Shuffle" title="Shuffle"><Shuffle size={16} /></button>
          <button type="button" onClick={props.onPrev} aria-label="Previous song" title="Previous"><SkipBack size={18} fill="currentColor" /></button>
          <button type="button" className="player-play" onClick={props.onTogglePlay} aria-label={props.playing ? "Pause" : "Play"}>
            {props.busy ? <LoaderCircle className="spin" size={20} /> : props.playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <button type="button" onClick={props.onNext} aria-label="Next song" title="Next"><SkipForward size={18} fill="currentColor" /></button>
          <button type="button" className={props.repeat !== "off" ? "active" : ""} onClick={props.onCycleRepeat} aria-label={REPEAT_LABEL[props.repeat]} title={REPEAT_LABEL[props.repeat]}>
            {props.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
          </button>
        </div>
        <PlayerProgress duration={track?.duration ?? 0} onSeek={props.onSeek} />
      </div>
      <div className="player-tools">
        <PlayerOptions rate={props.rate} sleep={props.sleep} onRate={props.onRate} onSleep={props.onSleep} />
        <button type="button" className={`player-sound ${props.enhanced ? "active" : ""}`} onClick={props.onOpenSound} aria-label="Sound settings" title={props.enhanced ? "Sound: enhancer on" : "Sound: enhancer off"}><AudioLines size={17} /></button>
        <button type="button" className={`player-lyrics ${props.lyricsOpen ? "active" : ""}`} onClick={props.onToggleLyrics} disabled={!track} aria-pressed={props.lyricsOpen} aria-label="Lyrics" title="Lyrics"><MicVocal size={17} /></button>
        <button type="button" className={props.queueOpen ? "active" : ""} onClick={props.onToggleQueue} aria-expanded={props.queueOpen} aria-label="Queue" title="Queue"><ListMusic size={17} /></button>
        <button type="button" onClick={props.onToggleMute} aria-label={props.muted ? "Unmute" : "Mute"}>
          {props.muted || props.volume === 0 ? <VolumeX size={17} /> : props.volume < 0.5 ? <Volume1 size={17} /> : <Volume2 size={17} />}
        </button>
        <RangeSlider value={props.muted ? 0 : props.volume} onChange={props.onVolume} ariaLabel="Volume" />
        <button type="button" onClick={props.onToggleCompact} aria-label={props.compact ? "Exit mini player" : "Open mini player"}>
          {props.compact ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
        </button>
      </div>
    </footer>
  );
}
