#include <iostream>
int main() {
    int a[2] = {};
    int i = -1;
    std::cout << a[i];
    std::cout << "unreachable";
}
