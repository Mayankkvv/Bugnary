#include <cstdio>
#include <sys/socket.h>
int main() {
    std::fopen("input.txt", "r");
    socket(AF_INET, SOCK_STREAM, 0);
    int value = 0;
    auto ptr = &value;
}
