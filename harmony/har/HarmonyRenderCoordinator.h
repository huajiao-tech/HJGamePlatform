#pragma once

#include "HarmonySurfaceLease.h"
#include "HarmonyGraphicsObserver.h"
#include <algorithm>
#include <mutex>
#include <sstream>
#include <unordered_set>
#include <vector>

// This wake only queues a message. GPU consumers must never call an ArkTS/NAPI
// environment. OpenHarmonyPlatform drains the outbox on the engine producer.
extern "C" void hjHarmonyWakeLifecycle();

namespace hjgame {

enum class TargetKind { NONE, CONTROL, WINDOW };
enum class TargetPhase { BINDING_CONTROL, CONTROL_READY, BINDING_WINDOW, WINDOW_READY, RETIRING, RETIRED, FAILED };
enum class DevicePhase { INITIALIZING, ACTIVE, OBJECTS_DESTROYED, RETIRED, FAILED };

struct RenderTargetKey final {
    uint64_t sessionGeneration{0}; uint64_t runtimeEpoch{0}; MountIdentity mount;
    uint64_t surfaceId{0}; uint64_t deviceEpoch{0}; uint64_t targetGeneration{0};
    TargetKind kind{TargetKind::NONE}; uint64_t width{0}; uint64_t height{0};
};

class RenderCoordinator final {
public:
    static void setApplicationVisible(bool visible) {
        std::lock_guard<std::mutex> lock(mutex());
        state().applicationVisible = visible;
    }
    static void authorized(const MountIdentity& owner, bool accepted) {
        std::lock_guard<std::mutex> lock(mutex());
        if (accepted) state().latestSessionGeneration = std::max(state().latestSessionGeneration, owner.sessionGeneration);
        emitLocked("mountAuthorized", ownerJson(owner) + ",\"accepted\":" + (accepted ? "true" : "false") + '}');
    }
    static void registered(const std::shared_ptr<SurfaceLease>& lease) {
        std::lock_guard<std::mutex> lock(mutex());
        state().leases[lease->id] = lease->owner;
        emitLocked("surfaceRegistered", ownerJson(lease->owner) + ",\"surfaceId\":" + number(lease->id) + '}');
    }
    static void surfaceDestroyed(uint64_t id, const MountIdentity& owner) {
        std::lock_guard<std::mutex> lock(mutex());
        if (state().desired && state().desired->id == id) state().desired.reset();
        state().leases.erase(id);
        emitLocked("surfaceDestroyed", ownerJson(owner) + ",\"surfaceId\":" + number(id) + '}');
        tryMountDrainedLocked(owner);
    }
    static void mountRevoked(const MountIdentity& owner) {
        std::lock_guard<std::mutex> lock(mutex());
        state().revoked[ownerKey(owner)] = owner;
        if (state().desired && state().desired->owner == owner) state().desired.reset();
        state().arms.erase(ownerKey(owner));
        tryMountDrainedLocked(owner);
    }
    static bool desiredWindow(const std::shared_ptr<SurfaceLease>& lease, uint64_t width, uint64_t height) {
        std::lock_guard<std::mutex> lock(mutex());
        if (!lease || !lease->canPresent() || state().failed || state().reset.active || !width || !height) return false;
        state().desired = lease; state().desiredWidth = width; state().desiredHeight = height;
        return true;
    }
    static bool targetBelongsTo(uint64_t surfaceId) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        return found != state().targets.end() && found->second.key.kind == TargetKind::WINDOW && found->second.key.surfaceId == surfaceId && found->second.phase != TargetPhase::RETIRED;
    }
    static bool targetMatches(uint64_t surfaceId, uint64_t width, uint64_t height) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        return !state().failed && found != state().targets.end() && found->second.key.surfaceId == surfaceId &&
            found->second.key.width == width && found->second.key.height == height && windowAllowedLocked();
    }
    static bool hasLiveTarget() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        return found != state().targets.end() && found->second.phase != TargetPhase::RETIRED;
    }
    static bool targetBelongsToMount(const MountIdentity& owner) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        return found != state().targets.end() && found->second.key.kind == TargetKind::WINDOW && found->second.key.mount == owner && found->second.phase != TargetPhase::RETIRED;
    }
    static bool windowReady() { std::lock_guard<std::mutex> lock(mutex()); return !state().failed && windowAllowedLocked(); }
    static bool acceptInput(const std::shared_ptr<SurfaceLease>& lease) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto target = state().targets.find(state().activeTarget);
        return !state().failed && windowAllowedLocked() && lease && target != state().targets.end() && target->second.key.surfaceId == lease->id && lease->canPresent();
    }
    static void requestFailed(const MountIdentity& owner, uint64_t request, const char* stage, const char* reason) {
        std::lock_guard<std::mutex> lock(mutex());
        failLocked(owner.sessionGeneration, owner.mountToken, request, stage, reason);
    }
    static void targetBindFailed(const char* reason) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto owner = state().desired ? state().desired->owner : MountIdentity{activeGenerationLocked(), ""};
        failLocked(owner.sessionGeneration, owner.mountToken, state().reset.active ? state().reset.request : 0, "target_bind", reason);
    }
    static void transactionFailed(const char* stage, const char* reason) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto target = state().targets.find(state().activeTarget);
        const auto owner = target != state().targets.end() ? target->second.key.mount : state().desired ? state().desired->owner : MountIdentity{};
        const auto generation = target != state().targets.end() ? target->second.key.sessionGeneration : activeGenerationLocked();
        failLocked(generation, owner.mountToken, state().reset.active ? state().reset.request : 0, stage, reason);
    }
    static void retiringTarget() {
        std::lock_guard<std::mutex> lock(mutex());
        auto found = state().targets.find(state().activeTarget);
        if (found != state().targets.end() && found->second.phase != TargetPhase::RETIRED) found->second.phase = TargetPhase::RETIRING;
    }
    static bool beginEngine(const MountIdentity& owner) {
        std::lock_guard<std::mutex> lock(mutex());
        if (state().failed || !state().desired || !(state().desired->owner == owner) || !state().desired->canPresent()) return false;
        state().engineStarted = true; state().bootstrap = true;
        return true;
    }
    static void engineFailed(const MountIdentity& owner) {
        std::lock_guard<std::mutex> lock(mutex());
        failLocked(owner.sessionGeneration, owner.mountToken, 0, "engine_init", "engine_start_failed");
    }
    static uint64_t runtimeEpoch() { std::lock_guard<std::mutex> lock(mutex()); return state().runtimeEpoch; }
    static bool engineWasStarted() { std::lock_guard<std::mutex> lock(mutex()); return state().engineStarted; }
    static bool supportedDeviceReady() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().devices.find(state().deviceEpoch);
        return !state().failed && found != state().devices.end() && found->second == DevicePhase::ACTIVE;
    }
    static void graphicsError(uint32_t error) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        const auto generation = found == state().targets.end() ? activeGenerationLocked() : found->second.key.sessionGeneration;
        const auto token = found == state().targets.end() ? std::string{} : found->second.key.mount.mountToken;
        failLocked(generation, token, state().reset.active ? state().reset.request : 0, "graphics_execute", error == 0x505 ? "graphics_out_of_memory" : "graphics_api_error");
    }
    static void runtimeRegistered(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        state().runtimeEpoch = epoch;
    }
    static bool beginReset(uint64_t request, uint64_t generation, uint64_t expectedEpoch) {
        std::lock_guard<std::mutex> lock(mutex());
        if (!request || !generation) return false;
        if (state().failed || state().reset.active || generation < state().latestSessionGeneration || (expectedEpoch && expectedEpoch != state().runtimeEpoch)) {
            emitFailureLocked(generation, "", request, "runtime_reset", state().failed ? "runtime_quarantined" : state().reset.active ? "reset_in_progress" : generation < state().latestSessionGeneration ? "stale_session_generation" : "stale_runtime_epoch");
            return false;
        }
        state().reset = Reset{true, request, generation, state().runtimeEpoch, state().deviceEpoch};
        state().desired.reset(); state().arms.clear(); state().bootstrap = false;
        if (!state().engineStarted) {
            emitLocked("resetCompleted", resetPrefixLocked() + ",\"runtimeEpoch\":0,\"deviceEpoch\":0,\"targetGeneration\":0,\"targetKind\":\"control\",\"unstarted\":true}");
            state().reset.active = false;
            return true;
        }
        emitLocked("resetStarted", resetPrefixLocked() + ",\"runtimeEpoch\":" + number(state().runtimeEpoch) + '}');
        return true;
    }
    static bool resetActive() { std::lock_guard<std::mutex> lock(mutex()); return state().reset.active; }
    static void launcherReady(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        if (!epoch || epoch != state().runtimeEpoch) return;
        state().bootstrapLauncherReady = true;
        // Initial bootstrap only owes the camera-free Launcher handshake.
        // Window readiness/presentation is a separate transaction; losing the
        // mount must not leave ordinary Engine ticks running indefinitely.
        if (!state().reset.active) state().bootstrap = false;
        if (state().reset.active && epoch > state().reset.oldRuntimeEpoch) {
            state().reset.launcherEpoch = epoch;
            state().reset.launcherSubmitBaseline = state().submitted;
        }
    }
    static bool needsEngineProgress() {
        std::lock_guard<std::mutex> lock(mutex());
        return !state().failed && (state().bootstrap || (state().reset.active && !state().reset.stopping) || windowAllowedLocked());
    }
    static bool renderPassAllowed() {
        std::lock_guard<std::mutex> lock(mutex());
        if (state().failed) return false;
        const auto found = state().targets.find(state().activeTarget);
        if (found == state().targets.end()) return false;
        return windowAllowedLocked() || (state().reset.active && !state().reset.stopping && found->second.phase == TargetPhase::CONTROL_READY && found->second.key.deviceEpoch == state().deviceEpoch);
    }
    static bool beginProducerFrame() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto target = state().targets.find(state().activeTarget);
        if (state().failed || state().producerBusy || target == state().targets.end()) return false;
        const bool control = state().reset.active && !state().reset.stopping && target->second.phase == TargetPhase::CONTROL_READY && target->second.key.deviceEpoch == state().deviceEpoch;
        if (!windowAllowedLocked() && !control) return false;
        state().producerBusy = true; state().producerTarget = target->first;
        return true;
    }
    static void endProducerFrame() {
        std::lock_guard<std::mutex> lock(mutex());
        state().producerBusy = false; state().producerTarget = 0;
        tryResetCompletedLocked();
    }
    class ProducerFrameScope final {
    public:
        ProducerFrameScope() : admitted(beginProducerFrame()) {}
        ~ProducerFrameScope() { if (admitted) endProducerFrame(); }
        explicit operator bool() const { return admitted; }
    private:
        const bool admitted;
    };
    static bool controlTargetRequired() { std::lock_guard<std::mutex> lock(mutex()); return state().reset.active; }
    static bool producerIsControl() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto target = state().targets.find(state().producerTarget);
        return state().producerBusy && target != state().targets.end() && target->second.key.kind == TargetKind::CONTROL;
    }
    static const void* executingControlSwapchain() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto target = state().targets.find(executingFrame().target);
        if (target == state().targets.end() || target->second.key.kind != TargetKind::CONTROL ||
            target->second.phase != TargetPhase::CONTROL_READY || target->second.key.deviceEpoch != executingFrame().device) return nullptr;
        for (const auto& item : state().swapchains) if (item.second == target->first) return item.first;
        return nullptr;
    }

    // The following methods are called at actual device/actor/queue boundaries.
    static void deviceCreated(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        if (state().deviceEpoch) {
            const auto previous = state().devices.find(state().deviceEpoch);
            if (previous != state().devices.end() && previous->second != DevicePhase::RETIRED) {
                failLocked(activeGenerationLocked(), "", state().reset.active ? state().reset.request : 0, "device_init", "device_generation_overlap"); return;
            }
        }
        state().deviceEpoch = epoch; state().devices[epoch] = DevicePhase::INITIALIZING;
    }
    static void deviceInitialized(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex());
        if (epoch == state().deviceEpoch && !state().failed) state().devices[epoch] = DevicePhase::ACTIVE;
    }
    static void deviceObjectsDestroyed(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex()); state().devices[epoch] = DevicePhase::OBJECTS_DESTROYED;
    }
    static void deviceDriverFinished(uint64_t epoch) {
        std::lock_guard<std::mutex> lock(mutex()); state().driverFinishedDevices.insert(epoch);
    }
    static void deviceQueueJoined(uint64_t epoch, bool logicalResourcesBalanced) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().devices.find(epoch);
        if (found == state().devices.end() || found->second != DevicePhase::OBJECTS_DESTROYED || !logicalResourcesBalanced || !state().driverFinishedDevices.count(epoch)) {
            failLocked(activeGenerationLocked(), "", state().reset.active ? state().reset.request : 0, "device_retire", "device_resources_unbalanced"); return;
        }
        found->second = DevicePhase::RETIRED;
    }
    static void gpuSurfaceBound(const void* swapchain, bool control, void* window, uint64_t width, uint64_t height) {
        std::lock_guard<std::mutex> lock(mutex());
        if (state().failed) return;
        const auto device = state().devices.find(state().deviceEpoch);
        if (device == state().devices.end() || device->second != DevicePhase::ACTIVE || !state().runtimeEpoch) {
            failLocked(activeGenerationLocked(), "", state().reset.active ? state().reset.request : 0, "target_bind", "device_not_ready"); return;
        }
        Target target;
        target.key.deviceEpoch = state().deviceEpoch; target.key.runtimeEpoch = state().runtimeEpoch;
        target.key.targetGeneration = ++state().targetSequence; target.key.width = width; target.key.height = height;
        if (control) {
            if (!state().reset.active || state().deviceEpoch == state().reset.oldDeviceEpoch || width != 1 || height != 1) {
                failLocked(activeGenerationLocked(), "", state().reset.active ? state().reset.request : 0, "control_bind", "wrong_control_generation"); return;
            }
            target.key.kind = TargetKind::CONTROL; target.key.sessionGeneration = state().reset.generation;
            target.phase = TargetPhase::BINDING_CONTROL;
        } else {
            if (!state().desired || state().desired->window != window || !state().desired->canPresent() ||
                state().desiredWidth != width || state().desiredHeight != height) return;
            target.lease = state().desired;
            target.key.kind = TargetKind::WINDOW; target.key.mount = target.lease->owner;
            target.key.sessionGeneration = target.lease->bindingEpoch; target.key.surfaceId = target.lease->id;
            target.phase = TargetPhase::BINDING_WINDOW;
        }
        const auto previous = state().targets.find(state().activeTarget);
        if (previous != state().targets.end() && previous->second.phase != TargetPhase::RETIRED) {
            failLocked(target.key.sessionGeneration, target.key.mount.mountToken, state().reset.active ? state().reset.request : 0, "target_bind", "target_generation_overlap"); return;
        }
        state().activeTarget = target.key.targetGeneration;
        state().swapchains[swapchain] = target.key.targetGeneration;
        state().targets.emplace(target.key.targetGeneration, std::move(target));
    }
    static void gpuFramebufferReady(const void* swapchain, uint64_t width, uint64_t height, bool complete) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto mapping = state().swapchains.find(swapchain);
        if (mapping == state().swapchains.end()) return;
        auto& target = state().targets.at(mapping->second);
        if (!complete || target.key.width != width || target.key.height != height) {
            failLocked(target.key.sessionGeneration, target.key.mount.mountToken, state().reset.active ? state().reset.request : 0, "framebuffer_bind", "framebuffer_not_ready"); return;
        }
        target.framebufferReady = true;
    }
    static void gpuCommitTarget() {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().targets.find(state().activeTarget);
        if (found == state().targets.end() || state().failed) return;
        auto& target = found->second;
        if (target.phase != TargetPhase::BINDING_CONTROL && target.phase != TargetPhase::BINDING_WINDOW) return;
        if (target.lease && !target.lease->canPresent()) return;
        if (!target.framebufferReady || target.key.deviceEpoch != state().deviceEpoch) {
            failLocked(target.key.sessionGeneration, target.key.mount.mountToken, state().reset.active ? state().reset.request : 0, "target_commit", "target_not_ready"); return;
        }
        target.phase = target.key.kind == TargetKind::CONTROL ? TargetPhase::CONTROL_READY : TargetPhase::WINDOW_READY;
        if (target.key.kind == TargetKind::WINDOW) {
            const auto arm = state().arms.find(ownerKey(target.key.mount));
            if (arm != state().arms.end() && arm->second.target == 0) {
                arm->second.target = found->first; arm->second.baseline = state().submitted;
            }
        }
        target.queueSequence = ++state().queueSequence;
        emitLocked("targetReady", targetJson(target.key) + ",\"queueSequence\":" + number(target.queueSequence) + '}');
    }
    static void gpuTargetRetired(const void* swapchain) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto mapping = state().swapchains.find(swapchain);
        if (mapping == state().swapchains.end()) return;
        const auto found = state().targets.find(mapping->second);
        if (found == state().targets.end()) return;
        auto& target = found->second;
        if (!target.driverFinished) {
            failLocked(target.key.sessionGeneration, target.key.mount.mountToken, state().reset.active ? state().reset.request : 0, "target_retire", "driver_finish_missing"); return;
        }
        target.phase = TargetPhase::RETIRED; target.lease.reset();
        emitLocked("targetRetired", targetJson(target.key) + ",\"queueSequence\":" + number(++state().queueSequence) + '}');
        if (state().activeTarget == mapping->second) state().activeTarget = 0;
        state().swapchains.erase(mapping);
        if (target.key.kind == TargetKind::WINDOW) tryMountDrainedLocked(target.key.mount);
        state().targets.erase(found); // Real consumer retire fence precedes this metadata pruning.
    }
    static void gpuTargetFinished(const void* swapchain) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto mapping = state().swapchains.find(swapchain);
        if (mapping != state().swapchains.end()) state().targets.at(mapping->second).driverFinished = true;
    }
    static uint64_t frameSubmitted(uint64_t sequence, uint64_t deviceEpoch) {
        std::lock_guard<std::mutex> lock(mutex());
        state().submitted = sequence;
        const auto found = state().targets.find(state().producerTarget);
        return found == state().targets.end() || found->second.key.deviceEpoch != deviceEpoch ? 0 : found->first;
    }
    static void gpuFrameExecuting(uint64_t sequence, uint64_t deviceEpoch, uint64_t targetGeneration) {
        executingFrame() = Frame{sequence, deviceEpoch, targetGeneration};
    }
    static void frameCompleted(uint64_t sequence, uint64_t deviceEpoch, uint64_t targetGeneration) {
        std::lock_guard<std::mutex> lock(mutex());
        state().completed = std::max(state().completed, sequence);
        if (state().failed) return; // Completion facts never erase quarantine or prove release.
        const auto found = state().targets.find(targetGeneration);
        if (found == state().targets.end() || found->second.key.deviceEpoch != deviceEpoch) return;
        if (state().bootstrap && state().bootstrapLauncherReady && found->second.key.runtimeEpoch == state().runtimeEpoch) state().bootstrap = false;
        if (!state().reset.active || !state().reset.launcherEpoch || found == state().targets.end()) return;
        const auto& target = found->second;
        if (target.phase != TargetPhase::CONTROL_READY || target.key.deviceEpoch == state().reset.oldDeviceEpoch ||
            target.key.runtimeEpoch != state().reset.launcherEpoch || sequence <= state().reset.launcherSubmitBaseline) return;
        // Close admission before draining. MAX_CPU_FRAME_AHEAD allows newer
        // queued work and an in-progress producer even after this frame ends.
        state().reset.stopping = true;
        tryResetCompletedLocked();
    }
    static bool mayPresent(const void* swapchain) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().swapchains.find(swapchain);
        return !state().failed && found != state().swapchains.end() && found->second == executingFrame().target &&
            executingFrame().device == state().deviceEpoch && found->second == state().activeTarget && windowAllowedLocked();
    }
    static bool isBackgroundWindowFrame(const void* swapchain) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto found = state().swapchains.find(swapchain);
        const auto target = state().targets.find(state().activeTarget);
        return !state().applicationVisible && !state().failed && found != state().swapchains.end() &&
            found->second == executingFrame().target && executingFrame().device == state().deviceEpoch &&
            found->second == state().activeTarget && target != state().targets.end() && target->second.key.kind == TargetKind::WINDOW;
    }
    static bool armPresent(uint64_t request, const MountIdentity& owner, uint64_t runtime) {
        std::lock_guard<std::mutex> lock(mutex());
        if (!request || state().failed || runtime != state().runtimeEpoch || !SurfaceRegistry::authorized(owner)) return false;
        const auto found = state().targets.find(state().activeTarget);
        const auto target = windowAllowedLocked() && found != state().targets.end() && found->second.key.mount == owner && found->second.key.runtimeEpoch == runtime ? found->first : 0;
        state().arms[ownerKey(owner)] = Arm{request, target, state().submitted};
        return true;
    }
    static void gpuPresented(const void* swapchain) {
        std::lock_guard<std::mutex> lock(mutex());
        const auto mapping = state().swapchains.find(swapchain);
        if (state().failed || mapping == state().swapchains.end() || mapping->second != state().activeTarget || !windowAllowedLocked() ||
            executingFrame().target != mapping->second || executingFrame().device != state().deviceEpoch) return;
        const auto& key = state().targets.at(mapping->second).key;
        const auto present = ++state().presentSequence;
        const auto armed = state().arms.find(ownerKey(key.mount));
        if (armed == state().arms.end() || armed->second.target != mapping->second || executingFrame().sequence <= armed->second.baseline) return;
        emitLocked("targetPresented", targetJson(key) + ",\"requestId\":" + number(armed->second.request) + ",\"frameSequence\":" + number(executingFrame().sequence) + ",\"presentSequence\":" + number(present) + '}');
        state().arms.erase(armed);
    }
    static std::vector<std::string> takeEvents() {
        std::lock_guard<std::mutex> lock(mutex());
        std::vector<std::string> result; result.swap(state().events); return result;
    }
    static std::string quote(const std::string& value) {
        std::string result = "\"";
        for (char c : value) { if (c == '"' || c == '\\') result += '\\'; result += c; }
        return result + '"';
    }

private:
    struct Target { RenderTargetKey key; TargetPhase phase{TargetPhase::FAILED}; std::shared_ptr<SurfaceLease> lease; bool framebufferReady{false}; bool driverFinished{false}; uint64_t queueSequence{0}; };
    struct Reset { bool active{false}; uint64_t request{0}; uint64_t generation{0}; uint64_t oldRuntimeEpoch{0}; uint64_t oldDeviceEpoch{0}; uint64_t launcherEpoch{0}; uint64_t launcherSubmitBaseline{0}; bool stopping{false}; };
    struct Arm { uint64_t request; uint64_t target; uint64_t baseline; };
    struct Frame { uint64_t sequence{0}; uint64_t device{0}; uint64_t target{0}; };
    struct State {
        bool failed{false}; bool engineStarted{false}; bool bootstrap{false}; bool bootstrapLauncherReady{false}; bool producerBusy{false};
        bool applicationVisible{true};
        uint64_t producerTarget{0};
        uint64_t runtimeEpoch{0}; uint64_t deviceEpoch{0}; uint64_t targetSequence{0}; uint64_t activeTarget{0}; uint64_t latestSessionGeneration{0};
        uint64_t queueSequence{0}; uint64_t drainSequence{0}; uint64_t submitted{0}; uint64_t completed{0}; uint64_t presentSequence{0};
        uint64_t desiredWidth{0}; uint64_t desiredHeight{0}; Reset reset;
        std::shared_ptr<SurfaceLease> desired;
        // Failed EGL transactions may have allocated a Surface before it could
        // be validated/registered. Retain ownership until process quarantine
        // ends; never claim that this unknown target has drained.
        std::shared_ptr<SurfaceLease> quarantinedLease;
        std::unordered_map<uint64_t, DevicePhase> devices;
        std::unordered_set<uint64_t> driverFinishedDevices;
        std::unordered_map<uint64_t, Target> targets;
        std::unordered_map<const void*, uint64_t> swapchains;
        std::unordered_map<uint64_t, MountIdentity> leases;
        std::unordered_map<std::string, MountIdentity> revoked;
        std::unordered_set<std::string> drained;
        std::unordered_map<std::string, Arm> arms;
        std::vector<std::string> events;
    };
    static State& state() { static State value; return value; }
    static Frame& executingFrame() { static thread_local Frame value; return value; }
    static std::mutex& mutex() { static std::mutex value; return value; }
    static std::string number(uint64_t value) { return std::to_string(value); }
    static std::string ownerKey(const MountIdentity& owner) { return number(owner.sessionGeneration) + ':' + owner.mountToken; }
    static std::string ownerJson(const MountIdentity& owner) { return "{\"protocolVersion\":1,\"sessionGeneration\":" + number(owner.sessionGeneration) + ",\"mountToken\":" + quote(owner.mountToken); }
    static const char* kindName(TargetKind kind) { return kind == TargetKind::WINDOW ? "window" : kind == TargetKind::CONTROL ? "control" : "none"; }
    static std::string targetJson(const RenderTargetKey& key) {
        std::ostringstream value;
        value << ownerJson({key.sessionGeneration, key.mount.mountToken}) << ",\"runtimeEpoch\":" << key.runtimeEpoch
              << ",\"surfaceId\":" << key.surfaceId << ",\"deviceEpoch\":" << key.deviceEpoch << ",\"targetGeneration\":" << key.targetGeneration
              << ",\"targetKind\":\"" << kindName(key.kind) << "\",\"width\":" << key.width << ",\"height\":" << key.height;
        return value.str();
    }
    static std::string resetPrefixLocked() { return "{\"protocolVersion\":1,\"requestId\":" + number(state().reset.request) + ",\"sessionGeneration\":" + number(state().reset.generation) + ",\"oldRuntimeEpoch\":" + number(state().reset.oldRuntimeEpoch); }
    static uint64_t activeGenerationLocked() { return state().reset.active ? state().reset.generation : state().desired ? state().desired->bindingEpoch : 0; }
    static bool windowAllowedLocked() {
        const auto found = state().targets.find(state().activeTarget);
        return state().applicationVisible && found != state().targets.end() && found->second.phase == TargetPhase::WINDOW_READY &&
            found->second.key.deviceEpoch == state().deviceEpoch && found->second.lease && found->second.lease->canPresent();
    }
    static void tryResetCompletedLocked() {
        if (state().failed || !state().reset.active || !state().reset.stopping || state().producerBusy || state().completed < state().submitted) return;
        const auto found = state().targets.find(state().activeTarget);
        const auto old = state().devices.find(state().reset.oldDeviceEpoch);
        if (found == state().targets.end() || found->second.phase != TargetPhase::CONTROL_READY ||
            found->second.key.runtimeEpoch != state().reset.launcherEpoch ||
            (state().reset.oldDeviceEpoch && (old == state().devices.end() || old->second != DevicePhase::RETIRED))) return;
        const auto& key = found->second.key;
        emitLocked("resetCompleted", resetPrefixLocked() + ",\"runtimeEpoch\":" + number(key.runtimeEpoch) +
                   ",\"deviceEpoch\":" + number(key.deviceEpoch) + ",\"targetGeneration\":" + number(key.targetGeneration) +
                   ",\"targetKind\":\"control\",\"queueSequence\":" + number(++state().queueSequence) + ",\"frameSequence\":" + number(state().completed) + ",\"unstarted\":false}");
        state().reset.active = false;
        GraphicsObserver::observe("control_baseline", key.deviceEpoch);
        for (auto item = state().devices.begin(); item != state().devices.end();) {
            if (item->first != state().deviceEpoch && item->second == DevicePhase::RETIRED) {
                state().driverFinishedDevices.erase(item->first); item = state().devices.erase(item);
            } else ++item;
        }
    }
    static void emitLocked(const std::string& type, const std::string& payload) {
        state().events.push_back("{\"type\":" + quote(type) + ",\"payload\":" + quote(payload) + '}');
        hjHarmonyWakeLifecycle();
    }
    static void failLocked(uint64_t generation, const std::string& mount, uint64_t request, const char* stage, const char* reason) {
        state().failed = true;
        if (state().desired) state().quarantinedLease = state().desired;
        emitFailureLocked(generation, mount, request, stage, reason);
    }
    static void emitFailureLocked(uint64_t generation, const std::string& mount, uint64_t request, const char* stage, const char* reason) {
        const auto target = state().targets.find(state().activeTarget);
        const auto kind = target == state().targets.end() ? TargetKind::NONE : target->second.key.kind;
        emitLocked("lifecycleFailed", ownerJson({generation, mount}) + ",\"requestId\":" + number(request) + ",\"runtimeEpoch\":" + number(state().runtimeEpoch) +
                   ",\"deviceEpoch\":" + number(state().deviceEpoch) + ",\"targetGeneration\":" + number(state().activeTarget) + ",\"targetKind\":" + quote(kindName(kind)) + ",\"stage\":" + quote(stage) + ",\"reason\":" + quote(reason) + '}');
    }
    static void tryMountDrainedLocked(const MountIdentity& owner) {
        const auto key = ownerKey(owner);
        if (!state().revoked.count(key) || state().drained.count(key) || SurfaceRegistry::leaseCount(owner) ||
            (state().quarantinedLease && state().quarantinedLease->owner == owner)) return;
        for (const auto& lease : state().leases) if (lease.second == owner) return;
        for (const auto& target : state().targets) if (target.second.key.kind == TargetKind::WINDOW && target.second.key.mount == owner && target.second.phase != TargetPhase::RETIRED) return;
        state().drained.insert(key);
        emitLocked("mountDrained", ownerJson(owner) + ",\"drainGeneration\":" + number(++state().drainSequence) + ",\"leaseCount\":0,\"targetCount\":0}");
        if (SurfaceRegistry::forgetSealedDrained(owner)) {
            state().drained.erase(key); state().revoked.erase(key);
        }
    }
};

} // namespace hjgame
