import {ArrowLeft, Check, FolderOpen, ImageOff, LoaderCircle, RotateCcw, Search, X} from "lucide-react";
import {useCallback, useEffect, useRef, useState} from "react";
import {api, type CoverCandidate} from "../api";
import type {Track} from "../types";
import {CoverImage} from "./CoverImage";
import {CropEditor, type CropEditorHandle} from "./CropEditor";

type Props = {
  track: Track;
  /** "search" opens the online results; "crop" edits the current artwork. */
  initialMode: "search" | "crop";
  /** Image to crop right away (for example a file the user just picked). */
  initialImage?: string;
  onClose: () => void;
  onSaved: (track: Track) => void;
};

const defaultQuery = (track: Track) =>
  [track.title, track.artist === "Unknown artist" ? "" : track.artist].filter(Boolean).join(" ");

/** Find artwork online (or on disk), crop it square, and save it for one track. */
export function CoverDialog({track, initialMode, initialImage, onClose, onSaved}: Props) {
  const artwork = api.artwork;
  const [stage, setStage] = useState<"search" | "crop">(initialMode);
  const [query, setQuery] = useState(() => defaultQuery(track));
  const [results, setResults] = useState<(CoverCandidate & {preview?: string | null})[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [image, setImage] = useState<string | null>(initialImage ?? null);
  const [fetchingUrl, setFetchingUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [cropSource, setCropSource] = useState<"search" | "current" | "file">(initialImage ? "file" : "search");
  const cropRef = useRef<CropEditorHandle>(null);
  const searchToken = useRef(0);

  const runSearch = useCallback(async (text: string) => {
    if (!artwork) return;
    const token = ++searchToken.current;
    setSearching(true);
    setError("");
    try {
      const custom = text.trim() && text.trim() !== defaultQuery(track) ? text.trim() : undefined;
      const found = await artwork.searchCovers(track.title, track.artist, custom);
      if (token !== searchToken.current) return;
      setResults(found);
      // Show matches immediately and fill in previews as each CDN responds.
      for (const candidate of found) {
        void artwork.fetchCoverImage(candidate.thumbnailUrl).catch(() => null).then((preview) => {
          if (token !== searchToken.current) return;
          setResults((items) => items?.map((item) =>
            item.url === candidate.url ? {...item, preview} : item) ?? null);
        });
      }
      if (!found.length) setError("No artwork found. Try a shorter title or add the artist.");
    } catch (cause) {
      if (token !== searchToken.current) return;
      setResults([]);
      setError(cause instanceof Error ? cause.message : "Search failed. Check the internet connection.");
    } finally {
      if (token === searchToken.current) setSearching(false);
    }
  }, [artwork, track]);

  // Open on the right stage: crop the existing artwork, or search right away.
  useEffect(() => {
    if (!artwork || initialImage) return;
    if (initialMode === "crop") {
      void artwork.currentCover(track.id).then((current) => {
        if (current) {
          setImage(current);
          setCropSource("current");
        } else {
          setStage("search");
          void runSearch(defaultQuery(track));
        }
      }).catch(() => {
        setStage("search");
        void runSearch(defaultQuery(track));
      });
    } else {
      void runSearch(defaultQuery(track));
    }
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const choose = async (candidate: CoverCandidate) => {
    if (!artwork || fetchingUrl) return;
    setFetchingUrl(candidate.url);
    setError("");
    try {
      setImage(await artwork.fetchCoverImage(candidate.url));
      setCropSource("search");
      setStage("crop");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not download this image.");
    } finally {
      setFetchingUrl(null);
    }
  };

  const chooseFile = async () => {
    if (!artwork) return;
    setError("");
    try {
      const picked = await artwork.pickImageFile();
      if (!picked) return;
      setImage(picked);
      setCropSource("file");
      setStage("crop");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open that image.");
    }
  };

  const save = async () => {
    if (!artwork) return;

    setSaving(true);
    setError("");
    try {
      const output = cropRef.current?.exportImage();
      if (!output?.startsWith("data:image/jpeg;base64,")) {
        throw new Error("Could not prepare the crop. Try resetting it or choosing another image.");
      }
      onSaved(await artwork.setTrackCover(track.id, output));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause || "Could not save the cover."));
      setSaving(false);
    }
  };

  const backToResults = () => {
    setReady(false);
    setImage(null);
    setError("");
    setStage("search");
    if (!results && !searching) void runSearch(query);
  };

  return (
    <div className="confirm-overlay" role="presentation" onClick={() => !saving && onClose()}>
      <div
        className="confirm-dialog cover-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cover-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="confirm-dialog-head cover-dialog-head">
          <span className="cover-dialog-track">
            <CoverImage src={track.coverUrl} seed={track.id} />
            <span>
              <h2 id="cover-dialog-title">{stage === "crop" ? "Crop cover" : "Find cover"}</h2>
              <small>{track.title} · {track.artist}</small>
            </span>
          </span>
          <button type="button" className="confirm-close" onClick={onClose} aria-label="Close" disabled={saving}><X size={16} /></button>
        </div>

        {stage === "search" ? (
          <>
            <form
              className="cover-search"
              onSubmit={(event) => {
                event.preventDefault();
                void runSearch(query);
              }}
            >
              <Search size={14} aria-hidden="true" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Song title and artist"
                aria-label="Search for artwork"
                autoFocus
              />
              <button type="submit" className="secondary-button" disabled={searching || !query.trim()}>Search</button>
            </form>
            <div className="cover-results custom-scroll" aria-busy={searching}>
              {searching
                ? Array.from({length: 8}, (_, index) => <span key={index} className="cover-result skeleton" />)
                : results?.map((candidate, index) => (
                  <button
                    type="button"
                    key={candidate.url}
                    className={`cover-result ${index === 0 && candidate.score >= 85 ? "best" : ""}`}
                    onClick={() => void choose(candidate)}
                    disabled={Boolean(fetchingUrl)}
                    title={`${candidate.title} — ${candidate.artist}\n${candidate.album}`}
                  >
                    {candidate.preview ? <img src={candidate.preview} alt="" /> : (
                      <span className="cover-preview-placeholder">
                        {candidate.preview === null ? <ImageOff size={20} /> : <LoaderCircle className="spin" size={20} />}
                      </span>
                    )}
                    {fetchingUrl === candidate.url ? <span className="cover-result-busy"><LoaderCircle className="spin" size={20} /></span> : null}
                    {index === 0 && candidate.score >= 85 ? <span className="cover-result-badge">Best match</span> : null}
                    <span className="cover-result-copy">
                      <strong>{candidate.album || candidate.title}</strong>
                      <small>{candidate.artist}</small>
                      <small className="mono">{candidate.source} · {candidate.size}px</small>
                    </span>
                  </button>
                ))}
              {!searching && results && !results.length ? (
                <p className="cover-empty"><ImageOff size={18} />No results</p>
              ) : null}
            </div>
          </>
        ) : image ? (
          <CropEditor
            ref={cropRef}
            src={image}
            onReady={() => setReady(true)}
            onError={() => {
              setReady(false);
              setError("Could not decode this image. Choose a different cover.");
            }}
          />
        ) : (
          <div className="cover-loading"><LoaderCircle className="spin" size={22} /></div>
        )}

        {error ? <p className="cover-error" role="alert">{error}</p> : null}

        <div className="cover-dialog-actions">
          {stage === "search" ? (
            <>
              <button type="button" className="secondary-button" disabled={Boolean(fetchingUrl)} onClick={() => void chooseFile()}><FolderOpen size={14} />Choose file…</button>
              <span className="cover-hint">Pick a result to crop and save it.</span>
              <button type="button" className="confirm-cancel" onClick={onClose}>Cancel</button>
            </>
          ) : (
            <>
              <button type="button" className="secondary-button" onClick={backToResults} disabled={saving}>
                <ArrowLeft size={14} />{cropSource === "search" ? "Back to results" : "Search online"}
              </button>
              <button type="button" className="secondary-button" onClick={() => cropRef.current?.reset()} disabled={saving || !ready}>
                <RotateCcw size={14} />Reset
              </button>
              <span className="cover-hint" />
              <button type="button" className="confirm-cancel" onClick={onClose} disabled={saving}>Cancel</button>
              <button type="button" className="confirm-ok" onClick={() => void save()} disabled={saving || !ready}>
                {saving ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}Save cover
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
