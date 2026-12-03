//! The frame comparison rules the macOS backend's `pixels.swift` defines, ported once: skip a frame
//! whose pixels match what was last sent, otherwise find the 16-pixel blocks that differ from the
//! latest full frame. Buffers are BGRX, and the previous and baseline frames are tightly packed.

/// A region larger than this share of the frame is sent as a full frame.
pub const MAXIMUM_REGION_FRACTION: f64 = 0.4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

impl Rect {
    pub fn full(width: usize, height: usize) -> Rect {
        Rect {
            x: 0,
            y: 0,
            width,
            height,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0
    }

    pub fn right(&self) -> usize {
        self.x + self.width
    }

    pub fn bottom(&self) -> usize {
        self.y + self.height
    }

    pub fn area(&self) -> usize {
        self.width * self.height
    }

    pub fn union(&self, other: &Rect) -> Rect {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        let (x, y) = (self.x.min(other.x), self.y.min(other.y));
        Rect {
            x,
            y,
            width: self.right().max(other.right()) - x,
            height: self.bottom().max(other.bottom()) - y,
        }
    }

    /// Whether a region this size is sent as a full frame instead.
    pub fn exceeds_region_fraction(&self, width: usize, height: usize) -> bool {
        self.area() as f64 > (width * height) as f64 * MAXIMUM_REGION_FRACTION
    }
}

/// Grows a changed rectangle outward to 16-pixel blocks, within the frame.
pub fn align_to_blocks(rect: Rect, width: usize, height: usize) -> Rect {
    if rect.is_empty() {
        return Rect::default();
    }
    let (x, y) = (rect.x / 16 * 16, rect.y / 16 * 16);
    let right = width.min(rect.right().div_ceil(16) * 16);
    let bottom = height.min(rect.bottom().div_ceil(16) * 16);
    Rect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    }
}

/// Compares packed frames within the block-aligned `dirty` rectangle. None means the pixels match
/// what was last sent; an empty region restores the full-frame baseline.
pub fn compare_frame(
    pixels: &[u8],
    previous: &[u8],
    baseline: &[u8],
    previous_region: Rect,
    dirty: Rect,
    width: usize,
    height: usize,
) -> Option<Rect> {
    // What differs from the baseline lies within this change and the region sent last.
    let mut search = dirty.union(&previous_region);
    let mut check = dirty;
    if search.exceeds_region_fraction(width, height) {
        (search, check) = (Rect::full(width, height), Rect::full(width, height));
    }
    if rows_match(pixels, previous, width, check) {
        return None;
    }
    Some(changed_region(pixels, baseline, width, height, search))
}

fn rows_match(pixels: &[u8], previous: &[u8], width: usize, bounds: Rect) -> bool {
    (bounds.y..bounds.bottom()).all(|y| {
        let row = (y * width + bounds.x) * 4..(y * width + bounds.right()) * 4;
        pixels[row.clone()] == previous[row]
    })
}

/// Finds differences within already block-aligned search bounds.
pub fn changed_region(
    pixels: &[u8],
    baseline: &[u8],
    width: usize,
    height: usize,
    bounds: Rect,
) -> Rect {
    if bounds.is_empty() {
        return Rect::default();
    }
    let (start_x, start_y, end_x, end_y) = (bounds.x, bounds.y, bounds.right(), bounds.bottom());
    let (mut left, mut top, mut right, mut bottom) = (end_x, end_y, start_x, start_y);
    for y in start_y..end_y {
        let row = &pixels[y * width * 4..(y + 1) * width * 4];
        let old = &baseline[y * width * 4..(y + 1) * width * 4];
        let differs = |from: usize, to: usize| row[from * 4..to * 4] != old[from * 4..to * 4];
        if !differs(start_x, end_x) {
            continue;
        }
        top = top.min(y);
        bottom = y + 1;
        if left > start_x && differs(start_x, left) {
            left = (start_x..left)
                .step_by(16)
                .find(|&x| differs(x, (x + 16).min(end_x)))
                .unwrap_or(left);
        }
        if right < end_x && differs(right, end_x) {
            let mut end = end_x;
            while end > right {
                let x = (end - 1) / 16 * 16;
                if differs(x, end) {
                    right = end;
                    break;
                }
                end = x;
            }
        }
    }
    if top == end_y {
        return Rect::default();
    }
    let (top, bottom) = (top / 16 * 16, height.min(bottom.div_ceil(16) * 16));
    Rect {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    }
}

#[cfg(test)]
mod tests {
    //! The macOS backend's `--verify` cases, checked against a per-pixel oracle, so both backends
    //! keep one pixel contract.
    use super::*;

    #[test]
    fn changed_regions_match_the_per_pixel_oracle() {
        for (width, height) in [(1, 1), (15, 17), (16, 16), (17, 31), (33, 17), (65, 33)] {
            let baseline = vec![0u32; width * height];
            let mut pixels = baseline.clone();
            let check = |pixels: &[u32]| {
                let full = Rect::full(width, height);
                let actual = changed_region(bytes(pixels), bytes(&baseline), width, height, full);
                let expected = oracle(pixels, &baseline, width, height);
                assert_eq!(actual, expected, "{width}x{height}");
            };
            check(&pixels);
            for index in 0..pixels.len() {
                pixels[index] = 1;
                check(&pixels);
                pixels[index] = 0;
            }
            pixels.fill(u32::MAX);
            check(&pixels);
        }
    }

    #[test]
    fn adaptive_comparisons_match_the_per_pixel_oracle() {
        let mut random: u64 = 123;
        for (width, height) in [(1, 1), (17, 31), (65, 33), (129, 65)] {
            let full = Rect::full(width, height);
            let mut pixels = vec![0u32; width * height];
            let mut previous = pixels.clone();
            let mut baseline = pixels.clone();
            let mut region = Rect::default();
            // Compares like a capture does, then records what was sent: its pixels, and the
            // region where they differ from the baseline.
            let check = |pixels: &[u32],
                         dirty: Rect,
                         previous: &mut [u32],
                         baseline: &mut [u32],
                         region: &mut Rect| {
                let expected =
                    (pixels != &previous[..]).then(|| oracle(pixels, baseline, width, height));
                let dirty = align_to_blocks(dirty, width, height);
                let actual = compare_frame(
                    bytes(pixels),
                    bytes(previous),
                    bytes(baseline),
                    *region,
                    dirty,
                    width,
                    height,
                );
                assert_eq!(actual, expected, "{width}x{height}");
                if let Some(changed) = actual {
                    previous.copy_from_slice(pixels);
                    *region = changed;
                    if changed.exceeds_region_fraction(width, height) {
                        baseline.copy_from_slice(pixels);
                        *region = Rect::default();
                    }
                }
            };
            let a = Rect {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            };
            let bx = (width - 1).min(32);
            let b = Rect { x: bx, ..a };
            check(
                &pixels,
                Rect::default(),
                &mut previous,
                &mut baseline,
                &mut region,
            );
            pixels[0] = 1;
            check(&pixels, a, &mut previous, &mut baseline, &mut region);
            pixels[bx] = 2;
            check(&pixels, b, &mut previous, &mut baseline, &mut region);
            pixels[0] = baseline[0];
            check(&pixels, a, &mut previous, &mut baseline, &mut region);
            pixels[bx] = baseline[bx];
            check(&pixels, b, &mut previous, &mut baseline, &mut region);
            check(
                &pixels,
                a.union(&b),
                &mut previous,
                &mut baseline,
                &mut region,
            );
            for index in 0..400 {
                let mut dirty = Rect::default();
                if index % 5 != 0 {
                    for _ in 0..(index % 3 + 1) {
                        random = random.wrapping_mul(6364136223846793005).wrapping_add(1);
                        let x = (random >> 32) as usize % width;
                        random = random.wrapping_mul(6364136223846793005).wrapping_add(1);
                        let y = (random >> 32) as usize % height;
                        pixels[y * width + x] = if index % 3 == 0 {
                            baseline[y * width + x]
                        } else {
                            random as u32
                        };
                        dirty = dirty.union(&Rect {
                            x,
                            y,
                            width: 1,
                            height: 1,
                        });
                    }
                }
                check(
                    &pixels,
                    if index % 13 == 0 { full } else { dirty },
                    &mut previous,
                    &mut baseline,
                    &mut region,
                );
                if index % 37 == 0 {
                    // A new full frame replaces the baseline.
                    previous.copy_from_slice(&pixels);
                    baseline.copy_from_slice(&pixels);
                    region = Rect::default();
                }
            }
            pixels.copy_from_slice(&baseline);
            check(&pixels, full, &mut previous, &mut baseline, &mut region);
        }
    }

    /// The original per-pixel detector.
    fn oracle(pixels: &[u32], baseline: &[u32], width: usize, height: usize) -> Rect {
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
        for (index, (pixel, old)) in pixels.iter().zip(baseline).enumerate() {
            if pixel != old {
                let (x, y) = (index % width, index / width);
                (left, right) = (left.min(x), right.max(x + 1));
                (top, bottom) = (top.min(y), y + 1);
            }
        }
        if right == 0 {
            return Rect::default();
        }
        let (x, y) = (left / 16 * 16, top / 16 * 16);
        let width = width.min(right.div_ceil(16) * 16) - x;
        let height = height.min(bottom.div_ceil(16) * 16) - y;
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn bytes(pixels: &[u32]) -> &[u8] {
        // SAFETY: u32 has no padding and u8 has no alignment requirement.
        unsafe { std::slice::from_raw_parts(pixels.as_ptr().cast(), pixels.len() * 4) }
    }
}
