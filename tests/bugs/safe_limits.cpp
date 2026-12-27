#include <iostream>
int main() {
    int a[] = {2147483647, -2147483647 - 1};
    int i = 0;
    if (i != 0 && a[0] / i > 0) i++;
    int x = a[0] + a[1];
    std::cout << x << ' ' << a[1] / 1;
}
