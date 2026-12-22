import {ArrowRight, Clapperboard, FolderOpen, LoaderCircle, Square} from "lucide-react";
import {memo} from "react";
import {api, isTauri} from "../api";
import type {ExportsApi} from "../hooks/useExports";
import {errorText} from "../lib/errors";
import {visualsFileName} from "../lib/resolutions";
import {toast} from "../lib/toast";
import type {RenderJob, RenderSettings, ResolutionPreset, Track} from "../types";
import {CustomSelect} from "./CustomSelect";

const RESOLUTION_OPTIONS: Array<{value: ResolutionPreset; label: string}> = [
  {value: "720p", label: "1280 × 720 · HD"},
  {value: "1080p", label: "1920 × 1080 · Full HD"},
  {value: "4k", label: "3840 × 2160 · 4K"},
  {value: "square", label: "1080 × 1080 · Square"},
  {value: "portrait", label: "1080 × 1920 · Portrait"},
];
const BITRATES: Array<RenderSettings["audioBitrate"]> = [128, 192, 256, 320];

function JobRow({job, onCancel}: {job: RenderJob; onCancel: () => void}) {
  const running = job.status === "rendering";
  const {path, url} = job.output ?? {};
  return (
    <article className="render-row">
      {running ? <LoaderCircle className="status-spinner" size={15} /> : <span className={`status-dot ${job.status === "complete" ? "ready" : job.status}`} />}
      <div><strong>{job.title}</strong><span title={job.stage}>{job.stage}</span></div>
      <span className="engine-label mono">{job.settings.resolution} · {job.settings.audioBitrate}k</span>
      <div className="progress-rail"><i style={{transform: `scaleX(${job.progress / 100})`}} /></div>
      <span className="mono percent">{job.progress}%</span>
      <div className="render-actions">
        {running ? <button type="button" className="cancel-button" onClick={onCancel}><Square size={12} fill="currentColor" /><span>Cancel</span></button> : null}
        {path && api.reveal ? <button type="button" className="secondary-button compact" onClick={() => void api.reveal?.(path).catch((cause) => toast.error(errorText(cause)))}>Show in folder</button> : null}
        {url ? <a href={url} target="_blank" rel="noreferrer">View</a> : null}
      </div>
    </article>
  );
}

export const StudioView = memo(function StudioView({track, exports, cloudMode}: {track?: Track; exports: ExportsApi; cloudMode: boolean}) {
  const {jobs, running} = exports;
  return (
    <div className="utility-view studio-view">
      <div className="utility-heading row">
        <div>
          <span>Studio</span>
          <h1>Video export</h1>
          <p>Renders the song with its live spectrum as a WebM video in stereo. Whole playlists are exported from the Playlists page.</p>
        </div>
        {!cloudMode ? (
          <button type="button" className="secondary-button" onClick={() => void Promise.resolve(api.openOutput()).catch((cause) => toast.error(errorText(cause)))}>
            <FolderOpen size={16} />Open output folder
          </button>
        ) : null}
      </div>
      <div className="studio-export-card">
        <div className="section-label">Current song</div>
        <strong className="studio-track-name">{track?.title ?? "No song selected"}</strong>
        <p className="save-hint">{track ? `${track.artist} · ${track.format}` : "The song in the player is exported."}</p>
        <div className="studio-settings-grid">
          <label>Resolution
            <CustomSelect ariaLabel="Resolution" value={exports.resolution} onChange={(value) => exports.setResolution(value as ResolutionPreset)} options={RESOLUTION_OPTIONS} />
          </label>
          <label>Audio bitrate
            <CustomSelect
              ariaLabel="Audio bitrate"
              value={String(exports.audioBitrate)}
              onChange={(value) => exports.setAudioBitrate(Number(value) as RenderSettings["audioBitrate"])}
              options={BITRATES.map((value) => ({value: String(value), label: `${value} kbps`}))}
            />
          </label>
        </div>
        {track ? <p className="save-hint mono">{isTauri ? "Output folder: " : "Download: "}{visualsFileName(track.title)}</p> : null}
        <button type="button" className="render-button" onClick={() => track && void exports.start(track.title, [track])} disabled={!track || Boolean(running)}>
          <span>{running ? `${running.stage} · ${running.progress}%` : "Export video"}</span>
          {running ? <LoaderCircle className="spin" size={18} /> : <ArrowRight size={18} />}
        </button>
      </div>
      <div className="section-label studio-history">Exports of this session</div>
      <div className="render-list custom-scroll">
        {jobs.map((job) => <JobRow key={job.id} job={job} onCancel={exports.cancel} />)}
        {!jobs.length ? <div className="empty-renders"><Clapperboard size={30} /><strong>No exports</strong><span>Finished videos are listed here.</span></div> : null}
      </div>
    </div>
  );
});
