#include <iostream>
int factorial(int n) {
    if (n == 0) return 0; // Bug: 0! is 1.
    return n * factorial(n - 1);
}
int main() {
    int n = 2;
    int answer = factorial(n);
    std::cout << answer << '\n';
}
