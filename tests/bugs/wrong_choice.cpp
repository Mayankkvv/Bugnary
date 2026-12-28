#include <algorithm>
#include <cstdlib>
#include <iostream>
int main() {
    long long balance = -9007199254740993LL;
    long long fee = 7;
    long long unused = 42;
    long long answer = balance < 0 ? std::min(std::abs(balance), fee) : unused;
    // Bug: the penalty should use the larger value.
    std::cout << answer << '\n';
}
