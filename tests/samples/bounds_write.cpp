#include <vector>
#include <iostream>
int main() {
    std::vector<int> a(2, 3);
    int i = 2;
    a[i] = 5;
    std::cout << "unreachable";
}
