// Fixed test fixture only. The runtime image does not include this file.
// Probe limits independently of the tracer's source-language restrictions.
#include <arpa/inet.h>
#include <cerrno>
#include <fcntl.h>
#include <iostream>
#include <spawn.h>
#include <string>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    const std::string check = argv[1];
    if (check == "pids") {
        // Single parent, at most 64 short-lived children, no recursion.
        char path[] = "/usr/bin/sleep", duration[] = "2";
        char *args[] = {path, duration, nullptr};
        int count = 0, result = 0;
        for (; count < 64; ++count) {
            pid_t child;
            result = posix_spawn(&child, path, nullptr, nullptr, args, environ);
            if (result != 0) break;
        }
        while (wait(nullptr) > 0) {}
        if (result != EAGAIN || count == 0) return 1;
        std::cout << count;
        return 0;
    }
    if (check == "file") {
        int fd = open("/var/tmp/bugnary-check", O_CREAT | O_EXCL | O_WRONLY, 0600);
        if (fd >= 0) return 1;
        return errno == EROFS ? 0 : 1;
    }
    if (check == "network") {
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return 1;
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(9);
        inet_pton(AF_INET, "192.0.2.1", &addr.sin_addr);
        int rc = connect(fd, reinterpret_cast<sockaddr *>(&addr), sizeof(addr));
        return rc < 0 && errno == ENETUNREACH ? 0 : 1;
    }
    return 1;
}
