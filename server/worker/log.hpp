#pragma once

#include "deployment_environment.hpp"

#include <chrono>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <mutex>
#include <string>
#include <unistd.h>

namespace billiards::compute::diag {
inline void field(std::string &line, const char *key, const std::string &value) {
  line += ",\"";
  line += key;
  line += "\":\"";
  for (unsigned char ch : value) {
    if (ch == '"' || ch == '\\') {
      line += '\\';
      line += static_cast<char>(ch);
    } else if (ch < 0x20) {
      char escaped[7];
      std::snprintf(escaped, sizeof(escaped), "\\u%04x", ch);
      line += escaped;
    } else {
      line += static_cast<char>(ch);
    }
  }
  line += '"';
}

inline std::string utc() {
  const auto now = std::chrono::system_clock::now();
  const auto secs = std::chrono::system_clock::to_time_t(now);
  std::tm parts{};
  gmtime_r(&secs, &parts);
  char buffer[40];
  std::strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &parts);
  return buffer;
}

inline const char *env(const char *name) {
  const char *value = std::getenv(name);
  return value ? value : "";
}

inline unsigned successSamplePercent() {
  static const unsigned percent = [] {
    const unsigned fallback = std::string(env(environmentKey)) == "prod" ? 1U : 100U;
    const char *value = env("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT");
    if (!*value) return fallback;
    unsigned parsed = 0;
    for (; *value; ++value) {
      if (*value < '0' || *value > '9') return fallback;
      parsed = parsed * 10U + static_cast<unsigned>(*value - '0');
      if (parsed > 100U) return fallback;
    }
    return parsed >= 1U ? parsed : fallback;
  }();
  return percent;
}

// Keep this FNV-1a decision identical to Go's diaglog.sampled.
inline bool sampled(const std::string &key, unsigned percent) {
  if (key.empty() || percent >= 100U) return true;
  std::uint32_t hash = 2166136261U;
  for (unsigned char ch : key) {
    hash ^= static_cast<std::uint32_t>(ch);
    hash *= 16777619U;
  }
  return hash % 100U < percent;
}

inline void writeStdout(const char *data, size_t size) {
  size_t offset = 0;
  while (offset < size) {
    const ssize_t written = ::write(STDOUT_FILENO, data + offset, size - offset);
    if (written > 0) {
      offset += static_cast<size_t>(written);
    } else if (written < 0 && errno == EINTR) {
      continue;
    } else {
      return; // Logging failure must not fail the RPC.
    }
  }
}

class Line {
  std::string data_;
public:
  explicit Line(const char *event, const char *level = "INFO") : data_("{\"schema\":1") {
    field(data_, "ts", utc());
    field(data_, "level", level);
    field(data_, "service", "billiards-worker");
    field(data_, "event", event);
    if (*env(environmentKey)) field(data_, "environment", env(environmentKey));
    if (*env("BILLIARDS_BUILD_SHA")) field(data_, "buildSha", env("BILLIARDS_BUILD_SHA"));
    if (*env("POD_UID")) field(data_, "podUid", env("POD_UID"));
    if (*env("HOSTNAME")) field(data_, "podName", env("HOSTNAME"));
  }
  void add(const char *key, const std::string &value) { if (!value.empty()) field(data_, key, value); }
  void number(const char *key, double value) {
    data_ += ",\"";
    data_ += key;
    data_ += "\":";
    data_ += std::to_string(value);
  }
  void integer(const char *key, unsigned long long value) {
    data_ += ",\"";
    data_ += key;
    data_ += "\":";
    data_ += std::to_string(value);
  }
  void emit() {
    data_ += "}\n";
    static std::mutex mutex;
    std::lock_guard<std::mutex> lock(mutex);
    // Short lines normally need one write; retry interrupted or partial writes.
    writeStdout(data_.data(), data_.size());
  }
};
} // namespace billiards::compute::diag
