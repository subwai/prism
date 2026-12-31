use std::path::{Path, PathBuf};
use std::{env, fs};

const LIBRAW: &str = "vendor/LibRaw";
/// Written by `scripts/fetch-libraw.ts` once all of LibRaw's source is in place.
const LIBRAW_STAMP: &str = "vendor/LibRaw/.fetched";
const BRIDGE: &str = "src/libraw_bridge.cpp";

fn main() {
  napi_build::setup();
  println!("cargo:rerun-if-changed={LIBRAW}");
  println!("cargo:rerun-if-changed={BRIDGE}");
  assert!(
    Path::new(LIBRAW_STAMP).exists(),
    "LibRaw's source isn't in packages/photo-engine/vendor/LibRaw yet. \
     Fetch it with `pnpm -F @prism/photo-engine build`."
  );
  compile_libraw();
  if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
    // LibRaw swaps bytes with Winsock's `ntohs`.
    println!("cargo:rustc-link-lib=ws2_32");
  }
}

/// Compiles LibRaw and the bridge the Rust code calls it through into this addon.
fn compile_libraw() {
  let mut build = cc::Build::new();
  build
    .cpp(true)
    .std("c++17")
    .include(LIBRAW)
    .files(cpp_files(&Path::new(LIBRAW).join("src")))
    .file(BRIDGE)
    // On Windows, LibRaw is otherwise declared as a DLL's.
    .define("LIBRAW_NODLL", None)
    .define("USE_JPEG", None)
    .define("USE_ZLIB", None)
    .includes(include_folders("DEP_JPEG_INCLUDE"))
    .includes(include_folders("DEP_Z_INCLUDE"))
    // LibRaw's own warnings, which are not ours to fix.
    .warnings(false);
  if build.get_compiler().is_like_msvc() {
    build
      // LibRaw throws C++ exceptions for a damaged file, sometimes out through libjpeg's C code.
      // MSVC only handles those when asked to, and `/EHsc` would tell it that C never throws.
      .flag("/EHs")
      // Keeps `windows.h` to the basics. In full it also defines a type named `boolean`, one byte
      // wide, which clashes with libjpeg's own `boolean`, an int.
      .define("WIN32_LEAN_AND_MEAN", None)
      .define("_CRT_SECURE_NO_WARNINGS", None);
  } else {
    build.flag("-w");
  }
  build.compile("prism_libraw");
}

/// Every C++ file under `folder` that belongs in the addon, in a fixed order.
///
/// Files named `*_ph.cpp` are left out. They are stand-ins, for building LibRaw without the files
/// they are named after.
fn cpp_files(folder: &Path) -> Vec<PathBuf> {
  let mut files = Vec::new();
  for entry in fs::read_dir(folder).expect("LibRaw's source is in vendor/LibRaw") {
    let path = entry.expect("LibRaw's source can be read").path();
    if path.is_dir() {
      files.extend(cpp_files(&path));
    } else if is_cpp_file(&path) && !is_stand_in(&path) {
      files.push(path);
    }
  }
  files.sort();
  files
}

fn is_cpp_file(path: &Path) -> bool {
  path.extension().is_some_and(|extension| extension == "cpp")
}

fn is_stand_in(path: &Path) -> bool {
  path
    .file_stem()
    .is_some_and(|name| name.to_string_lossy().ends_with("_ph"))
}

/// The header folders a crate that compiles a C library names in `variable`.
fn include_folders(variable: &str) -> Vec<PathBuf> {
  let folders = env::var_os(variable).unwrap_or_else(|| panic!("{variable} is not set"));
  env::split_paths(&folders).collect()
}
