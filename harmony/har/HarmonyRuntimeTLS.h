#pragma once
#include <network/netstack/net_ssl/net_ssl_c.h>
#include <mbedtls/pem.h>
#include <vector>
#include <string>
#include <dirent.h>
#include <sys/stat.h>
#include <fstream>
#include <unistd.h>
#include <cerrno>
#include "platform/FileUtils.h"

// Only included by the isolated Harmony engine. The native libwebsockets CA-file
// path initializes its own verification state; a supplied SSL_CTX would bypass it.
static bool hjHarmonyCollectCA(const std::string& path, size_t& consumed, std::string& pem) {
    struct stat information{};
    if (stat(path.c_str(), &information) != 0) return false;
    if (S_ISDIR(information.st_mode)) {
        DIR* directory = opendir(path.c_str()); if (!directory) return false;
        bool loaded = false;
        while (auto* item = readdir(directory)) {
            if (item->d_name[0] == '.') continue;
            const auto file = path + "/" + item->d_name;
            struct stat entry{};
            if (stat(file.c_str(), &entry) == 0 && S_ISREG(entry.st_mode)) loaded = hjHarmonyCollectCA(file, consumed, pem) || loaded;
        }
        closedir(directory); return loaded;
    }
    if (!S_ISREG(information.st_mode) || information.st_size <= 0 || information.st_size > 65536 ||
        consumed + static_cast<size_t>(information.st_size) > 16 * 1024 * 1024) return false;
    std::ifstream stream(path, std::ios::binary);
    std::vector<unsigned char> bytes(static_cast<size_t>(information.st_size));
    if (!stream.read(reinterpret_cast<char*>(bytes.data()), bytes.size())) return false;
    consumed += bytes.size();
    // System PEM files may include Subject/Issuer descriptions or a BOM before
    // the certificate. Treating those files as DER double-encodes the PEM and
    // makes libwebsockets reject the entire system trust bundle.
    const std::string contents(reinterpret_cast<char*>(bytes.data()), bytes.size());
    if (contents.find("-----BEGIN CERTIFICATE-----") != std::string::npos) {
        pem.append(reinterpret_cast<char*>(bytes.data()), bytes.size()); pem.push_back('\n'); return true;
    }
    // The wrapper's loader replaces its chain on each invocation. Normalize DER to PEM
    // and import the entire trust bundle once, preserving every system trust anchor.
    std::vector<unsigned char> encoded(bytes.size() * 2 + 128); size_t length = 0;
    if (mbedtls_pem_write_buffer("-----BEGIN CERTIFICATE-----\n", "-----END CERTIFICATE-----\n",
        bytes.data(), bytes.size(), encoded.data(), encoded.size(), &length) != 0 || !length) return false;
    pem.append(reinterpret_cast<char*>(encoded.data()), length - 1); return true;
}
static std::string hjHarmonyCreateCAFile(const std::string& hostname) {
    NetStack_Certificates anchors{};
    if (OH_NetStack_GetCertificatesForHostName(hostname.c_str(), &anchors) != 0) return {};
    bool loaded = false; size_t consumed = 0; std::string pem;
    if (anchors.length) {
        for (size_t i = 0; i < anchors.length; ++i) {
            if (anchors.content[i] && hjHarmonyCollectCA(anchors.content[i], consumed, pem)) loaded = true;
        }
    } else {
        // NetworkKit's system trust directory. Inaccessible or malformed anchors fail closed.
        loaded = hjHarmonyCollectCA("/etc/security/certificates", consumed, pem);
    }
    OH_Netstack_DestroyCertificatesContent(&anchors);
    if (!loaded || pem.empty()) return {};
    const auto writable = cc::FileUtils::getInstance()->getWritablePath();
    if (writable.empty()) return {};
    const auto pattern = writable + (writable.back() == '/' ? "" : "/") + "harmony-ca-XXXXXX";
    std::vector<char> filename(pattern.begin(), pattern.end()); filename.push_back('\0');
    // mkstemp creates a unique 0600 file in the application's private files directory.
    const int file = mkstemp(filename.data()); if (file < 0) return {};
    size_t written = 0;
    while (written < pem.size()) {
        const ssize_t result = write(file, pem.data() + written, pem.size() - written);
        if (result < 0 && errno == EINTR) continue;
        if (result <= 0) { close(file); unlink(filename.data()); return {}; }
        written += static_cast<size_t>(result);
    }
    if (close(file) != 0) { unlink(filename.data()); return {}; }
    return std::string(filename.data());
}
