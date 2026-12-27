#include <iostream>
int marker() {
    std::cout << "check ";
    return 1;
}
int main() {
    int i = 0;
    while (marker() && i < 2) i++;
    if (true || marker()) i--;
    if (false && marker()) i++;
    std::cout << i << '\n';
}
