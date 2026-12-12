//! One capture's frames: a shadow of its source, read back only where X reports damage, fitted to
//! its viewers' size, compared with what was last sent, and encoded as JPEG.

use crate::pixels::{align_to_blocks, compare_frame, Rect};
use crate::Failure;
use fast_image_resize::images::{CroppedImageMut, Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};

/// What a frame event carries besides its JPEG.
pub struct Frame {
    pub sequence: u64,
    pub width: usize,
    pub height: usize,
    /// None for a full frame.
    pub region: Option<Rect>,
}

pub struct Frames {
    encoder: Encoder,
    resizer: Resizer,
    /// The source's pixels, packed BGRX.
    pub source: Vec<u8>,
    source_size: (usize, usize),
    /// The source fitted to its viewers' size, when that's smaller than the source.
    output: Vec<u8>,
    size: (usize, usize),
    last_sent: Vec<u8>,
    /// The latest full frame, which a region always applies to.
    baseline: Vec<u8>,
    previous_region: Rect,
    sequence: u64,
    /// Whether the next frame must be full, because nothing was sent at the current geometry.
    stale: bool,
}

impl Frames {
    pub fn new(quality: f64) -> Result<Frames, Failure> {
        Ok(Frames {
            encoder: Encoder::new(quality)?,
            resizer: Resizer::new(),
            source: Vec::new(),
            source_size: (0, 0),
            output: Vec::new(),
            size: (0, 0),
            last_sent: Vec::new(),
            baseline: Vec::new(),
            previous_region: Rect::default(),
            sequence: 0,
            stale: true,
        })
    }

    /// Sizes frames for a source of `source` pixels shown within `maximum`, and returns whether
    /// that changed the frames' size, which makes the next frame full.
    pub fn refit(&mut self, source: (usize, usize), maximum: (usize, usize)) -> bool {
        self.source_size = source;
        self.source.resize(source.0 * source.1 * 4, 0);
        let size = fit(source, maximum);
        if size == self.size {
            return false;
        }
        self.size = size;
        self.stale = true;
        // The region sent last belongs to the old size, and the next frame is full anyway.
        self.previous_region = Rect::default();
        true
    }

    /// Makes a frame of what changed within `damage`, a rectangle of the source that was read
    /// back. None means the pixels match what was last sent.
    pub fn frame(&mut self, damage: Rect) -> Result<Option<(Frame, Vec<u8>)>, Failure> {
        let (width, height) = self.size;
        let full = Rect::full(width, height);
        let scaled = self.size != self.source_size;
        let dirty = if self.stale { full } else { self.dirty(damage) };
        if dirty.is_empty() {
            return Ok(None);
        }
        if scaled {
            self.output.resize(width * height * 4, 0);
            self.resize(dirty)?;
        }
        self.last_sent.resize(width * height * 4, 0);
        self.baseline.resize(width * height * 4, 0);
        let pixels = if scaled { &self.output } else { &self.source };
        let compared = if self.stale {
            Some(full)
        } else {
            let (previous, baseline) = (&self.last_sent, &self.baseline);
            compare_frame(
                pixels,
                previous,
                baseline,
                self.previous_region,
                dirty,
                width,
                height,
            )
        };
        let Some(mut region) = compared else {
            return Ok(None);
        };
        let is_full = region.exceeds_region_fraction(width, height);
        if is_full {
            region = full;
        }
        // An empty region carries no image: the viewer repaints the full frame it applies to.
        let payload = if region.is_empty() {
            Vec::new()
        } else {
            self.encoder.encode(pixels, width, region)?
        };
        // Pixels change only where damaged, and the baseline differs from what was last sent only
        // within the previous region, so neither copy needs the whole frame.
        copy(pixels, &mut self.last_sent, width, dirty);
        if is_full {
            let changed = self.previous_region.union(&dirty);
            copy(&self.last_sent, &mut self.baseline, width, changed);
            self.previous_region = Rect::default();
        } else {
            self.previous_region = region;
        }
        self.stale = false;
        self.sequence += 1;
        let frame = Frame {
            sequence: self.sequence,
            width,
            height,
            region: (!is_full).then_some(region),
        };
        Ok(Some((frame, payload)))
    }

    /// The output's blocks that a change to the source covers. Resizing spreads a source pixel up
    /// to one output pixel past where it maps.
    fn dirty(&self, damage: Rect) -> Rect {
        let ((source_width, source_height), (width, height)) = (self.source_size, self.size);
        let (sx, sy) = (
            width as f64 / source_width as f64,
            height as f64 / source_height as f64,
        );
        let pad = if self.size == self.source_size {
            0.0
        } else {
            1.0
        };
        let left = (damage.x as f64 * sx - pad).max(0.0) as usize;
        let top = (damage.y as f64 * sy - pad).max(0.0) as usize;
        let right = width.min((damage.right() as f64 * sx + pad).ceil() as usize);
        let bottom = height.min((damage.bottom() as f64 * sy + pad).ceil() as usize);
        let rect = Rect {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        };
        align_to_blocks(rect, width, height)
    }

    /// Resizes the source into the output only within `rect`, sampling from the whole source so
    /// the result matches resizing every pixel.
    fn resize(&mut self, rect: Rect) -> Result<(), Failure> {
        let ((source_width, source_height), (width, height)) = (self.source_size, self.size);
        let source = ImageRef::new(
            source_width as u32,
            source_height as u32,
            &self.source,
            PixelType::U8x4,
        )?;
        let mut output = Image::from_slice_u8(
            width as u32,
            height as u32,
            &mut self.output,
            PixelType::U8x4,
        )?;
        let mut target = CroppedImageMut::new(
            &mut output,
            rect.x as u32,
            rect.y as u32,
            rect.width as u32,
            rect.height as u32,
        )?;
        let (sx, sy) = (
            source_width as f64 / width as f64,
            source_height as f64 / height as f64,
        );
        let (left, top) = (rect.x as f64 * sx, rect.y as f64 * sy);
        let right = (rect.right() as f64 * sx).min(source_width as f64);
        let bottom = (rect.bottom() as f64 * sy).min(source_height as f64);
        let options = resize_options().crop(left, top, span(left, right), span(top, bottom));
        Ok(self.resizer.resize(&source, &mut target, &options)?)
    }
}

/// The length from `start` to `end`, rounded so `start` plus it never passes `end`. Scaled edges
/// land a hair past the source's at most scales, and the resizer refuses a crop that does.
fn span(start: f64, end: f64) -> f64 {
    let mut length = end - start;
    while start + length > end {
        length = length.next_down();
    }
    length
}

fn copy(from: &[u8], to: &mut [u8], width: usize, rect: Rect) {
    for y in rect.y..rect.bottom() {
        let row = (y * width + rect.x) * 4..(y * width + rect.right()) * 4;
        to[row.clone()].copy_from_slice(&from[row]);
    }
}

/// A source's size fitted within a maximum, never past its own pixels.
fn fit((width, height): (usize, usize), (max_width, max_height): (usize, usize)) -> (usize, usize) {
    if width == 0 || height == 0 {
        return (0, 0);
    }
    let scale = (max_width as f64 / width as f64)
        .min(max_height as f64 / height as f64)
        .min(1.0);
    (
        ((width as f64 * scale) as usize).max(1),
        ((height as f64 * scale) as usize).max(1),
    )
}

fn resize_options() -> ResizeOptions {
    ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
        .use_alpha(false)
}

/// A thumbnail of packed BGRX pixels, no larger than `size` on either side.
pub fn thumbnail(
    pixels: &[u8],
    width: usize,
    height: usize,
    size: usize,
    quality: f64,
) -> Result<Vec<u8>, Failure> {
    let (fitted_width, fitted_height) = fit((width, height), (size, size));
    let source = ImageRef::new(width as u32, height as u32, pixels, PixelType::U8x4)?;
    let mut output = Image::new(fitted_width as u32, fitted_height as u32, PixelType::U8x4);
    Resizer::new().resize(&source, &mut output, &resize_options())?;
    let full = Rect::full(fitted_width, fitted_height);
    Encoder::new(quality)?.encode(output.buffer(), fitted_width, full)
}

/// libjpeg-turbo, statically linked, encoding BGRX directly at 4:2:0.
struct Encoder(turbojpeg::Compressor);

impl Encoder {
    fn new(quality: f64) -> Result<Encoder, Failure> {
        let mut compressor = turbojpeg::Compressor::new()?;
        compressor.set_quality((quality * 100.0).round().clamp(1.0, 100.0) as i32)?;
        compressor.set_subsamp(turbojpeg::Subsamp::Sub2x2)?;
        Ok(Encoder(compressor))
    }

    /// Encodes a rectangle of a packed frame `width` pixels wide.
    fn encode(&mut self, pixels: &[u8], width: usize, rect: Rect) -> Result<Vec<u8>, Failure> {
        let image = turbojpeg::Image {
            pixels: &pixels[(rect.y * width + rect.x) * 4..],
            width: rect.width,
            pitch: width * 4,
            height: rect.height,
            format: turbojpeg::PixelFormat::BGRX,
        };
        Ok(self.0.compress_to_vec(image)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pattern(width: usize, height: usize, seed: u32) -> Vec<u8> {
        (0..width * height * 4)
            .map(|index| {
                ((index as u32)
                    .wrapping_add(seed.wrapping_mul(0x9e37_79b9))
                    .wrapping_mul(2_654_435_761)
                    >> 13) as u8
            })
            .collect()
    }

    #[test]
    fn a_resized_region_matches_resizing_the_whole_source() {
        let (source_width, source_height) = (300, 200);
        let mut frames = Frames::new(0.7).unwrap();
        frames.refit((source_width, source_height), (200, 133));
        frames.source = pattern(source_width, source_height, 1);
        frames
            .frame(Rect::full(source_width, source_height))
            .unwrap()
            .unwrap();
        let changed = Rect {
            x: 120,
            y: 60,
            width: 30,
            height: 20,
        };
        let next = pattern(source_width, source_height, 2);
        for y in changed.y..changed.bottom() {
            let row =
                y * source_width * 4 + changed.x * 4..y * source_width * 4 + changed.right() * 4;
            frames.source[row.clone()].copy_from_slice(&next[row]);
        }
        let (frame, _) = frames.frame(changed).unwrap().unwrap();
        assert!(frame.region.is_some(), "a small change is sent as a region");

        let mut whole = Frames::new(0.7).unwrap();
        whole.refit((source_width, source_height), (200, 133));
        whole.source.clone_from(&frames.source);
        whole
            .frame(Rect::full(source_width, source_height))
            .unwrap()
            .unwrap();
        assert!(
            frames.output == whole.output,
            "region resizing must not leave seams"
        );
    }

    #[test]
    fn regions_at_the_frame_edge_resize_at_any_viewer_size() {
        let (width, height) = (640, 360);
        let (before, after) = (pattern(width, height, 5), pattern(width, height, 6));
        for viewer in (100..640).step_by(3) {
            let mut frames = Frames::new(0.7).unwrap();
            frames.refit((width, height), (viewer, viewer));
            frames.source.clone_from(&before);
            frames.frame(Rect::full(width, height)).unwrap();
            frames.source.clone_from(&after);
            for damage in [
                Rect {
                    x: 600,
                    y: 320,
                    width: 40,
                    height: 40,
                },
                Rect {
                    x: 16,
                    y: 16,
                    width: 624,
                    height: 344,
                },
            ] {
                assert!(frames.frame(damage).is_ok(), "viewer {viewer}, {damage:?}");
            }
        }
    }

    #[test]
    fn sends_nothing_when_damage_leaves_pixels_unchanged() {
        let mut frames = Frames::new(0.7).unwrap();
        frames.refit((64, 64), (64, 64));
        frames.source = pattern(64, 64, 3);
        assert!(frames
            .frame(Rect::full(64, 64))
            .unwrap()
            .unwrap()
            .0
            .region
            .is_none());
        assert!(frames
            .frame(Rect {
                x: 0,
                y: 0,
                width: 16,
                height: 16
            })
            .unwrap()
            .is_none());
    }

    #[test]
    fn returning_to_the_full_frame_sends_an_empty_region() {
        let mut frames = Frames::new(0.7).unwrap();
        frames.refit((64, 64), (64, 64));
        frames.frame(Rect::full(64, 64)).unwrap();
        let corner = Rect::full(16, 16);
        frames.source[0] = 255;
        frames.frame(corner).unwrap().unwrap();
        frames.source[0] = 0;
        let (frame, payload) = frames.frame(corner).unwrap().unwrap();
        assert_eq!((frame.region, payload.len()), (Some(Rect::default()), 0));
        assert!(frames.frame(corner).unwrap().is_none());
    }

    #[test]
    fn shrinking_after_a_region_at_the_far_corner_sends_a_full_frame() {
        let mut frames = Frames::new(0.7).unwrap();
        frames.refit((64, 64), (64, 64));
        frames.source = pattern(64, 64, 7);
        frames.frame(Rect::full(64, 64)).unwrap();
        frames.source = pattern(64, 64, 8);
        let corner = Rect {
            x: 48,
            y: 48,
            width: 16,
            height: 16,
        };
        assert!(frames.frame(corner).unwrap().unwrap().0.region.is_some());
        assert!(frames.refit((64, 64), (32, 32)));
        let (frame, _) = frames.frame(Rect::default()).unwrap().unwrap();
        assert_eq!((frame.width, frame.region), (32, None));
    }

    #[test]
    fn fits_within_the_maximum_without_upscaling() {
        assert_eq!(fit((3840, 2400), (2560, 1600)), (2560, 1600));
        assert_eq!(fit((1920, 1080), (3840, 2400)), (1920, 1080));
        assert_eq!(fit((1920, 1080), (960, 960)), (960, 540));
    }
}
