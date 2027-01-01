// The few calls the Rust code makes into LibRaw, as plain C functions. LibRaw's settings are fields
// of large C++ structs that change between its versions, so they are set here, where the compiler
// knows their layout, rather than from Rust. `raw_photo.rs` is the only caller.
//
// Each function that can fail gives LibRaw's error code, 0 when it worked.

#include "libraw/libraw.h"

#include <algorithm>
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
// A camera's own JPEG that keeps this much of the sensor's width and height shows all of the camera's
// frame, rather than a part cut out of it.
constexpr float SMALLEST_FULL_PREVIEW = 0.97F;
// LibRaw marks a place it doesn't know with the largest number that fits.
constexpr unsigned UNKNOWN_PLACE = 0xFFFF;
// Above this, `filters` describes a sensor with a pattern of 2 × 2 colors, as nearly all have.
constexpr unsigned SPECIAL_FILTERS = 1000;
// A white level lower than this part of the sensor's range is a misread one, and is ignored.
constexpr float LOWEST_WHITE = 0.5F;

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

// Shows the same frame as the camera and Lightroom do. Files that don't record it, such as those of
// older Nikons, have a JPEG of the same size inside, which lies in the middle of the sensor.
void crop_to_camera_frame(LibRaw &raw) {
  auto &sizes = raw.imgdata.sizes;
  const auto &previews = raw.imgdata.thumbs_list;
  const int largest = largest_jpeg(previews);
  auto &frame = sizes.raw_inset_crops[0];
  if (frame.cleft == UNKNOWN_PLACE && raw.imgdata.idata.filters > SPECIAL_FILTERS && largest >= 0) {
    const auto &preview = previews.thumblist[largest];
    const auto fits = [](unsigned edge, unsigned sensor_edge) {
      return edge <= sensor_edge && edge >= sensor_edge * SMALLEST_FULL_PREVIEW;
    };
    if (fits(preview.twidth, sizes.width) && fits(preview.theight, sizes.height)) {
      // Cameras cut the same number of pixels from the left and the top, and may leave more at the
      // right. An even number, as the colors of the sensor's filters repeat every two.
      const unsigned spare =
          std::min(sizes.width - preview.twidth, sizes.height - preview.theight);
      const unsigned margin = spare / 4 * 2;
      frame.cleft = sizes.left_margin + margin;
      frame.ctop = sizes.top_margin + margin;
      frame.cwidth = preview.twidth;
      frame.cheight = preview.theight;
    }
  }
  raw.adjust_to_raw_inset_crop(CAMERA_FRAME, SMALLEST_CAMERA_FRAME);
}

// The number the sensor gives at its brightest, above black, as the file records it or LibRaw works
// it out for the camera's settings. 0 when neither is known, and LibRaw's number for the camera's
// model holds.
int recorded_white_level(const libraw_colordata_t &color) {
  const unsigned black = color.black + *std::min_element(color.cblack, color.cblack + 4);
  const long white = *std::min_element(color.linear_max, color.linear_max + 4);
  const bool is_plausible = white < color.maximum && white > color.maximum * LOWEST_WHITE;
  return is_plausible ? static_cast<int>(white - black) : 0;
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

// Gives the matrix from the sensor's colors to linear sRGB, row after row, and what the sensor records
// of a white card in the light the camera set its white balance for. False when the file doesn't record
// that light. Call it before `prism_libraw_develop`, which overwrites what this reads.
bool prism_libraw_sensor_colors(const LibRaw *raw, float *to_linear_srgb, float *white_card) {
  const auto &color = raw->imgdata.color;
  for (int channel = 0; channel < 3; channel++) {
    if (!(color.cam_mul[channel] > 0)) {
      return false;
    }
    // `cam_mul` holds what the camera multiplied each channel by to make the card grey.
    white_card[channel] = 1 / color.cam_mul[channel];
    for (int row = 0; row < 3; row++) {
      to_linear_srgb[row * 3 + channel] = color.rgb_cam[row][channel] * color.pre_mul[channel];
    }
  }
  return true;
}

// How many stops to brighten the photo by, as its file asks for. DNGs have a field for it. Other files
// ask for it when the camera was set to keep more of the highlights, as with Canon's Highlight Tone
// Priority: it takes the photo too dark, and expects it to be brightened again.
float prism_libraw_baseline_exposure(const LibRaw *raw) {
  const auto &photo = raw->imgdata;
  if (photo.idata.dng_version == 0) {
    return -photo.makernotes.common.ExposureCalibrationShift;
  }
  const float recorded = photo.color.dng_levels.baseline_exposure;
  // LibRaw has -999 for a DNG without the field.
  return recorded > -100 ? recorded : 0;
}

// How to turn the photo upright, as the number EXIF has for it.
int prism_libraw_orientation(const LibRaw *raw) {
  // LibRaw's `flip` is a number of its own, or an angle in some files.
  const int flip = raw->imgdata.sizes.flip;
  switch (((flip % 360) + 360) % 360) {
  case 1:
    return 2;
  case 2:
    return 4;
  case 3:
  case 180:
    return 3;
  case 4:
    return 5;
  case 5:
  case 270:
    return 8;
  case 6:
  case 90:
    return 6;
  case 7:
    return 7;
  default:
    return 1;
  }
}

// Turns the sensor's data into an image in linear ProPhoto RGB with 16 bits a channel, and gives its
// size, for `prism_libraw_copy_pixels` to copy. The image lies as the sensor did, not upright.
int prism_libraw_develop(LibRaw *raw, bool half_size, uint32_t *width, uint32_t *height,
                         uint32_t *channels) {
  return without_exceptions([&]() -> int {
    crop_to_camera_frame(*raw);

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
    // It would also take the brightest pixel of each photo for white, if that is nearly as bright.
    settings.adjust_maximum_thr = 0;
    // No turning.
    settings.user_flip = 0;

    int error = raw->unpack();
    settings.user_sat = recorded_white_level(raw->imgdata.color);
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
