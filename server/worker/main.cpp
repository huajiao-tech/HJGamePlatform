#include "service.hpp"
#include "log.hpp"
#include <grpcpp/grpcpp.h>
#include <csignal>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <pthread.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
void writeSignalMarker(const char *data, size_t size) noexcept {
  size_t offset = 0;
  while (offset < size) {
    const ssize_t written = ::write(STDOUT_FILENO, data + offset, size - offset);
    if (written <= 0) return; // A fatal signal permits only best-effort output.
    offset += static_cast<size_t>(written);
  }
}

void crashMarker(int signalNumber) {
  static constexpr char segv[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_crash_signal\",\"signal\":\"SIGSEGV\"}\n";
  static constexpr char abrt[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_crash_signal\",\"signal\":\"SIGABRT\"}\n";
  static constexpr char bus[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_crash_signal\",\"signal\":\"SIGBUS\"}\n";
  static constexpr char fpe[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_crash_signal\",\"signal\":\"SIGFPE\"}\n";
  static constexpr char ill[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_crash_signal\",\"signal\":\"SIGILL\"}\n";
  const char *message = nullptr;
  size_t size = 0;
  switch (signalNumber) {
    case SIGSEGV: message = segv; size = sizeof(segv) - 1; break;
    case SIGABRT: message = abrt; size = sizeof(abrt) - 1; break;
    case SIGBUS: message = bus; size = sizeof(bus) - 1; break;
    case SIGFPE: message = fpe; size = sizeof(fpe) - 1; break;
    case SIGILL: message = ill; size = sizeof(ill) - 1; break;
    default: break;
  }
  if (message) writeSignalMarker(message, size);
  // SA_RESETHAND restores the default action before the signal is re-raised.
  sigset_t unblock;
  sigemptyset(&unblock);
  sigaddset(&unblock, signalNumber);
  (void)::sigprocmask(SIG_UNBLOCK, &unblock, nullptr);
  (void)::kill(::getpid(), signalNumber);
  ::_exit(128 + signalNumber);
}

void installCrashMarkers() {
  struct sigaction action{};
  action.sa_handler = crashMarker;
  action.sa_flags = SA_RESETHAND;
  sigemptyset(&action.sa_mask);
  for (int signalNumber : {SIGSEGV, SIGABRT, SIGBUS, SIGFPE, SIGILL})
    (void)::sigaction(signalNumber, &action, nullptr);
  std::set_terminate([] {
    constexpr char fatal[] = "{\"schema\":1,\"service\":\"billiards-worker\",\"event\":\"worker_fatal\"}\n";
    writeSignalMarker(fatal, sizeof(fatal) - 1);
    std::abort();
  });
}

sigset_t blockStopSignals() {
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGINT);
  if (pthread_sigmask(SIG_BLOCK, &signals, nullptr) != 0)
    throw std::runtime_error("cannot block stop signals");
  return signals;
}
std::string environment(const char *name) {
  const char *value = std::getenv(name);
  return value ? value : "";
}
std::string readCredential(const std::string &path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) throw std::runtime_error("Worker TLS credential file unreadable");
  std::ostringstream text;
  text << stream.rdbuf();
  if (text.str().empty()) throw std::runtime_error("Worker TLS credential file empty");
  return text.str();
}
std::shared_ptr<grpc::ServerCredentials> credentials(const std::string &address) {
  const auto ca = environment("BILLIARDS_WORKER_TLS_CA");
  const auto cert = environment("BILLIARDS_WORKER_TLS_CERT");
  const auto key = environment("BILLIARDS_WORKER_TLS_KEY");
  if (ca.empty() && cert.empty() && key.empty()) {
    if (address.rfind("127.0.0.1:", 0) != 0 && address.rfind("[::1]:", 0) != 0) {
      throw std::runtime_error("Non-loopback Worker requires mutual TLS");
    }
    return grpc::InsecureServerCredentials();
  }
  if (ca.empty() || cert.empty() || key.empty()) {
    throw std::runtime_error("Worker TLS requires CA, certificate and key");
  }
  grpc::SslServerCredentialsOptions options;
  options.pem_root_certs = readCredential(ca);
  options.pem_key_cert_pairs.push_back({readCredential(key), readCredential(cert)});
  options.client_certificate_request = GRPC_SSL_REQUEST_AND_REQUIRE_CLIENT_CERTIFICATE_AND_VERIFY;
  return grpc::SslServerCredentials(options);
}
} // namespace

int main(int argc, char **argv) try {
  installCrashMarkers();
  const sigset_t stopSignals = blockStopSignals();
  if (argc > 2) throw std::runtime_error("Usage: billiards_worker [listen-host:port]");
  const std::string address = argc == 2 ? argv[1] : "127.0.0.1:50051";
  billiards::compute::Service service;
  grpc::ServerBuilder builder;
  int port = 0;
  builder.SetMaxReceiveMessageSize(65536);
  builder.SetMaxSendMessageSize(8 * 1024 * 1024);
  builder.AddListeningPort(address, credentials(address), &port);
  builder.RegisterService(&service);
  auto server = builder.BuildAndStart();
  if (!server || !port) {
    billiards::compute::diag::Line event("worker_start", "ERROR");
    event.add("outcome", "failed");
    event.add("errorCode", "listen_failed");
    event.emit();
    return 1;
  }
  billiards::compute::diag::Line start("worker_start");
  start.add("outcome", "listening");
  start.integer("port", static_cast<unsigned>(port));
  start.integer("successSamplePercent", billiards::compute::diag::successSamplePercent());
  start.emit();
  std::thread stopWaiter([&server, &stopSignals] {
    int signalNumber = 0;
    if (sigwait(&stopSignals, &signalNumber) == 0) server->Shutdown();
  });
  server->Wait();
  stopWaiter.join();
  billiards::compute::diag::Line stop("worker_stop");
  stop.emit();
} catch (const std::exception &error) {
  billiards::compute::diag::Line failure("worker_fatal", "ERROR");
  failure.add("errorCode", std::string(error.what()) == "Non-loopback Worker requires mutual TLS" ? "mtls_required" : "startup_exception");
  failure.emit();
  return 1;
}
