//! Measured audio quality and loudness.
//!
//! Container bitrate says nothing about how a file was produced: a 128 kbps
//! source re-encoded at 320 kbps still reports 320. Lossy encoders remove all
//! content above a fixed low-pass frequency, and that cut survives every later
//! re-encode, so the effective bandwidth of the decoded audio is a reliable
//! indicator of the source quality. Loudness is measured per ITU-R BS.1770-4
//! (K-weighting, 400 ms blocks, absolute and relative gates) and is used by the player
//! to calculate a gain relative to the library median.

use super::*;
use rustfft::{num_complex::Complex32, FftPlanner};
use std::sync::OnceLock;
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{CodecRegistry, DecoderOptions},
    errors::Error as SymphoniaError,
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};

/// Bump when the measurement changes so cached results are recomputed.
pub const ANALYZER_VERSION: u32 = 2;
/// Reported when a track has no measurable loudness (ReplayGain 2.0 reference level).
const FALLBACK_LUFS: f64 = -18.0;
const FFT_SIZE: usize = 8192;
const MAX_SPECTRUM_FRAMES: usize = 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackAnalysis {
    pub version: u32,
    /// File size and modification time the result belongs to.
    pub size: u64,
    pub modified: u64,
    /// 0–100. Deterministic function of the measured bandwidth.
    pub score: u8,
    /// excellent | high | good | fair | low
    pub grade: String,
    /// Frequency (Hz) where an encoder low-pass removed all content; 0 when none was found.
    pub cutoff_hz: u32,
    /// Integrated loudness (LUFS) rounded to 0.1.
    pub loudness: f32,
    /// Sample peak (dBFS) rounded to 0.1.
    pub peak_db: f32,
    /// Share of the perceived loudness in each third-octave band from 25 Hz to
    /// 20 kHz. The window uses it to predict how an equalizer changes loudness.
    #[serde(default)]
    pub bands: Vec<f32>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct AnalysisFile {
    tracks: HashMap<String, TrackAnalysis>,
    /// Files that could not be decoded; tried again only when they change.
    failed: HashMap<String, FailedAnalysis>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct FailedAnalysis {
    version: u32,
    size: u64,
    modified: u64,
    error: String,
}

/// Decoders of symphonia plus libopus for `.opus` files.
pub fn codecs() -> &'static CodecRegistry {
    static REGISTRY: OnceLock<CodecRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut registry = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut registry);
        registry.register_all::<symphonia_adapter_libopus::OpusDecoder>();
        registry
    })
}

static STORE: OnceLock<Mutex<AnalysisFile>> = OnceLock::new();
static PERSIST: Mutex<()> = Mutex::new(());

fn store_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("analysis.json")
}

fn with_store<R>(paths: &LibraryPaths, work: impl FnOnce(&mut AnalysisFile) -> R) -> R {
    let store = STORE.get_or_init(|| Mutex::new(read_cache(&store_path(paths))));
    work(&mut store.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
}

fn persist(paths: &LibraryPaths) {
    let _guard = PERSIST.lock();
    let text = with_store(paths, |file| serde_json::to_vec(file));
    if let Ok(text) = text {
        let _ = state::write_atomic(&store_path(paths), &text);
    }
}

fn file_stamp(path: &Path) -> Option<(u64, u64)> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_secs())
        .unwrap_or_default();
    Some((meta.len(), modified))
}

/// Cached result for the file when it is still current.
pub fn cached(paths: &LibraryPaths, id: &str, media_path: &Path) -> Option<TrackAnalysis> {
    let stamp = file_stamp(media_path)?;
    with_store(paths, |file| {
        file.tracks
            .get(id)
            .filter(|e| e.version == ANALYZER_VERSION && (e.size, e.modified) == stamp)
            .cloned()
    })
}

/// True when this exact file was already found to be undecodable.
pub fn failed(paths: &LibraryPaths, id: &str, media_path: &Path) -> bool {
    let Some(stamp) = file_stamp(media_path) else { return false };
    with_store(paths, |file| {
        file.failed
            .get(id)
            .is_some_and(|e| e.version == ANALYZER_VERSION && (e.size, e.modified) == stamp)
    })
}

/// Keep a result valid after the tags, but not the audio, of its file changed.
pub fn restamp(paths: &LibraryPaths, id: &str, media_path: &Path) {
    let Some((size, modified)) = file_stamp(media_path) else { return };
    let changed = with_store(paths, |file| match file.tracks.get_mut(id) {
        Some(entry) => {
            entry.size = size;
            entry.modified = modified;
            true
        }
        None => false,
    });
    if changed {
        persist(paths);
    }
}

/// Analyze one file (or return the cached result) and keep it in memory.
fn analyze_and_remember(
    paths: &LibraryPaths,
    id: &str,
    media_path: &Path,
) -> Result<TrackAnalysis, String> {
    if let Some(hit) = cached(paths, id, media_path) {
        return Ok(hit);
    }
    let (size, modified) = file_stamp(media_path).ok_or("Audio file is missing")?;
    match analyze_file(media_path) {
        Ok(mut result) => {
            result.size = size;
            result.modified = modified;
            with_store(paths, |file| {
                file.failed.remove(id);
                file.tracks.insert(id.to_owned(), result.clone());
            });
            Ok(result)
        }
        Err(error) => {
            with_store(paths, |file| {
                file.failed.insert(
                    id.to_owned(),
                    FailedAnalysis { version: ANALYZER_VERSION, size, modified, error: error.clone() },
                );
            });
            Err(error)
        }
    }
}

pub fn analyze_and_store(
    paths: &LibraryPaths,
    id: &str,
    media_path: &Path,
) -> Result<TrackAnalysis, String> {
    if let Some(hit) = cached(paths, id, media_path) {
        return Ok(hit);
    }
    let result = analyze_and_remember(paths, id, media_path);
    persist(paths);
    result
}

/// Drop cache entries for ids that no longer exist.
fn prune(paths: &LibraryPaths, live: &HashSet<String>) {
    let changed = with_store(paths, |file| {
        let before = file.tracks.len() + file.failed.len();
        file.tracks.retain(|id, _| live.contains(id));
        file.failed.retain(|id, _| live.contains(id));
        file.tracks.len() + file.failed.len() != before
    });
    if changed {
        persist(paths);
    }
}

/// Background worker: analyzes every track without a current result and
/// reports each result to the window. Leftover caches are cleaned up first.
pub fn spawn_worker(app: AppHandle, paths: LibraryPaths) {
    const PERSIST_EVERY: usize = 16;
    std::thread::Builder::new()
        .name("prismatic-analysis".into())
        .spawn(move || {
            exports::clean_up(&paths);
            scan::clean_up(&paths);
            let mut seen_generation = 0;
            loop {
                let generation = GENERATION.load(Ordering::Relaxed);
                if generation != seen_generation {
                    seen_generation = generation;
                    if let Ok(tracks) = scan_tracks(&paths) {
                        prune(&paths, &scan::known_ids(&paths));
                        let pending: Vec<DesktopTrack> = tracks
                            .into_iter()
                            .filter(|t| t.quality.is_none() && !t.unmeasurable)
                            .collect();
                        for (index, track) in pending.iter().enumerate() {
                            let path = Path::new(&track.media_path);
                            let result = analyze_and_remember(&paths, &track.id, path).ok();
                            let _ = app.emit(
                                "track-analysis",
                                serde_json::json!({ "id": track.id, "quality": result }),
                            );
                            if (index + 1) % PERSIST_EVERY == 0 {
                                persist(&paths);
                            }
                            // Stay a low-priority neighbour of playback.
                            std::thread::sleep(std::time::Duration::from_millis(40));
                        }
                        if !pending.is_empty() {
                            persist(&paths);
                        }
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(3));
            }
        })
        .ok();
}

// ---------------------------------------------------------------- measurement

struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    fn new(b: [f64; 3], a0: f64, a1: f64, a2: f64) -> Self {
        Self {
            b: [b[0] / a0, b[1] / a0, b[2] / a0],
            a: [a1 / a0, a2 / a0],
            z: [0.0; 2],
        }
    }
    /// BS.1770 stage 1: high shelf (+4 dB above ~1.5 kHz).
    fn k_shelf(rate: f64) -> Self {
        let (gain, q, fc) = (4.0_f64, 1.0 / 2.0_f64.sqrt(), 1500.0);
        let a = 10f64.powf(gain / 40.0);
        let w0 = 2.0 * std::f64::consts::PI * fc / rate;
        let (cos, alpha) = (w0.cos(), w0.sin() / (2.0 * q));
        let sq = 2.0 * a.sqrt() * alpha;
        Self::new(
            [
                a * ((a + 1.0) + (a - 1.0) * cos + sq),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - sq),
            ],
            (a + 1.0) - (a - 1.0) * cos + sq,
            2.0 * ((a - 1.0) - (a + 1.0) * cos),
            (a + 1.0) - (a - 1.0) * cos - sq,
        )
    }
    /// BS.1770 stage 2: RLB high-pass at 38 Hz.
    fn k_highpass(rate: f64) -> Self {
        let (q, fc) = (0.5_f64, 38.0);
        let w0 = 2.0 * std::f64::consts::PI * fc / rate;
        let (cos, alpha) = (w0.cos(), w0.sin() / (2.0 * q));
        Self::new(
            [(1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0],
            1.0 + alpha,
            -2.0 * cos,
            1.0 - alpha,
        )
    }
    /// Power response at one frequency.
    fn power_at(&self, frequency: f64, rate: f64) -> f64 {
        let w = 2.0 * std::f64::consts::PI * frequency / rate;
        let norm = |c: [f64; 3]| {
            let re = c[0] + c[1] * w.cos() + c[2] * (2.0 * w).cos();
            let im = c[1] * w.sin() + c[2] * (2.0 * w).sin();
            re * re + im * im
        };
        norm(self.b) / norm([1.0, self.a[0], self.a[1]])
    }
    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

struct Decoded {
    mono: Vec<f32>,
    rate: u32,
    /// Mean square of K-weighted audio, summed over channels, per 100 ms.
    subblocks: Vec<f64>,
    peak: f32,
}

fn decode(path: &Path) -> Result<Decoded, String> {
    let file = File::open(path).map_err(display_err)?;
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = path.extension().and_then(|value| value.to_str()) {
        hint.with_extension(extension);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(display_err)?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "Audio has no decodable track".to_owned())?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let rate = params.sample_rate.ok_or("Unknown sample rate")?;
    let mut decoder = codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(display_err)?;

    let sub_len = (rate as usize / 10).max(1);
    let mut filters: Vec<(Biquad, Biquad)> = Vec::new();
    let mut mono = Vec::new();
    let mut subblocks = Vec::new();
    let (mut acc, mut acc_n) = (0.0_f64, 0_usize);
    let mut peak = 0.0_f32;
    let mut buffer: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(error) => return Err(display_err(error)),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(error) => return Err(display_err(error)),
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let buf = buffer.get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
        if buf.capacity() < decoded.capacity() * channels {
            *buf = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        if filters.len() != channels {
            filters = (0..channels)
                .map(|_| (Biquad::k_shelf(rate as f64), Biquad::k_highpass(rate as f64)))
                .collect();
        }
        for frame in buf.samples().chunks(channels) {
            let mut sum = 0.0_f32;
            let mut energy = 0.0_f64;
            for (index, &sample) in frame.iter().enumerate() {
                sum += sample;
                peak = peak.max(sample.abs());
                // Channel weights are 1.0 for L/R/C; surround weighting is not needed here.
                let (shelf, highpass) = &mut filters[index];
                let weighted = highpass.process(shelf.process(sample as f64));
                if index < 5 {
                    energy += weighted * weighted;
                }
            }
            mono.push(sum / channels as f32);
            acc += energy;
            acc_n += 1;
            if acc_n == sub_len {
                subblocks.push(acc / sub_len as f64);
                acc = 0.0;
                acc_n = 0;
            }
        }
    }
    Ok(Decoded { mono, rate, subblocks, peak })
}

/// Gated integrated loudness (LUFS); None when the track is silent.
fn integrated_loudness(subblocks: &[f64]) -> Option<f64> {
    if subblocks.len() < 4 {
        return None;
    }
    let blocks: Vec<f64> = subblocks.windows(4).map(|w| w.iter().sum::<f64>() / 4.0).collect();
    let lufs = |z: f64| -0.691 + 10.0 * z.max(1e-20).log10();
    let absolute: Vec<f64> = blocks.into_iter().filter(|&z| lufs(z) > -70.0).collect();
    if absolute.is_empty() {
        return None;
    }
    let relative_gate = lufs(absolute.iter().sum::<f64>() / absolute.len() as f64) - 10.0;
    let gated: Vec<f64> = absolute.into_iter().filter(|&z| lufs(z) > relative_gate).collect();
    if gated.is_empty() {
        return None;
    }
    Some(lufs(gated.iter().sum::<f64>() / gated.len() as f64))
}

/// Result of the spectral bandwidth measurement.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Bandwidth {
    /// An encoder low-pass removes everything above this frequency.
    Cutoff(f32),
    /// No low-pass: content (or a recording noise floor) continues to Nyquist.
    Full,
}

/// Average power spectrum of the louder half of the track and its bin width.
fn average_spectrum(x: &[f32], rate: u32) -> Option<(Vec<f64>, f32)> {
    let n = FFT_SIZE;
    if x.len() < n * 4 {
        return None;
    }
    let hop = n / 2;
    let starts: Vec<usize> = (0..x.len() - n).step_by(hop).collect();
    let rms: Vec<f32> = starts
        .iter()
        .map(|&s| (x[s..s + n].iter().map(|v| v * v).sum::<f32>() / n as f32).sqrt())
        .collect();
    let mut sorted = rms.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let median = sorted[sorted.len() / 2];
    if median <= 1e-5 {
        return None;
    }
    // Frames containing clipped samples spray broadband distortion above the
    // encoder cut-off; leave them out unless nothing else is loud enough.
    let mut frames: Vec<usize> = starts
        .iter()
        .zip(&rms)
        .filter(|(s, r)| **r > median && x[**s..**s + n].iter().all(|v| v.abs() < 0.98))
        .map(|(s, _)| *s)
        .collect();
    if frames.len() < 20 {
        frames = starts
            .iter()
            .zip(&rms)
            .filter(|(_, r)| **r > median)
            .map(|(s, _)| *s)
            .collect();
    }
    if frames.len() > MAX_SPECTRUM_FRAMES {
        let step = frames.len() as f64 / MAX_SPECTRUM_FRAMES as f64;
        frames = (0..MAX_SPECTRUM_FRAMES)
            .map(|i| frames[(i as f64 * step) as usize])
            .collect();
    }
    let fft = FftPlanner::<f32>::new().plan_fft_forward(n);
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (n - 1) as f32).cos())
        .collect();
    let mut power = vec![0.0_f64; n / 2 + 1];
    let mut buf = vec![Complex32::default(); n];
    for &start in &frames {
        for i in 0..n {
            buf[i] = Complex32::new(x[start + i] * window[i], 0.0);
        }
        fft.process(&mut buf);
        for (k, p) in power.iter_mut().enumerate() {
            *p += buf[k].norm_sqr() as f64;
        }
    }
    let count = frames.len().max(1) as f64;
    for value in &mut power {
        *value /= count;
    }
    Some((power, rate as f32 / n as f32))
}

pub const BAND_COUNT: usize = 30;

/// Perceived-loudness share of each third-octave band (25 Hz … 20 kHz).
fn loudness_bands(power: &[f64], df: f32, rate: u32) -> Vec<f32> {
    let rate = rate as f64;
    let (shelf, highpass) = (Biquad::k_shelf(rate), Biquad::k_highpass(rate));
    let mut bands = [0.0_f64; BAND_COUNT];
    for (bin, value) in power.iter().enumerate().skip(1) {
        let frequency = bin as f64 * df as f64;
        // Band 16 is centred on 1 kHz.
        let band = (3.0 * (frequency / 1000.0).log2()).round() as i64 + 16;
        if (0..BAND_COUNT as i64).contains(&band) {
            bands[band as usize] += value
                * shelf.power_at(frequency, rate)
                * highpass.power_at(frequency, rate);
        }
    }
    let total: f64 = bands.iter().sum();
    if total <= 0.0 {
        return Vec::new();
    }
    bands
        .iter()
        .map(|value| ((value / total * 1e5).round() / 1e5) as f32)
        .collect()
}

/// The spectrum in dB, smoothed over ~150 Hz.
fn smoothed(power: &[f64], df: f32) -> Vec<f32> {
    let db: Vec<f32> = power
        .iter()
        .map(|p| (10.0 * (p + 1e-20).log10()) as f32)
        .collect();
    let k = ((150.0 / df) as usize).max(3);
    // Edge-padded moving average: zero padding would fake a 0 dB edge at Nyquist.
    let len = db.len();
    (0..len)
        .map(|i| {
            let lo = i as isize - (k / 2) as isize;
            (0..k)
                .map(|j| db[(lo + j as isize).clamp(0, len as isize - 1) as usize])
                .sum::<f32>()
                / k as f32
        })
        .collect()
}

/// Locate the encoder low-pass cliff. Two window widths catch both the sharp
/// cut of CBR encodes and the wandering cut of VBR encodes.
fn measure_bandwidth(power: &[f64], df: f32, rate: u32) -> Bandwidth {
    let sm = smoothed(power, df);
    let bin = |f: f32| ((f / df) as usize).min(sm.len() - 1);
    let (mut best_freq, mut best_drop) = (0.0_f32, 0.0_f32);
    for width in [500.0_f32, 1500.0] {
        let s = ((width / df) as usize).max(2);
        let start = bin(11_000.0);
        if sm.len() <= start + s + 1 {
            continue;
        }
        for i in start..sm.len() - s - 1 {
            let before = sm[i.saturating_sub(s)..i].iter().sum::<f32>() / s as f32;
            let after_max = sm[i + s / 2..(i + 4 * s).min(sm.len())]
                .iter()
                .cloned()
                .fold(f32::MIN, f32::max);
            let drop = before - sm[i + s];
            if drop > best_drop && after_max < before - 15.0 {
                let threshold = before - drop / 2.0;
                let edge = (0..2 * s)
                    .find(|&j| i + j < sm.len() && sm[i + j] < threshold)
                    .unwrap_or(s);
                best_freq = (i + edge) as f32 * df;
                best_drop = drop;
            }
        }
    }
    if best_drop >= 20.0 && best_freq < rate as f32 / 2.0 - 500.0 {
        Bandwidth::Cutoff(best_freq)
    } else {
        Bandwidth::Full
    }
}

/// 0–100 score: 12 points per kHz of bandwidth above 13 kHz, capped at 92 for
/// any encoder low-pass; 100 when no low-pass exists.
pub fn score_for(bandwidth: Bandwidth) -> u8 {
    match bandwidth {
        Bandwidth::Full => 100,
        Bandwidth::Cutoff(freq) => (((freq - 13_000.0) / 1000.0 * 12.0).round()).clamp(0.0, 92.0) as u8,
    }
}

pub fn grade_for(score: u8) -> &'static str {
    match score {
        96..=100 => "excellent",
        80..=95 => "high",
        62..=79 => "good",
        48..=61 => "fair",
        _ => "low",
    }
}

fn round1(value: f64) -> f32 {
    ((value * 10.0).round() / 10.0) as f32
}

pub fn analyze_file(path: &Path) -> Result<TrackAnalysis, String> {
    let decoded = decode(path)?;
    let (power, df) = average_spectrum(&decoded.mono, decoded.rate)
        .ok_or("Track is too short or silent to analyze")?;
    let bandwidth = measure_bandwidth(&power, df, decoded.rate);
    let score = score_for(bandwidth);
    let loudness = integrated_loudness(&decoded.subblocks).unwrap_or(FALLBACK_LUFS);
    let peak_db = 20.0 * (decoded.peak.max(1e-6) as f64).log10();
    Ok(TrackAnalysis {
        version: ANALYZER_VERSION,
        size: 0,
        modified: 0,
        score,
        grade: grade_for(score).to_owned(),
        cutoff_hz: match bandwidth {
            Bandwidth::Cutoff(freq) => freq.round() as u32,
            Bandwidth::Full => 0,
        },
        loudness: round1(loudness),
        peak_db: round1(peak_db),
        bands: loudness_bands(&power, df, decoded.rate),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(len: usize, seed: u64) -> Vec<f32> {
        let mut state = seed;
        (0..len)
            .map(|_| {
                state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                ((state >> 33) as f32 / (1u64 << 31) as f32) - 1.0
            })
            .collect()
    }

    /// Brick-wall low-pass via FFT so the test exercises the detector, not a filter design.
    fn lowpass(x: &[f32], rate: u32, cutoff: f32) -> Vec<f32> {
        let n = x.len().next_power_of_two();
        let mut planner = FftPlanner::<f32>::new();
        let mut buf: Vec<Complex32> = x.iter().map(|&v| Complex32::new(v, 0.0)).collect();
        buf.resize(n, Complex32::default());
        planner.plan_fft_forward(n).process(&mut buf);
        let k = (cutoff / rate as f32 * n as f32) as usize;
        for i in k..n - k {
            buf[i] = Complex32::default();
        }
        planner.plan_fft_inverse(n).process(&mut buf);
        buf.iter().take(x.len()).map(|c| c.re / n as f32 * 0.3).collect()
    }

    #[test]
    fn detects_encoder_cutoff_and_full_band() {
        let rate = 44_100;
        let x = noise(rate as usize * 20, 7);
        let measure = |x: &[f32]| {
            let (power, df) = average_spectrum(x, rate).unwrap();
            measure_bandwidth(&power, df, rate)
        };
        match measure(&lowpass(&x, rate, 16_000.0)) {
            Bandwidth::Cutoff(f) => assert!((f - 16_000.0).abs() < 400.0, "{f}"),
            other => panic!("expected cutoff, got {other:?}"),
        }
        let full: Vec<f32> = x.iter().map(|v| v * 0.3).collect();
        assert_eq!(measure(&full), Bandwidth::Full);
    }

    #[test]
    fn loudness_bands_locate_a_tone_and_sum_to_one() {
        let rate = 48_000;
        let tone: Vec<f32> = (0..rate as usize * 10)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / rate as f32).sin())
            .collect();
        let (power, df) = average_spectrum(&tone, rate).unwrap();
        let bands = loudness_bands(&power, df, rate);
        assert_eq!(bands.len(), BAND_COUNT);
        assert!(bands[16] > 0.99, "{bands:?}");
        assert!((bands.iter().sum::<f32>() - 1.0).abs() < 1e-3);
    }

    #[test]
    fn score_and_grade_are_monotonic_integers() {
        assert_eq!(score_for(Bandwidth::Full), 100);
        assert_eq!(score_for(Bandwidth::Cutoff(16_000.0)), 36);
        assert_eq!(score_for(Bandwidth::Cutoff(20_200.0)), 86);
        assert_eq!(score_for(Bandwidth::Cutoff(25_000.0)), 92);
        assert_eq!(grade_for(36), "low");
        assert_eq!(grade_for(50), "fair");
        assert_eq!(grade_for(86), "high");
        assert_eq!(grade_for(100), "excellent");
    }

    #[test]
    fn loudness_of_full_scale_997hz_sine_matches_reference() {
        // BS.1770: a 0 dBFS 997 Hz sine in both channels reads about -0.0 LUFS
        // (two channels at -3.01 LUFS each sum to ~0).
        let rate = 48_000.0;
        let mut shelf = [Biquad::k_shelf(rate), Biquad::k_shelf(rate)];
        let mut hp = [Biquad::k_highpass(rate), Biquad::k_highpass(rate)];
        let sub = 4800;
        let mut blocks = Vec::new();
        let (mut acc, mut n) = (0.0, 0);
        for i in 0..(rate as usize * 5) {
            let s = (2.0 * std::f64::consts::PI * 997.0 * i as f64 / rate).sin();
            let mut e = 0.0;
            for c in 0..2 {
                let w = hp[c].process(shelf[c].process(s));
                e += w * w;
            }
            acc += e;
            n += 1;
            if n == sub {
                blocks.push(acc / sub as f64);
                acc = 0.0;
                n = 0;
            }
        }
        let l = integrated_loudness(&blocks[5..]).unwrap();
        assert!((l - 0.0).abs() < 0.2, "{l}");
    }
}

#[cfg(test)]
mod library_check {
    /// Manual check against a real library: `cargo test --release library_report -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn library_report() {
        let dir = std::env::var("PRISMATIC_CHECK_DIR").expect("set PRISMATIC_CHECK_DIR");
        let mut rows = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if !super::is_audio(&path) {
                continue;
            }
            let start = std::time::Instant::now();
            match super::analyze_file(&path) {
                Ok(r) => rows.push(format!(
                    "{:3} {:9} cut {:5} lufs {:6.1} peak {:5.1} {:4}ms {}",
                    r.score, r.grade, r.cutoff_hz, r.loudness, r.peak_db,
                    start.elapsed().as_millis(), path.file_name().unwrap().to_string_lossy()
                )),
                Err(e) => rows.push(format!("ERR {e} {}", path.display())),
            }
        }
        rows.sort();
        for row in rows {
            println!("{row}");
        }
    }
}
