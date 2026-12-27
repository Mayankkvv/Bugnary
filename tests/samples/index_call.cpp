#include <iostream>
#include <vector>
int indexOnce() {
    std::cout << "called ";
    return 1;
}
int main() {
    int a[2];
    std::vector<int> b{4, 8};
    a[indexOnce()] = b[indexOnce()] + 1;
    a[indexOnce()] += 2;
    std::cout << a[indexOnce()] << '\n';
}
