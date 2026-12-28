//! The svg2pdf crate behind four functions. Build it with: npm run svg2pdf
use std::sync::{Arc, Mutex};
use svg2pdf::usvg::fontdb::{Database, Family, Query, Stretch, Style, Weight, ID};
use svg2pdf::usvg::{self, FontResolver, FontStretch, FontStyle, Options, Tree};
use svg2pdf::{to_pdf, ConversionOptions, PageOptions};

static FONTS: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());
static RESULT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// Room for a file. `add_font` or `convert` takes it back.
#[no_mangle]
pub extern "C" fn allocate(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()) as *mut u8
}

unsafe fn take(pointer: *mut u8, length: usize) -> Vec<u8> {
    Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, length)).into_vec()
}

#[no_mangle]
pub unsafe extern "C" fn add_font(pointer: *mut u8, length: usize) {
    FONTS.lock().unwrap().push(take(pointer, length));
}

/// The usual fonts have a free twin with letters of the same width.
fn twin(family: &str) -> &str {
    match family.to_lowercase().as_str() {
        "arial" | "helvetica" | "helvetica neue" | "verdana" | "sans-serif" => "Liberation Sans",
        "times" | "times new roman" | "georgia" | "serif" => "Liberation Serif",
        "courier" | "courier new" | "consolas" | "menlo" | "monospace" => "Liberation Mono",
        "calibri" => "Carlito",
        "cambria" => "Caladea",
        _ => family,
    }
}

fn select(font: &usvg::Font, fonts: &mut Arc<Database>) -> Option<ID> {
    let mut families: Vec<Family> = font.families().iter().map(|family| match family {
        usvg::FontFamily::Named(name) => Family::Name(twin(name)),
        usvg::FontFamily::Serif => Family::Serif,
        usvg::FontFamily::Monospace => Family::Monospace,
        _ => Family::SansSerif,
    }).collect();
    families.push(Family::SansSerif);
    let style = match font.style() {
        FontStyle::Normal => Style::Normal,
        FontStyle::Italic => Style::Italic,
        FontStyle::Oblique => Style::Oblique,
    };
    let stretch = if font.stretch() < FontStretch::Normal { Stretch::Condensed } else { Stretch::Normal };
    fonts.query(&Query { families: &families, weight: Weight(font.weight()), stretch, style })
}

/// The length of the PDF, or minus the length of the message when the drawing is not valid.
#[no_mangle]
pub unsafe extern "C" fn convert(pointer: *mut u8, length: usize) -> i32 {
    let mut fonts = Database::new();
    for font in FONTS.lock().unwrap().iter() {
        fonts.load_font_data(font.clone());
    }
    fonts.set_sans_serif_family("Liberation Sans");
    fonts.set_serif_family("Liberation Serif");
    fonts.set_monospace_family("Liberation Mono");
    let font_resolver = FontResolver { select_font: Box::new(select), select_fallback: FontResolver::default_fallback_selector() };
    let options = Options { fontdb: Arc::new(fonts), font_family: "Liberation Sans".into(), font_resolver, ..Options::default() };
    let (bytes, sign) = match Tree::from_data(&take(pointer, length), &options) {
        Ok(tree) => (to_pdf(&tree, ConversionOptions::default(), PageOptions { dpi: 96.0 }).expect("the PDF could not be written"), 1),
        Err(error) => (error.to_string().into_bytes(), -1),
    };
    let size = bytes.len() as i32;
    *RESULT.lock().unwrap() = bytes;
    size * sign
}

#[no_mangle]
pub extern "C" fn result() -> *const u8 {
    RESULT.lock().unwrap().as_ptr()
}
