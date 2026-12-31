// The few calls the Rust code makes into LibRaw, as plain C functions. LibRaw's settings are fields
// of large C++ structs that change between its versions, so they are set here, where the compiler
// knows their layout, rather than from Rust. `raw_photo.rs` is the only caller.
//
// Each function that can fail gives LibRaw's error code, 0 when it worked.

#include "libraw/libraw.h"

#include <cstddef>
#include <cstdint>
#include <new>

namespace {

// LibRaw's number for ProPhoto RGB's primaries, as its `output_color`. They are those of
// `working_space.rs`.
constexpr int PRO_PHOTO_RGB = 4;
// The power and the steepness at black of LibRaw's output curve. Both 1 keep the light linear.
constexpr double LINEAR = 1;

// The first of LibRaw's inset crops: the frame the camera and Lightroom show, which leaves out the
// sensor's outermost pixels. The other is the aspect ratio picked in the camera.
constexpr unsigned CAMERA_FRAME = 1;
// A camera frame smaller than this part of the sensor is a misread one, and is ignored. LibRaw's
// own default.
constexpr float SMALLEST_CAMERA_FRAME = 0.55F;

// Runs `step`, turning an exception into an error code, as none may cross into Rust.
template <typename Step> int without_exceptions(Step step) {
  try {
    return step();
  } catch (const std::bad_alloc &) {
    return LIBRAW_UNSUFFICIENT_MEMORY;
  } catch (...) {
    return LIBRAW_UNSPECIFIED_ERROR;
  }
}

// The place of the largest embedded JPEG in LibRaw's list, or -1. Compared by their bytes, as some
// cameras don't record their dimensions.
int largest_jpeg(const libraw_thumbnail_list_t &previews) {
  int largest = -1;
  for (int index = 0; index < previews.thumbcount; index++) {
    const auto &preview = previews.thumblist[index];
    if (preview.tformat != LIBRAW_INTERNAL_THUMBNAIL_JPEG) {
      continue;
    }
    if (largest < 0 || preview.tlength > previews.thumblist[largest].tlength) {
      largest = index;
    }
  }
  return largest;
}

} // namespace

extern "C" {

// Opens the RAW file in `bytes`, which must outlive what it returns. Null, with `error` set, when
// LibRaw can't read it.
LibRaw *prism_libraw_open(const uint8_t *bytes, size_t length, int *error) {
  LibRaw *raw = nullptr;
  *error = without_exceptions([&] {
    raw = new LibRaw();
    return raw->open_buffer(bytes, length);
  });
  if (*error != LIBRAW_SUCCESS) {
    delete raw;
    return nullptr;
  }
  return raw;
}

void prism_libraw_close(LibRaw *raw) { delete raw; }

const char *prism_libraw_error_message(int error) { return LibRaw::strerror(error); }

// Reads the largest embedded JPEG. `preview` owns the bytes at `jpeg` and goes back to
// `prism_libraw_free_preview`; it is null when the file has no JPEG.
int prism_libraw_read_preview(LibRaw *raw, libraw_processed_image_t **preview,
                              const uint8_t **jpeg, size_t *length) {
  *preview = nullptr;
  return without_exceptions([&]() -> int {
    const int index = largest_jpeg(raw->imgdata.thumbs_list);
    if (index < 0) {
      return LIBRAW_SUCCESS;
    }
    int error = raw->unpack_thumb_ex(index);
    if (error == LIBRAW_NO_THUMBNAIL || error == LIBRAW_UNSUPPORTED_THUMBNAIL) {
      return LIBRAW_SUCCESS;
    }
    if (error != LIBRAW_SUCCESS) {
      return error;
    }
    // Adds the photo's orientation to a JPEG that has no EXIF of its own.
    libraw_processed_image_t *read = raw->dcraw_make_mem_thumb(&error);
    if (read == nullptr) {
      return error;
    }
    // Canon's HDR photos list an H.265 preview as if it were a JPEG.
    if (read->type != LIBRAW_IMAGE_JPEG) {
      LibRaw::dcraw_clear_mem(read);
      return LIBRAW_SUCCESS;
    }
    *preview = read;
    *jpeg = read->data;
    *length = read->data_size;
    return LIBRAW_SUCCESS;
  });
}

void prism_libraw_free_preview(libraw_processed_image_t *preview) {
  LibRaw::dcraw_clear_mem(preview);
}

// Gives the color, in linear sRGB, of the light the camera set its white balance for. False when the
// file doesn't record one. Call it before `prism_libraw_develop`, which overwrites what this reads.
bool prism_libraw_as_shot_white(const LibRaw *raw, float *linear_srgb) {
  const auto &color = raw->imgdata.color;
  // `cam_mul` holds what the camera multiplied each channel by to make that light grey, so the
  // light itself is one over it. `pre_mul` and `rgb_cam` then turn it from the sensor's colors to
  // sRGB, as they do for the photo.
  for (int row = 0; row < 3; row++) {
    linear_srgb[row] = 0;
    for (int channel = 0; channel < 3; channel++) {
      if (!(color.cam_mul[channel] > 0)) {
        return false;
      }
      linear_srgb[row] +=
          color.rgb_cam[row][channel] * color.pre_mul[channel] / color.cam_mul[channel];
    }
  }
  return true;
}

// Turns the sensor's data into an upright image in linear ProPhoto RGB with 16 bits a channel, and
// gives its size, for `prism_libraw_copy_pixels` to copy.
int prism_libraw_develop(LibRaw *raw, bool half_size, uint32_t *width, uint32_t *height,
                         uint32_t *channels) {
  return without_exceptions([&]() -> int {
    raw->adjust_to_raw_inset_crop(CAMERA_FRAME, SMALLEST_CAMERA_FRAME);

    auto &settings = raw->imgdata.params;
    settings.half_size = half_size ? 1 : 0;
    settings.output_bps = 16;
    settings.output_color = PRO_PHOTO_RGB;
    settings.gamm[0] = LINEAR;
    settings.gamm[1] = LINEAR;
    settings.use_camera_wb = 1;
    // LibRaw otherwise brightens each photo by its own histogram, which would shift the starting
    // point of every exposure setting.
    settings.no_auto_bright = 1;

    int error = raw->unpack();
    if (error == LIBRAW_SUCCESS) {
      error = raw->dcraw_process();
    }
    if (error != LIBRAW_SUCCESS) {
      return error;
    }
    int columns = 0;
    int rows = 0;
    int colors = 0;
    int bits = 0;
    raw->get_mem_image_format(&columns, &rows, &colors, &bits);
    *width = static_cast<uint32_t>(columns);
    *height = static_cast<uint32_t>(rows);
    *channels = static_cast<uint32_t>(colors);
    return LIBRAW_SUCCESS;
  });
}

// Copies the developed image to `pixels`, row after row, with `row_bytes` bytes in each.
int prism_libraw_copy_pixels(LibRaw *raw, uint16_t *pixels, size_t row_bytes) {
  return without_exceptions(
      [&] { return raw->copy_mem_image(pixels, static_cast<int>(row_bytes), 0); });
}

} // extern "C"
