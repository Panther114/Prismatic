import {ArrowDown, ArrowUp, GripVertical, ListMusic, Play, Trash2, X} from "lucide-react";
import {memo, useState} from "react";
import {plural} from "../lib/errors";
import {currentId, getUpcomingQueue, type QueueState, type UpcomingQueueItem} from "../lib/playbackQueue";
import type {Track} from "../types";
import {CoverImage} from "./CoverImage";

/** Longer lists stay playable; only the drawer stops listing them. */
const MAX_ROWS = 300;

type Props = {
  queue: QueueState;
  tracksById: Map<string, Track>;
  onClose: () => void;
  /** All of these take a position in `queue.order`. */
  onPlay: (index: number) => void;
  onRemove: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onClearUpcoming: () => void;
};

export const QueueDrawer = memo(function QueueDrawer({queue, tracksById, onClose, onPlay, onRemove, onMove, onClearUpcoming}: Props) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const current = currentId(queue);
  const upcoming = getUpcomingQueue(queue);
  const rows: UpcomingQueueItem[] = [
    ...(current ? [{id: current, index: queue.index, cycle: 0 as const, queued: false}] : []),
    ...upcoming,
  ];
  const heading = (item: UpcomingQueueItem, previous?: UpcomingQueueItem) => {
    if (!previous) return current ? "Now playing" : null;
    if (item.cycle > previous.cycle) return "Repeats from the start";
    if (item.queued && !previous.queued) return "Added to the queue";
    if (!item.queued && (previous.queued || previous.index === queue.index)) return `Next from ${queue.sourceLabel}`;
    return null;
  };

  return (
    <aside className="queue-drawer" aria-label="Play queue">
      <header>
        <div><span className="eyebrow">Playing from</span><h2>{queue.sourceLabel}</h2></div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close queue"><X size={18} /></button>
      </header>
      <div className="queue-summary"><ListMusic size={15} />{plural(upcoming.length, "song")} up next</div>
      <div className="queue-items custom-scroll">
        {rows.slice(0, MAX_ROWS).map((item, row) => {
          const {id, index, cycle} = item;
          const track = tracksById.get(id);
          if (!track) return null;
          const isCurrent = row === 0 && Boolean(current);
          const movable = cycle === 0;
          const title = heading(item, rows[row - 1]);
          return (
            <div key={`${cycle}-${index}-${id}`}>
              {title ? <h3 className="queue-heading">{title}</h3> : null}
              <article
                className={`queue-item ${isCurrent ? "current" : ""} ${dragIndex === index && movable ? "dragging" : ""} ${overIndex === index && dragIndex !== null && dragIndex !== index && movable ? "drop-target" : ""}`}
                draggable={movable}
                onDragStart={(event) => {
                  setDragIndex(index);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", id);
                }}
                onDragOver={(event) => {
                  if (dragIndex === null || !movable) return;
                  event.preventDefault();
                  setOverIndex(index);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragIndex !== null && movable) onMove(dragIndex, index);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
              >
                {movable ? <GripVertical size={13} className="queue-grip" aria-hidden="true" /> : null}
                <button type="button" className="queue-play" onClick={() => onPlay(index)}>
                  {isCurrent ? <Play size={13} fill="currentColor" /> : <span>{row}</span>}
                  <CoverImage src={track.coverUrl} seed={track.id} loading="lazy" />
                  <span><strong>{track.title}</strong><small>{track.artist}</small></span>
                </button>
                {movable ? (
                  <div className="queue-item-actions">
                    <button type="button" disabled={index === 0} onClick={() => onMove(index, index - 1)} aria-label={`Move ${track.title} up`}><ArrowUp size={14} /></button>
                    <button type="button" disabled={index === queue.order.length - 1} onClick={() => onMove(index, index + 1)} aria-label={`Move ${track.title} down`}><ArrowDown size={14} /></button>
                    <button type="button" onClick={() => onRemove(index)} aria-label={`Remove ${track.title} from queue`}><X size={14} /></button>
                  </div>
                ) : null}
              </article>
            </div>
          );
        })}
        {rows.length > MAX_ROWS ? <p className="empty-library">{plural(rows.length - MAX_ROWS, "more song")}</p> : null}
        {!rows.length ? <p className="empty-library">The queue is empty.</p> : null}
      </div>
      <button type="button" className="queue-clear" disabled={!upcoming.length} onClick={onClearUpcoming}><Trash2 size={14} />Clear upcoming songs</button>
    </aside>
  );
});
