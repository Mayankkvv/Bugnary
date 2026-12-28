#include <iostream>
int factorial(int n) {
    if (n <= 1) return 1;
    int smaller = factorial(n - 1);
    return n * smaller;
}
int main() {
    int n = 5, answer = factorial(n);
    std::cout << answer << '\n';
}
