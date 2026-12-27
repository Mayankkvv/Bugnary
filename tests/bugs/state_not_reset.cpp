#include <iostream>
int main() {
    int a[] = {4, 6};
    int sum = 0;
    for (int i = 0; i < 2; ++i) {
        sum += a[i];
        std::cout << sum << ' ';
    }
}
