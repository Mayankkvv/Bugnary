#include <iostream>
int main() {
    int a[] = {2, 1};
    int n = 2;
    int i = 0;
    while (i < n && a[i] > 0) i++;
    if (i == n || a[i] > 0) i--;
    std::cout << i << '\n';
}
