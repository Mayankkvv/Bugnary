#include <iostream>
int main() {
    int x = 4;
    {
        int x = 8;
        x = x + 1;
        std::cout << x << ' ';
    }
    x = x + 2;
    std::cout << x << '\n';
}
