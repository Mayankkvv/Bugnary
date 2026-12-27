#include <iostream>
int main() {
    int sum = 0;
    for (int i = 0; i < 5; ++i) {
        if (i == 0) continue;
        if (i == 2) break;
        sum += i;
    }
    while (sum < 4) {
        ++sum;
        if (sum == 2) continue;
        break;
    }
    sum++;
    std::cout << sum << '\n';
}
