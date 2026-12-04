#pragma once

// Independent instrumentation: this header never changes render admission,
// target selection, EGL ownership, GL error handling or resource lifetime.
// The same counters can therefore observe the frozen failing implementation.
#include <array>
#include <cstdint>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>

namespace hjgame {

enum class GraphicsResource : size_t { BUFFER, TEXTURE, RENDERBUFFER, FRAMEBUFFER, WINDOW_SURFACE, CONTROL_SURFACE, DEFAULT_SURFACE, CONTEXT, COUNT };

struct GraphicsCounts final {
    uint64_t created{0};
    uint64_t destroyed{0};
    uint64_t live{0};
    uint64_t logicalBytes{0};
};

class GraphicsObserver final {
public:
    using Sink = void (*)(const std::string&);
    static void setSink(Sink sink) { std::lock_guard<std::mutex> lock(mutex()); state().sink = sink; }
    static uint64_t currentEpoch() { std::lock_guard<std::mutex> lock(mutex()); return state().current; }

    static uint64_t beginDevice(const void* context) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto epoch = ++state().sequence;
        state().current = epoch;
        state().contexts[context] = epoch;
        state().devices.emplace(epoch, DeviceCounts{});
        emitLocked("device_created", epoch);
        return epoch;
    }

    static uint64_t epochForContext(const void* context) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().contexts.find(context);
        return found == state().contexts.end() ? 0 : found->second;
    }

    static void queueStarted() {
        std::lock_guard<std::mutex> lock(mutex());
        state().devices[state().current].consumerStarted = true;
        emitLocked("consumer_started", state().current);
    }

    static void contextDestroyed(const void* context) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().contexts.find(context);
        if (found == state().contexts.end()) return;
        state().devices[found->second].contextDestroyed = true;
        emitLocked("context_destroyed", found->second);
        state().contexts.erase(found);
    }

    static void queueJoined(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        state().devices[epoch].consumerJoined = true;
        emitLocked("consumer_joined", epoch);
        // Retained historical records are counters, never native handles.
        // A balanced old generation can be discarded once its snapshot exists.
        for (auto old = state().devices.begin(); old != state().devices.end();) {
            if (old->first != state().current && balanced(old->second) && old->second.consumerJoined) old = state().devices.erase(old);
            else ++old;
        }
    }

    static void created(GraphicsResource kind, const void* object, uint64_t bytes = 0, uint64_t epoch = 0) {
        if (!object) return;
        std::lock_guard<std::mutex> lock(mutex());
        if (!epoch) epoch = state().current;
        const ObjectKey key{object, kind};
        const auto previous = state().objects.find(key);
        if (previous != state().objects.end()) {
            ++state().devices[epoch].duplicateCreates;
            emitLocked("duplicate_resource_create", epoch);
            return;
        }
        state().objects.emplace(key, ObjectCount{epoch, bytes});
        auto& count = state().devices[epoch].resources[static_cast<size_t>(kind)];
        ++count.created; ++count.live; count.logicalBytes += bytes;
    }

    static void resized(GraphicsResource kind, const void* object, uint64_t bytes) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().objects.find({object, kind});
        if (found == state().objects.end()) return;
        auto& count = state().devices[found->second.epoch].resources[static_cast<size_t>(kind)];
        count.logicalBytes = count.logicalBytes - found->second.bytes + bytes;
        found->second.bytes = bytes;
    }

    static void destroyed(GraphicsResource kind, const void* object) {
        if (!object) return;
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().objects.find({object, kind});
        if (found == state().objects.end()) return;
        auto& count = state().devices[found->second.epoch].resources[static_cast<size_t>(kind)];
        ++count.destroyed; --count.live; count.logicalBytes -= found->second.bytes;
        state().objects.erase(found);
    }

    static uint64_t submitFrame() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto frame = ++state().frameSequence;
        state().devices[state().current].submitted = frame;
        return frame;
    }
    static void completed(uint64_t frame, uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        const bool first = state().devices[epoch].completed == 0;
        state().devices[epoch].completed = frame;
        if (first || frame % 120 == 0) emitLocked(first ? "first_consumer_frame" : "consumer_frame_sample", epoch);
    }
    static void observe(const char* phase, uint64_t epoch = 0) {
        std::lock_guard<std::mutex> lock(mutex());
        emitLocked(phase, epoch ? epoch : state().current);
    }
    static void glError(uint32_t value, const char* operation, uint32_t sourceLine) {
        std::lock_guard<std::mutex> lock(mutex());
        std::ostringstream message;
        const std::string call(operation);
        std::string name;
        for (char c : call) { if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_') name += c; else break; }
        message << "{\"phase\":\"gl_error\",\"deviceEpoch\":" << state().current
                << ",\"errorEnum\":" << value << ",\"operation\":\"" << name
                << "\",\"sourceLine\":" << sourceLine << '}';
        if (state().sink) state().sink(message.str());
        emitLocked("gl_error_resources", state().current);
    }
    static bool retiredBalanced(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().devices.find(epoch);
        return found != state().devices.end() && found->second.contextDestroyed && found->second.consumerJoined && balanced(found->second);
    }
    static std::string snapshot(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        return snapshotLocked("snapshot", epoch);
    }

private:
    struct ObjectKey {
        const void* object;
        GraphicsResource kind;
        bool operator==(const ObjectKey& other) const { return object == other.object && kind == other.kind; }
    };
    struct ObjectHash { size_t operator()(const ObjectKey& key) const { return std::hash<const void*>{}(key.object) ^ (static_cast<size_t>(key.kind) << 1U); } };
    struct ObjectCount { uint64_t epoch; uint64_t bytes; };
    struct DeviceCounts {
        std::array<GraphicsCounts, static_cast<size_t>(GraphicsResource::COUNT)> resources{};
        uint64_t submitted{0}; uint64_t completed{0}; uint64_t duplicateCreates{0};
        bool consumerStarted{false}; bool consumerJoined{false}; bool contextDestroyed{false};
    };
    struct State {
        uint64_t sequence{0}; uint64_t current{0}; uint64_t frameSequence{0}; Sink sink{nullptr};
        std::unordered_map<const void*, uint64_t> contexts;
        std::unordered_map<uint64_t, DeviceCounts> devices;
        std::unordered_map<ObjectKey, ObjectCount, ObjectHash> objects;
    };
    static std::mutex& mutex() { static std::mutex value; return value; }
    static State& state() { static State value; return value; }
    static bool balanced(const DeviceCounts& device) {
        for (const auto& count : device.resources) if (count.live || count.logicalBytes || count.created != count.destroyed) return false;
        return device.submitted == device.completed && !device.duplicateCreates;
    }
    static std::string snapshotLocked(const char* phase, uint64_t epoch) {
        static const char* names[]{"buffer", "texture", "renderbuffer", "framebuffer", "windowSurface", "controlSurface", "defaultSurface", "context"};
        const auto found = state().devices.find(epoch);
        if (found == state().devices.end()) return "{}";
        const auto& device = found->second;
        std::ostringstream result;
        result << "{\"phase\":\"" << phase << "\",\"deviceEpoch\":" << epoch
               << ",\"frameSubmitted\":" << device.submitted << ",\"frameCompleted\":" << device.completed
               << ",\"consumerJoined\":" << (device.consumerJoined ? "true" : "false")
               << ",\"contextDestroyed\":" << (device.contextDestroyed ? "true" : "false")
               << ",\"driverGraphicsAvailable\":false,\"logicalResourceCounters\":true,\"resources\":{";
        for (size_t i = 0; i < device.resources.size(); ++i) {
            if (i) result << ',';
            const auto& count = device.resources[i];
            result << '"' << names[i] << "\":{\"created\":" << count.created << ",\"destroyed\":" << count.destroyed
                   << ",\"live\":" << count.live << ",\"logicalBytes\":" << count.logicalBytes << '}';
        }
        result << "}}";
        return result.str();
    }
    static void emitLocked(const char* phase, uint64_t epoch) { if (state().sink) state().sink(snapshotLocked(phase, epoch)); }
};

} // namespace hjgame
