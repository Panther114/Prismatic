import {Activity, AudioLines, FileUp, Headphones, RotateCcw, SlidersHorizontal, Waves} from "lucide-react";
import {memo, useMemo, useRef, type CSSProperties} from "react";
import {
  activeHeadphones, allFilters, CHARACTERS, EQUALIZER_FREQUENCIES, EQUALIZER_RANGE_DB, filterGroups, type EnhancerSettings,
} from "../lib/enhancerSettings";
import {chainResponse, loudnessChange, parseParametricEq, type EqFilter} from "../lib/equalizer";
import {errorText} from "../lib/errors";
import {HEADPHONE_PRESETS} from "../lib/headphonePresets";
import {limiterStore} from "../lib/limiterStore";
import {matchingGain, volumeShelves} from "../lib/loudness";
import {toast} from "../lib/toast";
import type {Track} from "../types";
import {CustomSelect} from "./CustomSelect";
import {RangeSlider} from "./RangeSlider";
import {SettingToggle} from "./SettingToggle";

type Props = {
  settings: EnhancerSettings;
  onChange: (change: Partial<EnhancerSettings>) => void;
  track?: Track;
  /** Typical loudness of the library in LUFS. */
  reference: number;
  /** Volume slider position. */
  volume: number;
  /** Name of the playback device; null when the platform does not report it. */
  device: string | null;
  measured: number;
  total: number;
  canMeasure: boolean;
  comparing: boolean;
  onCompare: (comparing: boolean) => void;
};

const LOW = 20;
const HIGH = 20_000;
const POINTS = 160;
const RANGE = 12;
const FREQUENCIES = Array.from({length: POINTS + 1}, (_, i) => LOW * (HIGH / LOW) ** (i / POINTS));
const GRID = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000];

const xOf = (frequency: number) => Math.log(frequency / LOW) / Math.log(HIGH / LOW) * 100;
const yOf = (db: number) => 50 - Math.max(-RANGE, Math.min(RANGE, db)) / RANGE * 50;
const signed = (db: number) => `${db > 0.05 ? "+" : db < -0.05 ? "−" : ""}${Math.abs(db).toFixed(1)}`;
const hz = (frequency: number) => (frequency >= 1000 ? `${frequency / 1000}k` : String(frequency));

/** Curve of a filter chain, level-matched: what remains is the change in tone. */
function curve(filters: EqFilter[], bands?: number[]) {
  const level = loudnessChange(filters, bands);
  return FREQUENCIES
    .map((frequency, i) => `${i ? "L" : "M"}${(i / POINTS * 100).toFixed(2)},${yOf(chainResponse(filters, frequency) - level).toFixed(2)}`)
    .join("");
}

const ResponseGraph = memo(function ResponseGraph({correction, all, bands, dimmed}: {
  correction: EqFilter[];
  all: EqFilter[];
  bands?: number[];
  dimmed: boolean;
}) {
  const total = useMemo(() => curve(all, bands), [all, bands]);
  const measured = useMemo(() => (correction.length ? curve(correction, bands) : ""), [correction, bands]);
  return (
    <figure className={`response ${dimmed ? "dimmed" : ""}`} aria-label="Frequency response of the enhancer">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="response-line" x1="0" x2="1">
            <stop offset="0" stopColor="#13b8ff" />
            <stop offset=".5" stopColor="#7047ff" />
            <stop offset="1" stopColor="#f12cbf" />
          </linearGradient>
        </defs>
        {GRID.map((frequency) => <line key={frequency} x1={xOf(frequency)} x2={xOf(frequency)} y1="0" y2="100" />)}
        {[-6, 0, 6].map((db) => <line key={db} className={db ? "" : "zero"} x1="0" x2="100" y1={yOf(db)} y2={yOf(db)} />)}
        <path className="response-area" d={`${total}L100,50L0,50Z`} />
        {measured ? <path className="response-correction" d={measured} /> : null}
        <path className="response-total" d={total} />
      </svg>
      {[6, 0, -6].map((db) => <span key={db} className="response-db" style={{top: `${yOf(db)}%`}}>{signed(db) || 0} dB</span>)}
      {GRID.slice(1, -1).map((frequency) => <span key={frequency} className="response-hz" style={{left: `${xOf(frequency)}%`}}>{hz(frequency)}</span>)}
      <figcaption>
        <span className="legend total">Total change in tone</span>
        {measured ? <span className="legend correction">Headphone correction</span> : null}
      </figcaption>
    </figure>
  );
});

function LimiterReading() {
  const reduction = Math.abs(limiterStore.useValue());
  return (
    <div className="reading">
      <span>Limiter</span>
      <strong>{reduction > 0.05 ? `−${reduction.toFixed(1)} dB` : "Idle"}</strong>
      <div className="meter"><i style={{transform: `scaleX(${Math.min(1, reduction / 6)})`}} /></div>
    </div>
  );
}

export const SoundView = memo(function SoundView(props: Props) {
  const {settings, onChange, track, reference, device, volume, comparing, onCompare} = props;
  const file = useRef<HTMLInputElement>(null);
  const quality = track?.quality;
  const groups = useMemo(() => filterGroups(settings, device), [settings, device]);
  const all = useMemo(
    () => [...allFilters(groups), ...(settings.adaptToVolume ? volumeShelves(volume) : [])],
    [groups, settings.adaptToVolume, volume],
  );
  const preset = activeHeadphones(settings, device);
  const hasCorrection = groups.correction.length > 0 || Boolean(preset) || settings.headphones === "custom";
  const gain = settings.enabled && settings.matchLoudness ? matchingGain(quality, reference) : 0;
  const changed = settings.equalizer.some(Boolean);

  const importFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const filters = parseParametricEq(await chosen.text());
      const name = chosen.name.replace(/\.txt$/i, "").replace(/\s*ParametricEQ$/i, "").trim() || "Imported correction";
      onChange({custom: {name, filters}, headphones: "custom"});
      toast.info(`Imported ${filters.length} filters for ${name}.`);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      if (file.current) file.current.value = "";
    }
  };

  const release = () => onCompare(false);
  const status = settings.headphones === "auto"
    ? preset
      ? `${preset.name} recognized. Measurement: ${preset.measuredBy}, target: Harman.`
      : device
        ? `No correction is available for “${device}”. A model can be chosen by hand.`
        : "The playback device is unknown here. A model can be chosen by hand."
    : preset
      ? `Measurement: ${preset.measuredBy}, target: Harman.`
      : settings.headphones === "custom" ? `${settings.custom?.filters.length ?? 0} imported filters.` : "No correction is applied.";

  return (
    <div className="utility-view sound-view custom-scroll">
      <header className="sound-head">
        <div>
          <h1>Sound</h1>
          <p>{device ? `Playback device: ${device}` : "All processing is applied live; audio files are never changed."}</p>
        </div>
        <button
          type="button"
          className={`compare-button ${comparing ? "on" : ""}`}
          disabled={!settings.enabled}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            onCompare(true);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          title="Plays the original at the same loudness while held. Shortcut: hold C"
        >
          <AudioLines size={15} />{comparing ? "Original" : "Hold to hear the original"}
        </button>
        <label className="master-switch">
          <span>Enhancer</span>
          <input type="checkbox" role="switch" className="switch" checked={settings.enabled} onChange={(event) => onChange({enabled: event.target.checked})} />
        </label>
      </header>

      <div className={`sound-body ${settings.enabled ? "" : "off"}`}>
        <section className="sound-card sound-tone" aria-label="Tone">
          <ResponseGraph correction={groups.correction} all={all} bands={quality?.bands} dimmed={!settings.enabled || comparing} />
          <div className="eq-sliders" role="group" aria-label="Equalizer">
            {EQUALIZER_FREQUENCIES.map((frequency, index) => {
              const value = settings.equalizer[index];
              return (
                <label key={frequency} onDoubleClick={() => onChange({equalizer: settings.equalizer.map((old, i) => (i === index ? 0 : old))})}>
                  <output>{value ? signed(value) : "0"}</output>
                  <input
                    type="range"
                    className="eq-slider"
                    min={-EQUALIZER_RANGE_DB}
                    max={EQUALIZER_RANGE_DB}
                    step={0.5}
                    value={value}
                    style={{"--fill": `${(value / EQUALIZER_RANGE_DB + 1) * 50}%`} as CSSProperties}
                    aria-label={`${hz(frequency)} hertz`}
                    aria-valuetext={`${signed(value) || 0} decibels`}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      onChange({equalizer: settings.equalizer.map((old, i) => (i === index ? next : old))});
                    }}
                  />
                  <span>{hz(frequency)}</span>
                </label>
              );
            })}
          </div>
          <div className="sound-tone-foot">
            <span>Double-click a band to reset it.</span>
            <button type="button" className="text-button" disabled={!changed} onClick={() => onChange({equalizer: EQUALIZER_FREQUENCIES.map(() => 0)})}>
              <RotateCcw size={13} />Reset equalizer
            </button>
          </div>
        </section>

        <section className="sound-card" aria-label="Character">
          <h2><SlidersHorizontal size={15} />Character</h2>
          <div className="character-grid" role="radiogroup" aria-label="Character">
            {CHARACTERS.map((item) => (
              <button
                type="button"
                key={item.id}
                role="radio"
                aria-checked={settings.character === item.id}
                className={settings.character === item.id ? "on" : ""}
                onClick={() => onChange({character: item.id})}
              >
                <strong>{item.label}</strong>
                <span>{item.description}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="sound-card" aria-label="Headphones">
          <h2><Headphones size={15} />Headphones</h2>
          <div className="setting-select-row">
            <CustomSelect
              ariaLabel="Headphone model"
              value={settings.headphones}
              onChange={(headphones) => onChange({headphones})}
              options={[
                {value: "auto", label: "Automatic (playback device)"},
                {value: "none", label: "No correction"},
                ...(settings.custom ? [{value: "custom", label: settings.custom.name}] : []),
                ...HEADPHONE_PRESETS.map((item) => ({value: item.id, label: item.name})),
              ]}
            />
            <button type="button" className="secondary-button" onClick={() => file.current?.click()} title="ParametricEQ.txt from AutoEQ or Equalizer APO">
              <FileUp size={14} />Import…
            </button>
            <input ref={file} type="file" accept=".txt,text/plain" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => void importFile(event.target.files?.[0])} />
          </div>
          <p className="sound-note">{status}</p>
          {hasCorrection ? (
            <label className="strength">
              <span>Strength</span>
              <RangeSlider step={0.05} value={settings.correction} onChange={(correction) => onChange({correction})} ariaLabel="Correction strength" />
              <output>{Math.round(settings.correction * 100)} %</output>
            </label>
          ) : null}
          {preset?.note ? <p className="sound-note highlight">{preset.note}</p> : null}
        </section>

        <section className="sound-card" aria-label="Loudness">
          <h2><Waves size={15} />Loudness and space</h2>
          <SettingToggle
            label="Equal loudness between songs"
            description={`One constant gain per song brings it to the typical loudness of the library (${reference.toFixed(1)} LUFS). The dynamics of the recording are kept.`}
            checked={settings.matchLoudness}
            onChange={(matchLoudness) => onChange({matchLoudness})}
            status={props.canMeasure && props.measured < props.total ? `${props.measured} of ${props.total} songs measured` : undefined}
          />
          <SettingToggle
            label="Full sound at low volume"
            description="Adds the bass and treble that the ear loses at low volume. At high volume nothing is added."
            checked={settings.adaptToVolume}
            onChange={(adaptToVolume) => onChange({adaptToVolume})}
          />
          <SettingToggle
            label="Crossfeed"
            description="Lets each ear hear some low frequencies of the other channel, as with loudspeakers. Useful for recordings with instruments on one side only."
            checked={settings.crossfeed}
            onChange={(crossfeed) => onChange({crossfeed})}
          />
        </section>

        <section className="sound-card readings" aria-label="Current song">
          <h2><Activity size={15} />Current song</h2>
          <div className="reading"><span>Loudness of the song</span><strong>{quality ? `${quality.loudness.toFixed(1)} LUFS` : "—"}</strong></div>
          <div className="reading"><span>Highest peak</span><strong>{quality ? `${quality.peakDb.toFixed(1)} dB` : "—"}</strong></div>
          <div className="reading"><span>Level change</span><strong>{quality ? `${signed(gain) || 0} dB` : "—"}</strong></div>
          <LimiterReading />
        </section>
      </div>
    </div>
  );
});
