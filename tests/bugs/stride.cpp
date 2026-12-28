#include <iostream>
int main() {
    int sum = 0;
    int stride = 2; // Bug: skip every other term.
    for (int i = 1; i <= 3; i += stride) sum += i;
    std::cout << sum << '\n';
}
