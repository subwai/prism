use std::path::{Path, PathBuf};
use std::{env, fs};

const LIBRAW: &str = "vendor/LibRaw";
/// Written by `scripts/fetch-libraw.ts` once all of LibRaw's source is in place.
const LIBRAW_STAMP: &str = "vendor/LibRaw/.fetched";
/// Holds the compiled LibRaw static library and its headers so Rust and bridge edits skip
/// recompiling LibRaw. Cached across CI runs and ignored by Git.
const PREBUILT_ROOT: &str = "vendor/libraw-prebuilt";
const BRIDGE: &str = "src/libraw_bridge.cpp";
const FETCH_SCRIPT: &str = "scripts/fetch-libraw.ts";
const BUILD_SCRIPT: &str = "build.rs";
const MANIFEST: &str = "Cargo.toml";
const NATIVE_DEPS: &[&str] = &["libz-sys", "mozjpeg-sys"];

fn main() {
  napi_build::setup();
  println!("cargo:rerun-if-changed={BRIDGE}");
  println!("cargo:rerun-if-changed={FETCH_SCRIPT}");
  println!("cargo:rerun-if-changed={BUILD_SCRIPT}");
  println!("cargo:rerun-if-changed={MANIFEST}");

  let compiler = cc::Build::new().cpp(true).get_compiler();
  let target = env::var("TARGET").expect("Cargo sets TARGET");
  let profile = env::var("PROFILE").expect("Cargo sets PROFILE");
  let archive_name = libraw_archive_name(&compiler);
  let stamp = expected_stamp(&compiler, &target, &profile);

  let prebuilt_dir = Path::new(PREBUILT_ROOT).join(&target).join(&profile);
  let prebuilt_include = Path::new(PREBUILT_ROOT).join("include");
  let prebuilt_archive = prebuilt_dir.join(archive_name);
  let prebuilt_stamp = prebuilt_dir.join(".stamp");
  let has_prebuilt = is_prebuilt_valid(
    &prebuilt_include,
    &prebuilt_archive,
    &prebuilt_stamp,
    &stamp,
  );

  let include_root = if has_prebuilt {
    prebuilt_include.as_path()
  } else {
    assert!(
      Path::new(LIBRAW_STAMP).exists(),
      "LibRaw's source isn't in packages/photo-engine/vendor/LibRaw yet. \
       Fetch it with `pnpm -F @prism/photo-engine build`."
    );
    Path::new(LIBRAW)
  };

  // Compiled before `prism_libraw` so single-pass linkers (GNU ld on Linux) see the bridge's
  // references to LibRaw before the library that defines them.
  compile_bridge(include_root);

  if has_prebuilt {
    println!("cargo:rerun-if-changed={}", prebuilt_stamp.display());
    link_prebuilt_libraw(&prebuilt_dir, &compiler);
  } else {
    println!("cargo:rerun-if-changed={LIBRAW_STAMP}");
    compile_libraw();
    save_prebuilt_libraw(
      &prebuilt_include,
      &prebuilt_dir,
      archive_name,
      &prebuilt_stamp,
      &stamp,
    );
  }

  if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
    // LibRaw swaps bytes with Winsock's `ntohs`.
    println!("cargo:rustc-link-lib=ws2_32");
  }
}

/// Shared compiler setup for both LibRaw and the C++ bridge so their struct layouts and exception
/// handling always match.
fn new_cpp_build(include_root: &Path) -> cc::Build {
  let mut build = cc::Build::new();
  build
    .cpp(true)
    .std("c++17")
    .include(include_root)
    // On Windows, LibRaw is otherwise declared as a DLL's.
    .define("LIBRAW_NODLL", None)
    .define("USE_JPEG", None)
    .define("USE_ZLIB", None)
    // The list LibRaw otherwise keeps of the memory it takes for a CR3 file isn't safe to use from
    // several threads, which the bridge reads those with. Without it, LibRaw frees each piece itself.
    .define("LIBRAW_NO_CR3_MEMPOOL", None)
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
  build
}

/// Compiles the thin C++ bridge that Rust calls, apart from LibRaw so editing it stays instant.
fn compile_bridge(include_root: &Path) {
  let mut build = new_cpp_build(include_root);
  build.file(BRIDGE);
  build.compile("prism_libraw_bridge");
}

/// Compiles LibRaw from its fetched source into `prism_libraw`.
fn compile_libraw() {
  let mut build = new_cpp_build(Path::new(LIBRAW));
  build.files(cpp_files(&Path::new(LIBRAW).join("src")));
  build.compile("prism_libraw");
}

/// Links a prebuilt `prism_libraw` archive and the C++ runtime it needs after it.
fn link_prebuilt_libraw(archive_dir: &Path, compiler: &cc::Tool) {
  let absolute_dir = env::current_dir()
    .expect("current directory is readable")
    .join(archive_dir);
  println!("cargo:rustc-link-search=native={}", absolute_dir.display());
  println!("cargo:rustc-link-lib=static=prism_libraw");
  if !compiler.is_like_msvc() {
    // Emitted after `prism_libraw` so GNU ld resolves C++ runtime symbols used only by LibRaw.
    let stdlib = match env::var("CARGO_CFG_TARGET_OS").as_deref() {
      Ok("macos" | "ios") => "c++",
      _ => "stdc++",
    };
    println!("cargo:rustc-link-lib={stdlib}");
  }
}

/// Saves the freshly compiled `prism_libraw` archive and LibRaw's headers for later builds.
/// Writes the stamp file last so an interrupted copy is never treated as valid.
fn save_prebuilt_libraw(
  include_dir: &Path,
  archive_dir: &Path,
  archive_name: &str,
  stamp_path: &Path,
  stamp: &str,
) {
  let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
  let built_archive = out_dir.join(archive_name);
  fs::create_dir_all(archive_dir).expect("can create prebuilt LibRaw folder");
  copy_dir_all(
    &Path::new(LIBRAW).join("libraw"),
    &include_dir.join("libraw"),
  );
  copy_dir_all(
    &Path::new(LIBRAW).join("internal"),
    &include_dir.join("internal"),
  );
  fs::copy(&built_archive, archive_dir.join(archive_name))
    .expect("can copy compiled prism_libraw archive");
  fs::write(stamp_path, stamp).expect("can write prebuilt LibRaw stamp");
}

fn is_prebuilt_valid(
  include_dir: &Path,
  archive_path: &Path,
  stamp_path: &Path,
  expected: &str,
) -> bool {
  if !archive_path.exists()
    || !include_dir.join("libraw/libraw.h").exists()
    || !include_dir
      .join("internal/libraw_internal_funcs.h")
      .exists()
  {
    return false;
  }
  fs::read_to_string(stamp_path).ok().as_deref() == Some(expected)
}

fn libraw_archive_name(compiler: &cc::Tool) -> &'static str {
  if compiler.is_like_msvc() {
    "prism_libraw.lib"
  } else {
    "libprism_libraw.a"
  }
}

/// Describes everything that affects LibRaw's compiled bytes, without depending on pure-Rust
/// crates added to `Cargo.toml` or `Cargo.lock`.
fn expected_stamp(compiler: &cc::Tool, target: &str, profile: &str) -> String {
  let opt_level = env::var("OPT_LEVEL").unwrap_or_default();
  let source = libraw_source_hash();
  let compiler_id = compiler_version(compiler);
  format!(
    "source={source}\ntarget={target}\nprofile={profile}\nopt_level={opt_level}\ncompiler={compiler_id}\n"
  )
}

/// Matches `librawSourceHash()` in `scripts/libraw-cache.ts` so both agree when a cached LibRaw
/// archive matches the current build inputs.
fn libraw_source_hash() -> String {
  let fetch = read_normalized(FETCH_SCRIPT);
  let build = read_normalized(BUILD_SCRIPT);
  let deps = native_dependency_lines(&read_normalized(MANIFEST));
  let combined = format!("{fetch}\n---\n{build}\n---\n{deps}");
  format!("{:016x}", fnv1a_64(combined.as_bytes()))
}

fn read_normalized(path: &str) -> String {
  fs::read_to_string(path)
    .unwrap_or_else(|error| panic!("could not read {path}: {error}"))
    .replace("\r\n", "\n")
}

/// Extracts the pinned `libz-sys` and `mozjpeg-sys` lines whose headers LibRaw compiles against.
fn native_dependency_lines(manifest: &str) -> String {
  let mut lines: Vec<&str> = manifest
    .lines()
    .map(str::trim)
    .filter(|line| {
      NATIVE_DEPS.iter().any(|name| {
        line
          .strip_prefix(name)
          .is_some_and(|rest| rest.trim_start().starts_with('='))
      })
    })
    .collect();
  lines.sort();
  assert_eq!(
    lines.len(),
    NATIVE_DEPS.len(),
    "expected pinned {} lines in {MANIFEST}",
    NATIVE_DEPS.join(" and ")
  );
  lines.join("\n")
}

/// 64-bit FNV-1a hash, kept dependency-free so `build.rs` needs no hashing crate.
fn fnv1a_64(bytes: &[u8]) -> u64 {
  let mut hash: u64 = 0xcbf29ce484222325;
  for &byte in bytes {
    hash ^= u64::from(byte);
    hash = hash.wrapping_mul(0x100000001b3);
  }
  hash
}

fn compiler_version(compiler: &cc::Tool) -> String {
  // Run the compiler binary directly without `cc`'s default flags (such as MSVC's `/nologo`,
  // which suppresses the version banner).
  let mut command = std::process::Command::new(compiler.path());
  for (key, value) in compiler.get_envs() {
    command.env(key, value);
  }
  if !compiler.is_like_msvc() {
    command.arg("--version");
  }
  let output = command
    .output()
    .expect("C++ compiler can report its version");
  let text = if compiler.is_like_msvc() {
    String::from_utf8_lossy(&output.stderr)
  } else {
    String::from_utf8_lossy(&output.stdout)
  };
  text
    .lines()
    .map(str::trim)
    .find(|line| !line.is_empty())
    .unwrap_or("unknown")
    .to_owned()
}

fn copy_dir_all(source: &Path, destination: &Path) {
  fs::create_dir_all(destination).expect("can create prebuilt header folder");
  for entry in fs::read_dir(source).expect("can read LibRaw header folder") {
    let entry = entry.expect("can inspect LibRaw header entry");
    let from = entry.path();
    let to = destination.join(entry.file_name());
    if from.is_dir() {
      copy_dir_all(&from, &to);
    } else {
      fs::copy(&from, &to).expect("can copy LibRaw header");
    }
  }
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
