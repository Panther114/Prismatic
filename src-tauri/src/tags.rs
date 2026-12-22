//! Writing title, artist and album into audio files.

use super::*;
use lofty::{
    config::{ParseOptions, WriteOptions},
    file::FileType,
    flac::FlacFile,
    mp4::{Ilst, Mp4File},
    mpeg::MpegFile,
    ogg::{OpusFile, VorbisComments, VorbisFile},
    tag::Tag,
};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TagEdit {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
}

fn apply(tag: &mut impl Accessor, edit: &TagEdit) {
    if let Some(value) = &edit.title {
        tag.set_title(value.clone());
    }
    if let Some(value) = &edit.artist {
        tag.set_artist(value.clone());
    }
    if let Some(value) = &edit.album {
        if value.is_empty() {
            tag.remove_album();
        } else {
            tag.set_album(value.clone());
        }
    }
}

/// Edit through the format's own tag type so that unrelated frames survive.
fn edit_in_place(path: &Path, edit: &TagEdit) -> Result<(), String> {
    let kind = Probe::open(path)
        .and_then(|probe| Ok(probe.guess_file_type()?))
        .map_err(display_err)?
        .file_type()
        .ok_or("This file type cannot be tagged")?;
    let mut file = File::open(path).map_err(display_err)?;
    let options = ParseOptions::new();
    let write = WriteOptions::default();
    macro_rules! native {
        ($kind:ty, $get:ident, $set:ident, $tag:expr) => {{
            let mut audio = <$kind>::read_from(&mut file, options).map_err(display_err)?;
            drop(file);
            if audio.$get().is_none() {
                audio.$set($tag);
            }
            if let Some(tag) = audio.$get() {
                apply(tag, edit);
            }
            audio.save_to_path(path, write).map_err(display_err)
        }};
    }
    match kind {
        FileType::Mpeg => {
            native!(MpegFile, id3v2_mut, set_id3v2, lofty::id3::v2::Id3v2Tag::default())
        }
        FileType::Flac => {
            native!(FlacFile, vorbis_comments_mut, set_vorbis_comments, VorbisComments::default())
        }
        FileType::Mp4 => native!(Mp4File, ilst_mut, set_ilst, Ilst::default()),
        FileType::Vorbis => {
            let mut audio = VorbisFile::read_from(&mut file, options).map_err(display_err)?;
            drop(file);
            apply(audio.vorbis_comments_mut(), edit);
            audio.save_to_path(path, write).map_err(display_err)
        }
        FileType::Opus => {
            let mut audio = OpusFile::read_from(&mut file, options).map_err(display_err)?;
            drop(file);
            apply(audio.vorbis_comments_mut(), edit);
            audio.save_to_path(path, write).map_err(display_err)
        }
        _ => {
            drop(file);
            let mut audio = lofty::read_from_path(path).map_err(display_err)?;
            if audio.primary_tag().is_none() {
                let kind = audio.primary_tag_type();
                audio.insert_tag(Tag::new(kind));
            }
            if let Some(tag) = audio.primary_tag_mut() {
                apply(tag, edit);
            }
            audio.save_to_path(path, write).map_err(display_err)
        }
    }
}

/// Write tags to a copy, confirm the audio is unchanged, then swap it in.
pub fn write_tags(path: &Path, edit: &TagEdit) -> Result<(), String> {
    let name = path.file_name().ok_or("Invalid file name")?.to_string_lossy();
    let copy = path.with_file_name(format!(".retag-{name}"));
    let result = (|| {
        fs::copy(path, &copy).map_err(display_err)?;
        edit_in_place(&copy, edit)?;
        if scan::fingerprint(path) != scan::fingerprint(&copy) {
            return Err("The audio data would have changed; the file was left as it was".into());
        }
        fs::rename(&copy, path).map_err(display_err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&copy);
    }
    result
}
