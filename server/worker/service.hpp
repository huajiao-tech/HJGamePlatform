#pragma once
#include "worker.grpc.pb.h"
#include <mutex>
namespace billiards::compute {
class Service final : public worker::v1::PhysicsWorker::Service {
  std::mutex mutex_;

public:
  grpc::Status Initialize(grpc::ServerContext *,
                          const worker::v1::InitializeRequest *,
                          worker::v1::Snapshot *) override;
  grpc::Status Execute(grpc::ServerContext *,
                       const worker::v1::ExecuteRequest *,
                       worker::v1::ExecuteResponse *) override;
};
} // namespace billiards::compute
