// Freestanding Wasm builds can still emit memset for aggregate initialization.
extern "C" void *memset(void *destination, int value, __SIZE_TYPE__ count) {
    auto *bytes = static_cast<volatile unsigned char *>(destination);
    while (count-- != 0) *bytes++ = static_cast<unsigned char>(value);
    return destination;
}
