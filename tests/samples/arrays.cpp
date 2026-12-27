#include <iostream>
#include <vector>
int main() {
    int b[] = {3, 7};
    std::vector<int> a(2);
    int i = 1;
    int x = 4;
    a[i] = b[i] + 1;
    a[i] += x;
    std::cout << a[i] << '\n';
}
