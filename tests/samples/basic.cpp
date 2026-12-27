#include <iostream>

int twice(int value);

int square(int value) {
    return value * value;
}

int twice(int value) {
    return value + value;
}

int main() {
    std::cout << twice(square(3)) << '\n';
}
