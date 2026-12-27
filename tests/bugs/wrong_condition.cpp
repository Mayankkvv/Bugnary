#include <iostream>
int main() {
    int a[] = {-2, 5};
    int sum = 0;
    if (a[0] < 0) sum += a[0];
    std::cout << sum;
}
