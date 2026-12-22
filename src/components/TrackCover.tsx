import type {Track} from "../types";
import {useTrackActions} from "../lib/trackActions";
import {CoverImage} from "./CoverImage";

export function TrackCover({track}: {track: Track}) {
  const actions = useTrackActions();
  return (
    <span
      className="track-cover"
      aria-hidden="true"
      onContextMenu={actions?.canEditCovers && !track.external ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.openCoverMenu(track, event);
      } : undefined}
    >
      <CoverImage src={track.coverUrl} seed={track.id} loading="lazy" />
    </span>
  );
}
