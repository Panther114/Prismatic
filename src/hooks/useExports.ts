import {useCallback, useRef, useState} from "react";
import {api} from "../api";
import {exportVideo} from "../lib/clientExport";
import {errorText, plural} from "../lib/errors";
import {buildRenderSettings, visualsFileName} from "../lib/resolutions";
import {toast} from "../lib/toast";
import type {RenderJob, RenderSettings, ResolutionPreset, Track} from "../types";

/** Video exports: one runs at a time, finished ones stay listed until the app closes. */
export function useExports() {
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [resolution, setResolution] = useState<ResolutionPreset>("1080p");
  const [audioBitrate, setAudioBitrate] = useState<RenderSettings["audioBitrate"]>(256);
  const active = useRef<AbortController | null>(null);

  const start = useCallback(async (title: string, tracks: Track[], playlist = false) => {
    if (!tracks.length) {
      toast.info("No songs are available to export.");
      return;
    }
    if (active.current) {
      toast.info("Another export is still running.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const settings = buildRenderSettings(resolution, audioBitrate);
    const id = Date.now().toString(36);
    const patch = (change: Partial<RenderJob>) =>
      setJobs((items) => items.map((item) => (item.id === id ? {...item, ...change} : item)));
    setJobs((items) => [{
      id, title: playlist ? `${title} (${plural(tracks.length, "song")})` : title, settings,
      status: "rendering", stage: "Preparing", progress: 0,
    }, ...items]);
    try {
      const output = await exportVideo({
        tracks: tracks.map(({mediaUrl, title: name}) => ({mediaUrl, title: name})),
        width: settings.width,
        height: settings.height,
        fileName: visualsFileName(title, playlist ? "Playlist" : "Track"),
        audioBitrateKbps: settings.audioBitrate,
        signal: controller.signal,
        onProgress: (progress, stage) => patch({progress, stage}),
      });
      patch({status: "complete", stage: output.path ?? `Downloaded as ${output.fileName}`, progress: 100, output});
      toast.info(`Exported ${output.fileName}.`, output.path && api.reveal
        ? {actionLabel: "Show in folder", onAction: () => void api.reveal?.(output.path!)}
        : {});
    } catch (cause) {
      if (controller.signal.aborted) patch({status: "cancelled", stage: "Cancelled"});
      else {
        patch({status: "failed", stage: errorText(cause)});
        toast.error(`The export failed: ${errorText(cause)}`);
      }
    } finally {
      active.current = null;
    }
  }, [audioBitrate, resolution]);

  return {
    jobs,
    running: jobs.find((job) => job.status === "rendering"),
    resolution,
    setResolution,
    audioBitrate,
    setAudioBitrate,
    start,
    cancel: useCallback(() => active.current?.abort(), []),
  };
}

export type ExportsApi = ReturnType<typeof useExports>;
