// The few calls the Rust code makes into LibRaw, as plain C functions. LibRaw's settings are fields
// of large C++ structs that change between its versions, so they are set here, where the compiler
// knows their layout, rather than from Rust. `raw_photo.rs` is the only caller.
//
// Each function that can fail gives LibRaw's error code, 0 when it worked.

#include "libraw/libraw.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <mutex>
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
// How far from square pixels can be and still count as it.
constexpr double SQUARE_TOLERANCE = 1e-4;
// The colors `COLOR` gives for a pixel's filter. The green filters of every other row can have a number
// of their own, as they let through slightly different light in some cameras.
constexpr int RED = 0;
constexpr int GREEN = 1;
constexpr int BLUE = 2;
constexpr int OTHER_GREEN = 3;

// Does one part of some work, the one with this number.
using Task = void (*)(void *work, uint32_t number);
// Does the parts numbered from 0 to `count` of some work, several at once, and waits for all of them.
using RunOnThreads = void (*)(Task task, void *work, uint32_t count);

// The file's bytes, for several threads to read. LibRaw takes the lock from looking up a place in them
// until it has read there.
class SharedBytes : public LibRaw_buffer_datastream {
public:
  using LibRaw_buffer_datastream::LibRaw_buffer_datastream;

  int lock() override {
    turn.lock();
    return 1;
  }

  void unlock() override { turn.unlock(); }

private:
  std::mutex turn;
};

// LibRaw with an open file.
class RawFile : public LibRaw {
public:
  // `bytes` must outlive this.
  RawFile(const uint8_t *bytes, size_t length, RunOnThreads run_on_threads)
      : bytes(bytes, length), run_on_threads(run_on_threads) {}

  int open() { return bytes.valid() ? open_datastream(&bytes) : LIBRAW_IO_ERROR; }

  // Reads the numbers the sensor recorded.
  int read_sensor() {
    const int error = unpack();
    return error == LIBRAW_SUCCESS && is_damaged ? LIBRAW_DATA_ERROR : error;
  }

  // Whether `dcraw_process` does something to this camera's numbers that no other camera needs, such as
  // turning a sensor that was built at an angle, or filling in pixels that recorded nothing.
  bool needs_special_care() {
    const auto &output = libraw_internal_data.internal_output_params;
    return is_fuji_rotated() || is_phaseone_compressed() || is_canon_600() || output.zero_is_bad ||
           output.raw_color;
  }

protected:
  // Canon's CR3 files hold the pixels behind each of the four filters apart. LibRaw reads one after the
  // other, and leaves it to programs to read them at once. That takes 50 ms rather than 190 for 24
  // megapixels on an M3 Mac.
  void crxLoadDecodeLoop(void *image, int plane_count) override {
    struct Work {
      RawFile &file;
      void *image;
    } work{*this, image};
    run_on_threads(
        [](void *started, uint32_t plane) {
          const auto &[file, image] = *static_cast<Work *>(started);
          try {
            if (file.crxDecodePlane(image, plane) != 0) {
              file.is_damaged = true;
            }
          } catch (...) {
            file.is_damaged = true;
          }
        },
        &work, static_cast<uint32_t>(plane_count));
  }

private:
  SharedBytes bytes;
  RunOnThreads run_on_threads;
  // Whether part of the file couldn't be read.
  std::atomic<bool> is_damaged{false};
};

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

// Shows the same frame as the camera and Lightroom do. Only for a file whose sensor was read: many of
// LibRaw's decoders stop at the frame's height, counted from the sensor's top rather than the frame's. So
// cropping first would leave the frame's last rows unread, holding whatever was in memory.
//
// Files that don't record it, such as those of older Nikons, have a JPEG of the same size inside, which
// lies in the middle of the sensor.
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

// What LibRaw adds to a channel's black level at a place on the sensor, from a small table it repeats
// over all of it. Most cameras have none.
unsigned local_black(const libraw_colordata_t &color, unsigned row, unsigned column) {
  const unsigned rows = color.cblack[4];
  const unsigned columns = color.cblack[5];
  return rows && columns ? color.cblack[6 + row % rows * columns + column % columns] : 0;
}

// How much higher a channel's black level is than the lowest of them. LibRaw often measures them as the
// mean of a few pixels that no light reaches, and rounds that down. So two channels with the same level can
// come out one step apart, which would tint the shadows. One step therefore counts as none.
unsigned extra_black(const libraw_colordata_t &color, int channel) {
  return color.cblack[channel] > 1 ? color.cblack[channel] : 0;
}

// The lowest number that stands for black.
unsigned lowest_black(const libraw_colordata_t &color) {
  const unsigned table_size = color.cblack[4] * color.cblack[5];
  const unsigned *const table = color.cblack + 6;
  const unsigned lowest_in_table = table_size ? *std::min_element(table, table + table_size) : 0;
  return color.black + *std::min_element(color.cblack, color.cblack + 4) + lowest_in_table;
}

// The number the sensor gives at its brightest, above black, as the file records it or LibRaw works
// it out for the camera's settings. 0 when neither is known, and LibRaw's number for the camera's
// model holds.
int recorded_white_level(const libraw_colordata_t &color) {
  const long white = *std::min_element(color.linear_max, color.linear_max + 4);
  const bool is_plausible = white < color.maximum && white > color.maximum * LOWEST_WHITE;
  return is_plausible ? static_cast<int>(white) - static_cast<int>(lowest_black(color)) : 0;
}

// The same, with LibRaw's number where the file has none.
int white_level(const libraw_colordata_t &color) {
  const int recorded = recorded_white_level(color);
  return recorded > 0 ? recorded
                      : static_cast<int>(color.maximum) - static_cast<int>(lowest_black(color));
}

// What a sensor with a Bayer pattern recorded: one number a pixel, behind filters that repeat every 2 × 2
// pixels. The lists of four are for those pixels: top left, top right, bottom left and bottom right.
// `raw_photo.rs` declares the same fields.
struct BayerMosaic {
  // The frame's top left pixel. LibRaw owns it, and the rest of the sensor lies around it.
  const uint16_t *values;
  // How many numbers further the row below starts.
  size_t stride;
  uint32_t width;
  uint32_t height;
  // The color each filter lets through: 0 for red, 1 for green and 2 for blue.
  uint32_t filters[4];
  // The number that stands for black.
  float black[4];
  // How far above black the brightest number is.
  float white;
  // What the camera's white balance multiplies each by. The least is 1.
  float white_balance[4];
  // From the sensor's colors, with that white balance, to linear ProPhoto RGB, row after row.
  float to_pro_photo[9];
};

// Whether the sensor has one red, one blue and two green filters, with the greens at opposite corners, in
// every 2 × 2 pixels.
bool has_bayer_filters(RawFile &raw) {
  const unsigned filters = raw.imgdata.idata.filters;
  // LibRaw describes 8 rows, of 4 bits each.
  const bool repeats_every_two_rows = filters == (filters & 0xFF) * 0x01010101U;
  const auto is_green = [&](int row, int column) {
    const int color = raw.COLOR(row, column);
    return color == GREEN || color == OTHER_GREEN;
  };
  const auto are_red_and_blue = [](int one, int other) {
    return (one == RED && other == BLUE) || (one == BLUE && other == RED);
  };
  return filters > SPECIAL_FILTERS && repeats_every_two_rows &&
         ((is_green(0, 0) && is_green(1, 1) && are_red_and_blue(raw.COLOR(0, 1), raw.COLOR(1, 0))) ||
          (is_green(0, 1) && is_green(1, 0) && are_red_and_blue(raw.COLOR(0, 0), raw.COLOR(1, 1))));
}

// Whether the numbers need only what the fields of `BayerMosaic` say to become colors, as those of nearly
// all cameras do.
bool is_plain_bayer(RawFile &raw) {
  const auto &photo = raw.imgdata;
  const auto &sizes = photo.sizes;
  const auto &color = photo.color;
  const auto &sensor = photo.rawdata;
  const bool has_one_number_a_pixel =
      sensor.raw_image != nullptr && sensor.float_image == nullptr &&
      sensor.color3_image == nullptr && sensor.color4_image == nullptr;
  const bool is_frame_on_sensor = sizes.left_margin + sizes.width <= sizes.raw_width &&
                                  sizes.top_margin + sizes.height <= sizes.raw_height &&
                                  sizes.width >= 4 && sizes.height >= 4;
  // A few old cameras recorded a white patch to take the white balance from.
  const bool has_white_patch = std::any_of(&color.white[0][0], &color.white[0][0] + 64,
                                           [](unsigned short value) { return value != 0; });
  return has_one_number_a_pixel && photo.idata.colors == 3 && photo.idata.is_foveon == 0 &&
         has_bayer_filters(raw) && is_frame_on_sensor &&
         std::abs(sizes.pixel_aspect - 1.0) < SQUARE_TOLERANCE && color.cblack[4] <= 2 &&
         color.cblack[5] <= 2 && !has_white_patch && !color.as_shot_wb_applied &&
         !raw.needs_special_care();
}

// Whether every number is finite, as damaged metadata can hold anything.
template <size_t Count> bool all_finite(const float (&values)[Count]) {
  return std::all_of(values, values + Count, [](float value) { return std::isfinite(value); });
}

// Reads the camera's white balance, scaled as `dcraw_process` does: so that the channel it multiplies least
// stays as it is. False when the file has none.
bool read_white_balance(const libraw_colordata_t &color, const uint32_t (&channels)[4],
                        float (&white_balance)[4]) {
  for (int pixel = 0; pixel < 4; pixel++) {
    const float recorded = color.cam_mul[channels[pixel]];
    // Many files have no number of their own for the second green.
    const bool is_shared = channels[pixel] == OTHER_GREEN && recorded == 0;
    white_balance[pixel] = is_shared ? color.cam_mul[GREEN] : recorded;
  }
  const float least = *std::min_element(white_balance, white_balance + 4);
  if (!all_finite(white_balance) || !(least > 0)) {
    return false;
  }
  for (float &multiplier : white_balance) {
    multiplier /= least;
  }
  return true;
}

} // namespace

extern "C" {

// Opens the RAW file in `bytes`, which must outlive what it returns. Null, with `error` set, when
// LibRaw can't read it. `run_on_threads` does the work that can be split up.
RawFile *prism_libraw_open(const uint8_t *bytes, size_t length, RunOnThreads run_on_threads,
                           int *error) {
  RawFile *raw = nullptr;
  *error = without_exceptions([&] {
    raw = new RawFile(bytes, length, run_on_threads);
    return raw->open();
  });
  if (*error != LIBRAW_SUCCESS) {
    delete raw;
    return nullptr;
  }
  return raw;
}

void prism_libraw_close(RawFile *raw) { delete raw; }

const char *prism_libraw_error_message(int error) { return LibRaw::strerror(error); }

// Reads the largest embedded JPEG. `preview` owns the bytes at `jpeg` and goes back to
// `prism_libraw_free_preview`; it is null when the file has no JPEG.
int prism_libraw_read_preview(RawFile *raw, libraw_processed_image_t **preview,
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
bool prism_libraw_sensor_colors(const RawFile *raw, float *to_linear_srgb, float *white_card) {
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
float prism_libraw_baseline_exposure(const RawFile *raw) {
  const auto &photo = raw->imgdata;
  if (photo.idata.dng_version == 0) {
    return -photo.makernotes.common.ExposureCalibrationShift;
  }
  const float recorded = photo.color.dng_levels.baseline_exposure;
  // LibRaw has -999 for a DNG without the field.
  return recorded > -100 ? recorded : 0;
}

// How to turn the photo upright, as the number EXIF has for it.
int prism_libraw_orientation(const RawFile *raw) {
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

// Reads the sensor's data, for one of the two functions below.
int prism_libraw_unpack(RawFile *raw) {
  return without_exceptions([&]() -> int {
    const int error = raw->read_sensor();
    if (error == LIBRAW_SUCCESS) {
      crop_to_camera_frame(*raw);
    }
    return error;
  });
}

// Describes the sensor's data in `mosaic`, if it is from a sensor with a Bayer pattern that needs no
// special care. False for any other, which is for `prism_libraw_develop`.
bool prism_libraw_read_bayer(RawFile *raw, BayerMosaic *mosaic) {
  if (!is_plain_bayer(*raw)) {
    return false;
  }
  const auto &sizes = raw->imgdata.sizes;
  const auto &color = raw->imgdata.color;
  mosaic->stride = sizes.raw_pitch / sizeof(uint16_t);
  mosaic->values =
      raw->imgdata.rawdata.raw_image + sizes.top_margin * mosaic->stride + sizes.left_margin;
  mosaic->width = sizes.width;
  mosaic->height = sizes.height;
  mosaic->white = static_cast<float>(white_level(color));
  uint32_t channels[4];
  for (int pixel = 0; pixel < 4; pixel++) {
    const int row = pixel / 2;
    const int column = pixel % 2;
    const int channel = raw->COLOR(row, column);
    channels[pixel] = static_cast<uint32_t>(channel);
    mosaic->filters[pixel] = static_cast<uint32_t>(channel == OTHER_GREEN ? GREEN : channel);
    mosaic->black[pixel] =
        static_cast<float>(color.black + extra_black(color, channel) + local_black(color, row, column));
  }
  for (int to = 0; to < 3; to++) {
    for (int from = 0; from < 3; from++) {
      double sum = 0;
      for (int middle = 0; middle < 3; middle++) {
        sum += LibRaw_constants::prophoto_rgb[to][middle] * color.rgb_cam[middle][from];
      }
      mosaic->to_pro_photo[to * 3 + from] = static_cast<float>(sum);
    }
  }
  return mosaic->white > 0 && all_finite(mosaic->to_pro_photo) &&
         read_white_balance(color, channels, mosaic->white_balance);
}

// Has LibRaw turn the sensor's data into an image in linear ProPhoto RGB with 16 bits a channel, and gives
// its size, for `prism_libraw_copy_pixels` to copy. The image lies as the sensor did, not upright.
int prism_libraw_develop(RawFile *raw, bool half_size, uint32_t *width, uint32_t *height,
                         uint32_t *channels) {
  return without_exceptions([&]() -> int {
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

    settings.user_sat = recorded_white_level(raw->imgdata.color);
    const int error = raw->dcraw_process();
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
int prism_libraw_copy_pixels(RawFile *raw, uint16_t *pixels, size_t row_bytes) {
  return without_exceptions(
      [&] { return raw->copy_mem_image(pixels, static_cast<int>(row_bytes), 0); });
}

} // extern "C"
