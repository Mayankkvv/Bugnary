#include <iostream>
int main() {
    int a[] = {2147483647};
    int extra = 1;
    int answer = a[0] + extra;
    std::cout << answer;
}
