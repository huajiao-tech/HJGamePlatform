#pragma once
#include "billiards/practice.h"
#include "billiards/practice_pose.h"
#include <array>
#include <memory>

namespace billiards {
// A context is confined to its computing thread. Contexts never share mutable physics.
class SimulationContext {
public:
    SimulationContext();
    ~SimulationContext();
    SimulationContext(const SimulationContext&) = delete;
    SimulationContext& operator=(const SimulationContext&) = delete;
    bool reset(int physics, int table);
    bool restore(int physics, int table, const std::array<double, 80>& input);
    bool restorePoses(int physics, int table, const std::array<PracticePose, 16>& input);
    std::array<PracticePose, 16> poses() const;
    bool shoot(double dx, double dy, double power, double top, double side, bool breaking);
    void step();
    bool moving() const;
    int fault() const;
    std::array<double, 80> state() const;
    PracticeFacts facts() const;
    void observe(PracticeObserver callback, void* context);
    bool respot(int id, double x, double y);
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};
}
