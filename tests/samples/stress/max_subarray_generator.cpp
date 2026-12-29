#include <iostream>

int main() {
    int seed, size;
    std::cin >> seed >> size;
    std::cout << size << '\n';
    for (int i = 0; i < size; ++i) {
        if (i > 0) std::cout << ' ';
        std::cout << -1 - (4 * seed + 6 * i) % 9;
    }
    std::cout << '\n';
}
