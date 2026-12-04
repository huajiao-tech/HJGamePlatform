#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include <native_window/external_window.h>

namespace hjgame {

// ArkUI API 14 fires native SurfaceCreated inside FireSurfaceInitEvent, before
// the ArkTS onLoad handler. The immutable View id supplies ownership during
// napi_init, so no unowned NativeWindow has to be cached for later adoption.
inline uint64_t surfaceBindingEpochFromId(const std::string& id) {
    constexpr const char* prefix = "hjgame-";
    constexpr size_t prefixLength = 7;
    constexpr uint64_t maximum = 9007199254740991ULL;
    if (id.size() > 128 || id.compare(0, prefixLength, prefix) != 0) return 0;
    const auto separator = id.find('-', prefixLength);
    if (separator == std::string::npos || separator == prefixLength || id[prefixLength] == '0') return 0;
    uint64_t epoch = 0;
    for (size_t i = prefixLength; i < separator; ++i) {
        const auto character = id[i];
        if (character < '0' || character > '9') return 0;
        const auto digit = static_cast<uint64_t>(character - '0');
        if (epoch > (maximum - digit) / 10) return 0;
        epoch = epoch * 10 + digit;
    }
    // ownerId is util.generateRandomUUID(true): canonical 8-4-4-4-12 hex.
    if (id.size() - separator - 1 != 36) return 0;
    for (size_t i = 0; i < 36; ++i) {
        const auto character = id[separator + 1 + i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (character != '-') return 0;
        } else if (!((character >= '0' && character <= '9') ||
                     (character >= 'a' && character <= 'f') ||
                     (character >= 'A' && character <= 'F'))) return 0;
    }
    return epoch;
}

struct MountIdentity final {
    uint64_t sessionGeneration{0};
    std::string mountToken;
    bool operator==(const MountIdentity& other) const { return sessionGeneration == other.sessionGeneration && mountToken == other.mountToken; }
    bool valid() const { return surfaceBindingEpochFromId("hjgame-" + std::to_string(sessionGeneration) + '-' + mountToken) == sessionGeneration && sessionGeneration > 0; }
};

inline MountIdentity surfaceMountFromId(const std::string& id) {
    const auto generation = surfaceBindingEpochFromId(id);
    return generation ? MountIdentity{generation, id.substr(id.find('-', 7) + 1)} : MountIdentity{};
}

struct MountAuthorization final {
    const MountIdentity owner;
    std::atomic<bool> revoked{false};
    explicit MountAuthorization(MountIdentity value) : owner(std::move(value)) {}
};
struct MountEvent final { MountIdentity owner; };

// ACE owns its original reference. SDK reference operations are serialized;
// a queued event and the worker's active binding keep this additional lease
// alive until EGL has detached, regardless of how long the worker takes.
inline std::recursive_mutex& surfaceMutex() {
    static std::recursive_mutex value;
    return value;
}

struct SurfaceLease final {
    const uint64_t id;
    const uint64_t bindingEpoch;
    const MountIdentity owner;
    const std::shared_ptr<MountAuthorization> authorization;
    void* const window;
    const uint64_t initialWidth;
    const uint64_t initialHeight;
    std::atomic<bool> presentable{true};
    std::atomic<bool> destroyed{false};
    std::atomic<bool> superseded{false};
    // UI writes and Worker scroll admission reads the same mount-local state.
    std::atomic<bool> mouseLeftActive{false};

    SurfaceLease(uint64_t value, std::shared_ptr<MountAuthorization> auth, void* handle, uint64_t width, uint64_t height)
    : id(value), bindingEpoch(auth->owner.sessionGeneration), owner(auth->owner), authorization(std::move(auth)),
      window(handle), initialWidth(width), initialHeight(height) {}
    bool canPresent() const {
        return !authorization->revoked.load(std::memory_order_acquire) &&
            !destroyed.load(std::memory_order_acquire) && !superseded.load(std::memory_order_acquire) && presentable.load(std::memory_order_acquire);
    }
    ~SurfaceLease() {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        OH_NativeWindow_NativeObjectUnreference(window);
    }
};

struct SurfaceEvent final {
    std::shared_ptr<SurfaceLease> lease;
    uint64_t width;
    uint64_t height;
};
struct ScopedInput final { std::shared_ptr<SurfaceLease> lease; void* event; };

class SurfaceRegistry final {
public:
    static bool authorize(const MountIdentity& owner) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        if (!owner.valid() || owner.sessionGeneration <= sealedThrough()) return false;
        const auto found = mounts().find(key(owner));
        if (found != mounts().end()) return !found->second->revoked.load(std::memory_order_acquire);
        for (const auto& mount : mounts()) if (!mount.second->revoked.load(std::memory_order_acquire)) return false;
        const auto current = currentMounts().find(owner.sessionGeneration);
        if (current != currentMounts().end()) {
            const auto previous = mounts().find(key({owner.sessionGeneration, current->second}));
            if (previous != mounts().end() && !previous->second->revoked.load(std::memory_order_acquire)) return false;
        }
        mounts()[key(owner)] = std::make_shared<MountAuthorization>(owner);
        currentMounts()[owner.sessionGeneration] = owner.mountToken;
        return true;
    }

    static bool authorized(const MountIdentity& owner) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        return authorizedLocked(owner);
    }
    static MountIdentity componentOwner(void* component) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        const auto found = bindings().find(component);
        return found != bindings().end() && authorizedLocked(found->second) ? found->second : MountIdentity{};
    }
    static std::shared_ptr<SurfaceLease> inputLease(void* component, void* window) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        const auto found = leases().find(component);
        if (found == leases().end()) return {};
        const auto lease = found->second.find(window);
        return lease != found->second.end() && lease->second->canPresent() ? lease->second : nullptr;
    }

    template<class Enqueue>
    static bool revoke(const MountIdentity& owner, Enqueue enqueue) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        if (!owner.valid()) return false;
        auto& auth = mounts()[key(owner)];
        if (!auth) auth = std::make_shared<MountAuthorization>(owner);
        // A revoke before authorize creates a tombstone. Late authorization
        // cannot revive it while this Session remains alive.
        auth->revoked.store(true, std::memory_order_release);
        for (const auto& component : leases()) for (const auto& value : component.second) {
            if (value.second->owner == owner) value.second->presentable.store(false, std::memory_order_release);
        }
        enqueue(new MountEvent{owner});
        return true;
    }

    static bool bind(void* component, const MountIdentity& owner) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        if (!component || !authorizedLocked(owner)) return false;
        const auto binding = bindings().find(component);
        if (binding != bindings().end() && !(binding->second == owner)) return false;
        const auto componentLeases = leases().find(component);
        if (componentLeases != leases().end()) {
            for (const auto& value : componentLeases->second) {
                if (!(value.second->owner == owner)) return false;
            }
        }
        bindings()[component] = owner;
        return true;
    }

    template<class Enqueue>
    static void seal(uint64_t bindingEpoch, Enqueue enqueue) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        // SDK scope generations are process-monotonic. A high-water mark
        // rejects late callbacks without an unbounded closed-session set.
        if (bindingEpoch > sealedThrough()) sealedThrough() = bindingEpoch;
        for (const auto& item : mounts()) {
            if (item.second->owner.sessionGeneration <= sealedThrough()) revoke(item.second->owner, enqueue);
        }
        for (const auto& componentLeases : leases()) {
            for (const auto& value : componentLeases.second) {
                if (value.second->bindingEpoch <= sealedThrough()) value.second->presentable.store(false, std::memory_order_release);
            }
        }
        for (auto value = bindings().begin(); value != bindings().end();) {
            if (value->second.sessionGeneration <= sealedThrough() && leases().find(value->first) == leases().end()) value = bindings().erase(value);
            else ++value;
        }
    }

    static bool isSealed(uint64_t bindingEpoch) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        return bindingEpoch <= sealedThrough();
    }

    template<class Enqueue>
    static bool create(void* component, void* window, uint64_t width, uint64_t height, Enqueue enqueue) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        const auto binding = bindings().find(component);
        if (binding == bindings().end() || !authorizedLocked(binding->second)) return false;
        auto componentLeases = leases().find(component);
        if (componentLeases != leases().end()) {
            if (componentLeases->second.find(window) != componentLeases->second.end()) return true;
        }
        if (!component || !window || OH_NativeWindow_NativeObjectReference(window) != 0) return false;
        auto lease = std::make_shared<SurfaceLease>(++sequence(), mounts().at(key(binding->second)), window, width, height);
        // A replacement can arrive before the old window's destroyed callback.
        // Keep both identities until each gets its actual destruction event.
        auto& windows = leases()[component];
        for (const auto& previous : windows) {
            previous.second->superseded.store(true, std::memory_order_release);
            previous.second->presentable.store(false, std::memory_order_release);
        }
        windows[window] = lease;
        enqueue(new SurfaceEvent{std::move(lease), width, height});
        return true;
    }

    template<class Enqueue>
    static bool event(void* component, void* window, uint64_t width, uint64_t height,
                      int visibility, bool destroy, Enqueue enqueue) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        const auto componentLeases = leases().find(component);
        if (componentLeases == leases().end()) return false;
        const auto found = componentLeases->second.find(window);
        if (found == componentLeases->second.end()) return false;
        auto lease = found->second;
        if (destroy || visibility >= 0) lease->presentable.store(!destroy && visibility > 0 && authorizedLocked(lease->owner), std::memory_order_release);
        if (destroy) {
            lease->destroyed.store(true, std::memory_order_release);
            componentLeases->second.erase(found);
            if (componentLeases->second.empty()) {
                leases().erase(componentLeases);
                // A live XComponent may recreate its Surface in the same SDK
                // scope. Keep immutable ownership until that scope is sealed.
                if (!authorizedLocked(lease->owner)) bindings().erase(component);
            }
        }
        enqueue(new SurfaceEvent{std::move(lease), width, height});
        return true;
    }

    static size_t leaseCount(const MountIdentity& owner) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        size_t result = 0;
        for (const auto& component : leases()) for (const auto& item : component.second) if (item.second->owner == owner) ++result;
        return result;
    }
    static bool forgetSealedDrained(const MountIdentity& owner) {
        std::lock_guard<std::recursive_mutex> lock(surfaceMutex());
        if (owner.sessionGeneration > sealedThrough() || leaseCount(owner)) return false;
        for (auto item = bindings().begin(); item != bindings().end();) {
            if (item->second == owner) item = bindings().erase(item); else ++item;
        }
        mounts().erase(key(owner));
        const auto current = currentMounts().find(owner.sessionGeneration);
        if (current != currentMounts().end() && current->second == owner.mountToken) currentMounts().erase(current);
        return true;
    }

private:
    static std::string key(const MountIdentity& owner) { return std::to_string(owner.sessionGeneration) + ':' + owner.mountToken; }
    static bool authorizedLocked(const MountIdentity& owner) {
        if (owner.sessionGeneration <= sealedThrough()) return false;
        const auto current = currentMounts().find(owner.sessionGeneration);
        if (current == currentMounts().end() || current->second != owner.mountToken) return false;
        const auto auth = mounts().find(key(owner));
        return auth != mounts().end() && !auth->second->revoked.load(std::memory_order_acquire);
    }
    static uint64_t& sequence() { static uint64_t value = 0; return value; }
    static uint64_t& sealedThrough() { static uint64_t value = 0; return value; }
    static std::unordered_map<void*, MountIdentity>& bindings() { static std::unordered_map<void*, MountIdentity> value; return value; }
    static std::unordered_map<uint64_t, std::string>& currentMounts() { static std::unordered_map<uint64_t, std::string> value; return value; }
    static std::unordered_map<std::string, std::shared_ptr<MountAuthorization>>& mounts() { static std::unordered_map<std::string, std::shared_ptr<MountAuthorization>> value; return value; }
    static std::unordered_map<void*, std::unordered_map<void*, std::shared_ptr<SurfaceLease>>>& leases() {
        static std::unordered_map<void*, std::unordered_map<void*, std::shared_ptr<SurfaceLease>>> value;
        return value;
    }
};

// Only the Cocos producer accesses this shared_ptr object. GPU consumers use
// immutable snapshots held by HarmonyRenderCoordinator, never this variable.
inline std::shared_ptr<SurfaceLease>& workerSurface() {
    static std::shared_ptr<SurfaceLease> value;
    return value;
}

enum class EngineStartState { NOT_STARTED, RUNNING, FAILED };
inline EngineStartState& engineStartState() { static auto value = EngineStartState::NOT_STARTED; return value; }

} // namespace hjgame
